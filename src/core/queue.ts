import type { World } from './apply.ts';
import type { Item, Settings, Stage, Step, Team, TeamId } from './types.ts';

export const ended = (item: Item): boolean =>
  item.status === 'accepted' || item.status === 'cancelled' || item.status === 'declined';

/** A step of an item with its stage. This is the thing that waits in a queue and that a holder has. */
export interface Place {
  item: Item;
  step: Step;
  stage: Stage;
}

export const isOpen = (step: Step): boolean =>
  step.status === 'queued' || step.status === 'in_work' || step.status === 'waiting';

export const isOver = (step: Step): boolean => step.status === 'done' || step.status === 'dropped';

export const stageOf = (item: Item, id: string): Stage | undefined =>
  item.stages.find((stage) => stage.id === id);

export const stepOf = (item: Item, id: string): Step | undefined =>
  item.steps.find((step) => step.stage === id);

export const placesOf = (item: Item): Place[] =>
  item.steps.map((step, index) => ({ item, step, stage: item.stages[index]! }));

/** The steps that somebody can work on now or that wait for a person. */
/** The step that the actor holds with this claim. A claim that has ended gives nothing. */
export const heldPlace = (
  item: Item,
  claim: number,
  actor: { kind: string; id: string },
): Place | undefined =>
  placesOf(item).find(
    ({ step }) =>
      step.claim === claim && step.holder?.kind === actor.kind && step.holder.id === actor.id,
  );

export const openPlaces = (item: Item): Place[] =>
  ended(item) ? [] : placesOf(item).filter((place) => isOpen(place.step));

/** The stages that a stage waits for. A stage of a plain list waits for the one before it. */
export function afterOf(stages: readonly Stage[], index: number): string[] {
  const stage = stages[index]!;
  if (stage.after) return stage.after;
  // A subtask starts at once. It does not stand in the line of the route.
  if (stage.parent !== undefined) return [];
  const before = stages.slice(0, index).findLast((one) => one.parent === undefined);
  return before ? [before.id] : [];
}

/** Each stage with an explicit `after`, so the rest of the rules has one form to read. */
export const withAfter = (stages: readonly Stage[]): Stage[] =>
  stages.map((stage, index) => ({ ...stage, after: afterOf(stages, index) }));

/** The stages that directly follow a stage. */
export const followers = (item: Item, id: string): Stage[] =>
  item.stages.filter((stage) => stage.after?.includes(id));

/** All stages that come after a stage on any path, and the subtasks of the stage and of those stages. */
export function downstream(stages: readonly Stage[], id: string): Set<string> {
  const found = new Set<string>();
  const todo = [id];
  while (todo.length > 0) {
    const now = todo.pop()!;
    for (const stage of stages) {
      const follows = stage.after?.includes(now) || stage.parent === now;
      if (!follows || found.has(stage.id)) continue;
      found.add(stage.id);
      todo.push(stage.id);
    }
  }
  return found;
}

/** All stages that must be done before a stage can start. */
export function upstream(stages: readonly Stage[], id: string): Set<string> {
  const found = new Set<string>();
  const todo = [id];
  while (todo.length > 0) {
    const stage = stages.find((one) => one.id === todo[todo.length - 1]);
    todo.pop();
    for (const before of [...(stage?.after ?? []), ...(stage?.parent ? [stage.parent] : [])]) {
      if (found.has(before)) continue;
      found.add(before);
      todo.push(before);
    }
  }
  return found;
}

export const teamOf = (settings: Settings, id: TeamId): Team | undefined =>
  settings.company.teams.find((team) => team.id === id);

export const inTeam = (world: World, team: TeamId): Place[] =>
  [...world.items.values()].flatMap((item) =>
    openPlaces(item).filter((place) => place.stage.team === team),
  );

const LAST = Number.MAX_SAFE_INTEGER;

/** The queue in order: returned work, then the order of the lead, then expedite, due date and age. */
export function queueOf(world: World, team: TeamId): Place[] {
  return inTeam(world, team)
    .filter((place) => place.step.status === 'queued')
    .sort(
      (a, b) =>
        Number(b.step.front) - Number(a.step.front) ||
        (a.step.order ?? LAST) - (b.step.order ?? LAST) ||
        Number(b.step.expedite) - Number(a.step.expedite) ||
        (a.item.due ?? '9999').localeCompare(b.item.due ?? '9999') ||
        a.step.queuedAt - b.step.queuedAt ||
        a.item.id.localeCompare(b.item.id, 'en', { numeric: true }) ||
        a.item.stages.indexOf(a.stage) - b.item.stages.indexOf(b.stage),
    );
}

export const isStopped = (world: World, team: TeamId): boolean =>
  world.stopped.has('*') || world.stopped.has(team);

/**
 * A hold stops new starts while a queue that follows is long. Returned work and subtasks are never held,
 * because then two teams could wait for each other without an end.
 */
export function isHeld(world: World, settings: Settings, place: Place): boolean {
  if (place.step.front || place.stage.parent !== undefined) return false;
  const limit = settings.company.limits.holdWhenNextQueueHas;
  return followers(place.item, place.stage.id).some(
    (next) => next.team !== place.stage.team && queueOf(world, next.team).length >= limit,
  );
}

export interface Seats {
  inWork: number;
  open: number;
}

/**
 * A subtask takes no seat. The stage that asked for it holds a seat until the subtask is done, so two
 * teams with full seats and a subtask for each other would wait without an end.
 */
export function seatsOf(world: World, team: TeamId): Seats {
  const places = inTeam(world, team).filter((place) => place.stage.parent === undefined);
  const inWork = places.filter((place) => place.step.status === 'in_work').length;
  const waiting = places.filter((place) => place.step.status === 'waiting').length;
  return { inWork, open: inWork + waiting };
}

/** The step that a member of the team can claim now, or the reason why there is none. */
export function nextFor(
  world: World,
  settings: Settings,
  teamId: TeamId,
): { place: Place } | { none: 'stopped' | 'limit' | 'empty' | 'held' } {
  const team = teamOf(settings, teamId);
  if (!team) return { none: 'empty' };
  if (isStopped(world, teamId)) return { none: 'stopped' };
  const queue = queueOf(world, teamId);
  if (queue.length === 0) return { none: 'empty' };
  const seats = seatsOf(world, teamId);
  const busy = seats.inWork >= team.inWork;
  // Returned work can pass the second limit, and a subtask can pass both. Other steps wait for them.
  const full = seats.open >= team.open;
  let held = false;
  for (const place of queue) {
    const subtask = place.stage.parent !== undefined;
    if (busy && !subtask) continue;
    if (full && !place.step.front && !subtask) continue;
    if (isHeld(world, settings, place)) {
      held = true;
      continue;
    }
    return { place };
  }
  return { none: held ? 'held' : 'limit' };
}
