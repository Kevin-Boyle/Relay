import company from '../config/company.json' with { type: 'json' };
import rollout from '../config/routes/customer-feature-rollout.json' with { type: 'json' };
import { applyAll, emptyWorld, type World } from '../src/core/apply.ts';
import { decide } from '../src/core/decide.ts';
import { type Place, placesOf } from '../src/core/queue.ts';
import type {
  Actor,
  Command,
  Item,
  LogEvent,
  Outcome,
  Route,
  Settings,
  Stage,
} from '../src/core/types.ts';

/** The settings of the repository. Some stages of its route run at the same time. */
export const settings: Settings = { company, routes: [rollout as Route] };

const stageOfRoute = (id: string): Stage => (rollout as Route).stages.find((one) => one.id === id)!;
const inLine = (id: string, needs?: string[]): Stage => {
  const { after: _, ...stage } = stageOfRoute(id);
  return needs ? { ...stage, needs } : stage;
};

/**
 * The same teams and results with one stage after the other. Most rules are about one step, and a line
 * gives each test one step to look at.
 */
export const line: Settings = {
  company,
  routes: [
    {
      ...(rollout as Route),
      stages: [
        inLine('intake'),
        inLine('solution'),
        inLine('documentation'),
        inLine('launch'),
        inLine('plan', ['launch-note']),
        inLine('outreach', ['customer-plan']),
      ],
    },
  ],
};

export const person = (id: string): Actor => ({ kind: 'person', id });
export const docsAgent: Actor = { kind: 'agent', id: 'docs-agent' };

/** One person of each team who can do the work and is not the approver of its gate. */
export const worker: Record<string, Actor> = {
  product: person('priya'),
  architecture: person('sam'),
  docs: person('ines'),
  marketing: person('ravi'),
  success: person('jo'),
  accounts: person('lena'),
};

export const note = { done: 'Done.', next: 'Continue.', watch: '' };

/** Keeps the log and the state, and moves its own clock. */
/** Keeps the log and the state, and moves its own clock. */
export class Bench {
  log: LogEvent[] = [];
  world: World = emptyWorld();
  now = 1_800_000_000_000;
  count = 0;
  readonly settings: Settings;

  constructor(given: Settings = line) {
    this.settings = given;
  }

  try(command: Command, actor: Actor): Outcome {
    this.now += 1000;
    const newId = `W-${this.count + 1}`;
    const outcome = decide(this.world, command, actor, {
      settings: this.settings,
      now: this.now,
      newId,
    });
    if (outcome.ok) this.add(outcome.events);
    return outcome;
  }

  do(command: Command, actor: Actor): string {
    const outcome = this.try(command, actor);
    if (!outcome.ok) throw new Error(`${command.do}: ${outcome.code}: ${outcome.text}`);
    return outcome.item ?? '';
  }

  add(events: LogEvent[]): void {
    this.log.push(...events);
    this.world = applyAll(this.world, events);
    this.count += events.filter((event) => event.kind === 'created').length;
  }

  item(id: string): Item {
    return this.world.items.get(id)!;
  }

  /** The step of a stage. Without a stage: the first step that is open, which a line has one of. */
  at(id: string, stage?: string): Place {
    const places = placesOf(this.item(id));
    const found =
      stage === undefined
        ? places.find(({ step }) => ['queued', 'in_work', 'waiting'].includes(step.status))
        : places.find((place) => place.stage.id === stage);
    if (!found) throw new Error(`${id} has no such step`);
    return found;
  }

  create(title = 'Export feature'): string {
    return this.do(
      {
        do: 'create',
        type: 'customer-feature-rollout',
        title,
        outcome: 'The pilot customers use it.',
        owner: 'priya',
      },
      person('priya'),
    );
  }

  /** Claims a step and gives the number of the claim. */
  claim(id: string, actor?: Actor, stage?: string): number {
    const place =
      stage === undefined
        ? placesOf(this.item(id)).find(({ step }) => step.status === 'queued')
        : this.at(id, stage);
    if (!place) throw new Error(`${id} is not in a queue`);
    this.do({ do: 'claim', item: id, stage: place.stage.id }, actor ?? worker[place.stage.team]!);
    return this.at(id, place.stage.id).step.claim;
  }

  /** Makes all that the stage of this claim asks for, and gets the approval of its gate. */
  makeAll(id: string, claim: number): number {
    const { stage, step } = placesOf(this.item(id)).find((place) => place.step.claim === claim)!;
    const actor = step.holder!;
    for (const name of stage.makes) {
      this.do({ do: 'add_result', item: id, claim, name, hash: 'h' }, actor);
    }
    if (!stage.gate) return claim;
    this.do({ do: 'request_approval', item: id, claim }, actor);
    const { waiting } = this.at(id, stage.id).step;
    if (waiting?.on !== 'approval') throw new Error('no approval is open');
    const { version, approver, result } = waiting;
    const yes = { do: 'decide', item: id, result, version, approve: true, reason: '' } as const;
    this.do(yes, person(approver));
    return this.claim(id, actor, stage.id);
  }

  /** Does one step from its queue to the handoff. Without a stage: the first step in a queue. */
  step(id: string, stage?: string): void {
    const first = this.claim(id, undefined, stage);
    const claim = this.makeAll(id, first);
    const { step } = placesOf(this.item(id)).find((place) => place.step.claim === claim)!;
    this.do({ do: 'hand_off', item: id, claim, note }, step.holder!);
  }

  /** Does steps until the named stage is in its queue. Other steps that are open stay open. */
  to(id: string, stage: string): void {
    for (let round = 0; this.at(id, stage).step.status !== 'queued'; round++) {
      if (round > 50) throw new Error(`${id} does not get to ${stage}`);
      const next = placesOf(this.item(id)).find(
        (place) => place.step.status === 'queued' && place.stage.id !== stage,
      );
      if (!next) throw new Error(`${id} cannot get to ${stage}`);
      this.step(id, next.stage.id);
    }
  }

  /** Does all steps until the accepter is next. */
  finish(id: string): void {
    for (let round = 0; this.item(id).status === 'open'; round++) {
      if (round > 50) throw new Error(`${id} does not finish`);
      this.step(id);
    }
  }
}
