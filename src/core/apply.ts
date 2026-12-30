import { downstream } from './queue.ts';
import type { Item, ItemId, LogEvent, Step, TeamId } from './types.ts';

/** The state of all items. It is what the entries of the log add up to, and nothing more. */
export interface World {
  items: Map<ItemId, Item>;
  /** A team id, or '*' for all teams. */
  stopped: Set<TeamId | '*'>;
}

export function emptyWorld(): World {
  return { items: new Map(), stopped: new Set() };
}

export function applyAll(world: World, events: readonly LogEvent[]): World {
  const next: World = { items: new Map(world.items), stopped: new Set(world.stopped) };
  for (const event of events) applyTo(next, event);
  return next;
}

export function applyTo(world: World, event: LogEvent): void {
  if (event.item === null) {
    const scope = event.data.scope ?? '*';
    if (event.kind === 'stopped') world.stopped.add(scope);
    if (event.kind === 'started') world.stopped.delete(scope);
    return;
  }
  if (event.kind === 'created') {
    world.items.set(event.item, event.data.item!);
    return;
  }
  const item = world.items.get(event.item);
  if (!item) throw new Error(`The log has an entry for ${event.item} before it was created`);
  world.items.set(event.item, applyToItem(item, event));
}

export function newStep(stage: string, at: number): Step {
  return {
    stage,
    status: 'not_started',
    holder: null,
    claim: 0,
    claimedAt: null,
    waiting: null,
    front: false,
    order: null,
    expedite: false,
    queuedAt: at,
    note: null,
  };
}

const noHolder = { holder: null, claimedAt: null } as const;

/** Changes the step of the entry. An entry without a stage changes no step. */
function onStep(item: Item, event: LogEvent, change: (step: Step) => Step): Item {
  const steps = item.steps.map((step) => (step.stage === event.stage ? change(step) : step));
  return { ...item, steps };
}

function applyToItem(item: Item, event: LogEvent): Item {
  const { data, at } = event;
  switch (event.kind) {
    case 'amended': {
      const change = Object.fromEntries(
        Object.entries(data.amend!).filter(([, value]) => value !== undefined),
      );
      return { ...item, ...change };
    }
    case 'queued':
      return onStep({ ...item, status: 'open', readyAt: null }, event, (step) => ({
        ...step,
        ...noHolder,
        status: 'queued',
        front: data.front!,
        order: null,
        queuedAt: at,
        waiting: null,
      }));
    case 'claimed':
      return onStep({ ...item, claims: item.claims + 1 }, event, (step) => ({
        ...step,
        status: 'in_work',
        holder: event.actor,
        claim: event.claim!,
        claimedAt: at,
        front: false,
        order: null,
      }));
    case 'released':
      return onStep(item, event, (step) => ({ ...step, ...noHolder }));
    case 'result_added':
      return { ...item, results: [...item.results, data.result!] };
    case 'question_asked':
    case 'approval_asked':
      return onStep({ ...item, claimsAsked: data.claims ?? item.claimsAsked }, event, (step) => ({
        ...step,
        ...noHolder,
        status: 'waiting',
        waiting: data.waiting!,
      }));
    case 'question_forwarded':
      return onStep(item, event, (step) => {
        if (step.waiting?.on !== 'question') return step;
        const question = step.waiting.question;
        const waiting = {
          ...step.waiting,
          question: { ...question, to: [...question.to, data.to!] },
        };
        return { ...step, waiting };
      });
    case 'answered':
    case 'refused':
      return onStep(item, event, (step) => ({ ...step, waiting: null }));
    case 'approved': {
      const approvals = [...item.approvals, data.approval!];
      return onStep({ ...item, approvals }, event, (step) => ({ ...step, waiting: null }));
    }
    case 'handed_off':
      return onStep(item, event, (step) => ({
        ...step,
        ...noHolder,
        status: 'done',
        expedite: false,
        note: data.note!,
      }));
    case 'sent_back':
    case 'returned': {
      // All that follows the target runs again. Its approvals do not count any more, and the subtasks
      // of those stages go away, because the work that asked for them starts again.
      const again = downstream(item.stages, data.target!);
      const keep = (id: string) =>
        !again.has(id) || item.stages.find((stage) => stage.id === id)!.parent === undefined;
      const gates = new Set(
        item.stages
          .filter((stage) => stage.id === data.target || again.has(stage.id))
          .map((stage) => stage.gate?.result),
      );
      return {
        ...item,
        status: 'open',
        readyAt: null,
        stages: item.stages.filter((stage) => keep(stage.id)),
        steps: item.steps
          .filter((step) => keep(step.stage))
          .map((step) => (again.has(step.stage) ? newStep(step.stage, at) : step)),
        approvals: item.approvals.filter((approval) => !gates.has(approval.result)),
        sendBacks: item.sendBacks + 1,
      };
    }
    case 'subtask_added': {
      const made = { ...newStep(data.subtask!.id, at), status: 'queued' as const };
      const next = {
        ...item,
        stages: [...item.stages, data.subtask!],
        steps: [...item.steps, made],
        subtasks: item.subtasks + 1,
      };
      if (!data.waiting) return next;
      return onStep(next, event, (step) => ({
        ...step,
        ...noHolder,
        status: 'waiting',
        waiting: data.waiting!,
      }));
    }
    case 'subtask_ended':
      // The entry is on the stage that asked. `target` names the subtask.
      return {
        ...item,
        steps: item.steps.map((step) => {
          if (step.stage === data.target && data.dropped) {
            return { ...step, ...noHolder, status: 'dropped', waiting: null };
          }
          const waits = step.waiting?.on === 'subtask' && step.waiting.stage === data.target;
          return step.stage === event.stage && waits ? { ...step, waiting: null } : step;
        }),
      };
    case 'rerouted':
      return {
        ...item,
        stages: data.stages!,
        steps: data.stages!.map(
          (stage) => item.steps.find((step) => step.stage === stage.id) ?? newStep(stage.id, at),
        ),
      };
    case 'reordered':
      return onStep(item, event, (step) => ({ ...step, front: false, order: data.order! }));
    case 'expedited':
      return onStep(item, event, (step) => ({ ...step, expedite: data.on! }));
    case 'completed':
      return { ...item, status: 'ready', readyAt: at };
    case 'accepted':
    case 'cancelled':
    case 'declined':
      return {
        ...item,
        status: event.kind,
        endedAt: at,
        // The item is over, so no step is open, and nobody holds one.
        steps: item.steps.map((step) =>
          step.status === 'done' || step.status === 'dropped'
            ? step
            : { ...step, ...noHolder, waiting: null, status: 'dropped' as const },
        ),
      };
    default:
      return item;
  }
}
