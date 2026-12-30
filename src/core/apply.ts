import type { Item, ItemId, LogEvent, TeamId } from './types.ts';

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

const stageTeam = (item: Item): TeamId => item.stages[item.stage]!.team;

const noHolder = { holder: null, claimedAt: null } as const;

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
      return {
        ...item,
        ...noHolder,
        status: 'queued',
        stage: data.stage!,
        front: data.front!,
        // The lead of one team sets expedite for that team only.
        expedite: item.expedite && item.stages[data.stage!]!.team === stageTeam(item),
        order: null,
        readyAt: null,
        queuedAt: at,
        waiting: null,
      };
    case 'claimed':
      return {
        ...item,
        status: 'in_work',
        holder: event.actor,
        claim: event.claim!,
        claimedAt: at,
        front: false,
        order: null,
        steps: item.steps + 1,
      };
    case 'released':
      return { ...item, ...noHolder };
    case 'result_added':
      return { ...item, results: [...item.results, data.result!] };
    case 'question_asked':
    case 'approval_asked':
      return {
        ...item,
        ...noHolder,
        status: 'waiting',
        waiting: data.waiting!,
        stepsAsked: data.steps ?? item.stepsAsked,
      };
    case 'question_forwarded': {
      if (item.waiting?.on !== 'question') return item;
      const question = item.waiting.question;
      return {
        ...item,
        waiting: { ...item.waiting, question: { ...question, to: [...question.to, data.to!] } },
      };
    }
    case 'answered':
    case 'refused':
    case 'side_ended':
      return { ...item, waiting: null };
    case 'approved':
      return { ...item, waiting: null, approvals: [...item.approvals, data.approval!] };
    case 'handed_off':
      return { ...item, ...noHolder, note: data.note! };
    case 'sent_back':
    case 'returned': {
      // The stages from there on run again, so their approvals do not count any more.
      const again = new Set(item.stages.slice(data.stage!).map((stage) => stage.gate?.result));
      return {
        ...item,
        ...noHolder,
        stage: data.stage!,
        expedite: item.expedite && item.stages[data.stage!]!.team === stageTeam(item),
        approvals: item.approvals.filter((approval) => !again.has(approval.result)),
        sendBacks: item.sendBacks + 1,
      };
    }
    case 'side_request':
      return {
        ...item,
        ...noHolder,
        status: 'waiting',
        waiting: data.waiting!,
        sideRequests: [...item.sideRequests, data.child!],
      };
    case 'rerouted':
      return { ...item, stages: data.stages! };
    case 'reordered':
      return { ...item, front: false, order: data.order! };
    case 'expedited':
      return { ...item, expedite: data.on! };
    case 'completed':
      return { ...item, ...noHolder, status: 'ready', readyAt: at };
    case 'accepted':
    case 'cancelled':
    case 'declined':
      return { ...item, ...noHolder, status: event.kind, waiting: null, endedAt: at };
    default:
      return item;
  }
}
