import company from '../config/company.json' with { type: 'json' };
import rollout from '../config/routes/customer-feature-rollout.json' with { type: 'json' };
import { applyAll, emptyWorld, type World } from '../src/core/apply.ts';
import { decide } from '../src/core/decide.ts';
import { stageOf } from '../src/core/queue.ts';
import type {
  Actor,
  Command,
  Item,
  LogEvent,
  Outcome,
  Route,
  Settings,
} from '../src/core/types.ts';

export const settings: Settings = { company, routes: [rollout as Route] };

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
export class Bench {
  log: LogEvent[] = [];
  world: World = emptyWorld();
  now = 1_800_000_000_000;
  count = 0;
  readonly settings: Settings;

  constructor(given: Settings = settings) {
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

  claim(id: string, actor: Actor = worker[stageOf(this.item(id)).team]!): number {
    this.do({ do: 'claim', item: id }, actor);
    return this.item(id).claim;
  }

  /** Makes all that the stage asks for, and gets the approval of its gate. */
  makeAll(id: string, actor: Actor = worker[stageOf(this.item(id)).team]!): void {
    const stage = stageOf(this.item(id));
    for (const name of stage.makes) {
      const { claim } = this.item(id);
      this.do({ do: 'add_result', item: id, claim, name, hash: 'h' }, actor);
    }
    if (!stage.gate) return;
    this.do({ do: 'request_approval', item: id, claim: this.item(id).claim }, actor);
    const waiting = this.item(id).waiting;
    if (waiting?.on !== 'approval') throw new Error('no approval is open');
    const { version, approver } = waiting;
    this.do({ do: 'decide', item: id, version, approve: true, reason: '' }, person(approver));
    this.claim(id, actor);
  }

  /** Takes an item from its queue to the queue of the next stage. */
  step(id: string): void {
    const actor = worker[stageOf(this.item(id)).team]!;
    this.claim(id, actor);
    this.makeAll(id, actor);
    this.do({ do: 'hand_off', item: id, claim: this.item(id).claim, note }, actor);
  }

  /** Takes an item to the queue of the named stage. */
  to(id: string, stage: string): void {
    while (stageOf(this.item(id)).id !== stage) this.step(id);
  }
}
