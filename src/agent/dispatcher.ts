import { heldPlace, placesOf } from '../core/queue.ts';
import type { EventKind, Item } from '../core/types.ts';
import type { Api, Work } from './api.ts';
import { PAUSED, PERSON, stepHistory } from './history.ts';
import type { AgentSettings } from './settings.ts';

export interface Job {
  agent: AgentSettings;
  item: Item;
  mcpUrl: string;
  /** The key for this claim. It is the only secret that a session gets. */
  key: string;
  signal: AbortSignal;
}

/** Runs one session to its end. It gives a short text about the session for the window of the program. */
export type Runner = (job: Job) => Promise<string>;

/** The model cannot be used. This says nothing about the item, so it does not count as a failure of it. */
export class NoModel extends Error {
  /** True when only a person can solve it, for example a missing sign-in. */
  readonly final: boolean;
  constructor(text: string, final: boolean) {
    super(text);
    this.final = final;
  }
}

/** Counts the sessions of all agents of one program, so that their number has a limit. */
export class Slots {
  private used = 0;
  private readonly most: number;
  constructor(most: number) {
    this.most = most;
  }
  take(): boolean {
    if (this.used >= this.most) return false;
    this.used++;
    return true;
  }
  free(): void {
    this.used--;
  }
}

/** The entries with which an agent ends its own claim. */
const ENDS: readonly EventKind[] = [
  'handed_off',
  'question_asked',
  'approval_asked',
  'sent_back',
  'subtask_added',
  'released',
];
const NO_MODEL_WAIT = 5 * 60_000;
const DAY = 24 * 3_600_000;

/**
 * Starts sessions of one agent, one at a time. It claims the item, reports while the session runs, and
 * ends the session when the claim ends or a person stops the work. The agent itself does none of this.
 */
export class Dispatcher {
  private readonly api: Api;
  private readonly agent: AgentSettings;
  private readonly run: Runner;
  private readonly say: (text: string) => void;
  private readonly every: number;
  private readonly slots: Slots;
  private readonly endTime: number;
  private starts: number[] = [];
  private notBefore = 0;
  private current: AbortController | null = null;
  private closing = false;

  constructor(
    api: Api,
    agent: AgentSettings,
    run: Runner,
    say: (text: string) => void = console.log,
    every = 5000,
    slots = new Slots(1),
    /** The time in milliseconds that a session has to end by itself after its claim ended. */
    endTime = 60_000,
  ) {
    this.api = api;
    this.agent = agent;
    this.run = run;
    this.say = say;
    this.every = every;
    this.slots = slots;
    this.endTime = endTime;
  }

  /** Works until `close`. An error of the service does not end the program. */
  async work(): Promise<void> {
    let first = true;
    while (!this.closing) {
      try {
        if (first) await this.releaseOld();
        first = false;
        if (await this.once()) continue;
      } catch (error) {
        this.say(`No work now: ${error instanceof Error ? error.message : error}`);
      }
      await new Promise((resolve) => setTimeout(resolve, this.every));
    }
  }

  close(): void {
    this.closing = true;
    this.current?.abort(`${PAUSED} the program of the agent was closed`);
  }

  /** After a crash the agent still holds its item, but no session works on it. */
  async releaseOld(): Promise<void> {
    const { held } = await this.api.next();
    for (const { item, claim } of held) {
      const reason = 'The program of the agent stopped in the middle of the step';
      await this.api.command({ do: 'release', item: item.id, claim, reason });
      this.say(`${item.id}: back in the queue after a restart`);
    }
  }

  /** Does the next step, if there is one. */
  async once(): Promise<boolean> {
    const now = Date.now();
    this.starts = this.starts.filter((at) => at > now - DAY);
    if (now < this.notBefore || this.starts.length >= this.agent.sessionsPerDay) return false;
    const { next } = await this.api.next();
    if (!next) return false;
    const { id } = next.item;
    const history = stepHistory(await this.api.log(id), next.stage);
    if (history.forPerson) return false;
    // An agent without work must not hold a place that another agent needs.
    if (!this.slots.take()) return false;
    try {
      if (!(await this.api.command({ do: 'claim', item: id, stage: next.stage })).ok) return false;
      const item = await this.api.item(id);
      const mine = placesOf(item).find(
        ({ stage, step }) => stage.id === next.stage && step.holder?.id === this.agent.id,
      );
      if (!mine) return false;
      const work: Work = { item, stage: next.stage, claim: mine.step.claim };
      if (history.failures >= this.agent.failuresToPerson) {
        await this.askPerson(work, history.failures, history.lastReason);
        return true;
      }
      this.starts.push(now);
      await this.session(work);
      return true;
    } finally {
      this.slots.free();
    }
  }

  private async askPerson(
    { item, claim }: Work,
    failures: number,
    lastReason: string,
  ): Promise<void> {
    const asked = await this.api.command({
      do: 'ask',
      item: item.id,
      claim,
      text: `The agent failed ${failures} times on this step. Last time: ${lastReason.slice(0, 500)} How does it continue?`,
      options: [
        { id: PERSON, label: 'A person does it', effect: 'The agent leaves this step alone.' },
        { id: 'try-again', label: 'Try again', effect: 'The agent starts again from the item.' },
      ],
      recommended: PERSON,
    });
    if (!asked.ok) throw new Error(asked.text);
    this.say(`${item.id}: a person decides how it continues`);
  }

  private async session({ item, claim }: Work): Promise<void> {
    const { id } = item;
    const control = new AbortController();
    this.current = control;
    if (this.closing) this.close();
    let late: ReturnType<typeof setTimeout> | undefined;
    const reports = setInterval(async () => {
      // One lost report does no harm. The service takes the item back after ten minutes without one.
      const answer = await this.api.report(id, claim).catch(() => null);
      if (answer === null) return;
      if (!answer.ok) {
        // A handoff or a question ends the claim, and then the model writes its last words. A stop at
        // that moment made the session look failed and lost its cost. So the session gets time to end.
        clearInterval(reports);
        const log = await this.api.log(id).catch(() => []);
        const own = log.some(
          (entry) =>
            entry.claim === claim && entry.actor.id === this.agent.id && ENDS.includes(entry.kind),
        );
        // When a person took the step, the session must not continue to work on it.
        late = setTimeout(() => control.abort('The claim has ended'), own ? this.endTime : 0);
      } else if (answer.stopped) control.abort(`${PAUSED} a person stopped the work`);
    }, this.every);
    let wait = this.agent.waitAfterFailureSeconds * 1000;
    let reason = 'The session ended before the step was done';
    this.say(`${id}: session starts, ${item.title}`);
    try {
      const key = await this.api.session(id, claim);
      const mcpUrl = `${this.api.url}/mcp`;
      const text = await this.run({ agent: this.agent, item, mcpUrl, key, signal: control.signal });
      this.say(`${id}: session ends. ${text}`);
    } catch (error) {
      reason = `The session failed: ${error instanceof Error ? error.message : error}`;
      if (error instanceof NoModel) {
        reason = `${PAUSED} the model cannot be used. ${error.message}`;
        wait = NO_MODEL_WAIT;
        // Without this, the log would get the same two entries again and again.
        if (error.final) this.closing = true;
      }
      this.say(`${id}: ${reason}`);
    } finally {
      clearInterval(reports);
      clearTimeout(late);
      this.current = null;
    }
    if (control.signal.aborted) reason = String(control.signal.reason);
    const now = await this.api.item(id);
    // The session has ended. If the agent holds the step still, then it did not finish it.
    if (!heldPlace(now, claim, { kind: 'agent', id: this.agent.id })) return;
    await this.api.command({ do: 'release', item: id, claim, reason: reason.slice(0, 1000) });
    this.notBefore = Date.now() + wait;
  }
}
