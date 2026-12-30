import type { World } from './apply.ts';
import type { Item, Settings, Stage, Team, TeamId } from './types.ts';

export const ended = (item: Item): boolean =>
  item.status === 'accepted' || item.status === 'cancelled' || item.status === 'declined';

export const stageOf = (item: Item): Stage => item.stages[item.stage]!;

export const teamOf = (settings: Settings, id: TeamId): Team | undefined =>
  settings.company.teams.find((team) => team.id === id);

export const inTeam = (world: World, team: TeamId): Item[] =>
  [...world.items.values()].filter((item) => !ended(item) && stageOf(item).team === team);

const LAST = Number.MAX_SAFE_INTEGER;

/** The queue in order: returned work, then the order of the lead, then expedite, due date and age. */
export function queueOf(world: World, team: TeamId): Item[] {
  return inTeam(world, team)
    .filter((item) => item.status === 'queued')
    .sort(
      (a, b) =>
        Number(b.front) - Number(a.front) ||
        (a.order ?? LAST) - (b.order ?? LAST) ||
        Number(b.expedite) - Number(a.expedite) ||
        (a.due ?? '9999').localeCompare(b.due ?? '9999') ||
        a.queuedAt - b.queuedAt ||
        a.id.localeCompare(b.id, 'en', { numeric: true }),
    );
}

export const isStopped = (world: World, team: TeamId): boolean =>
  world.stopped.has('*') || world.stopped.has(team);

/**
 * A hold stops new starts while the next queue is long. Returned work and side requests are never held,
 * because then two teams could wait for each other without an end.
 */
export function isHeld(world: World, settings: Settings, item: Item): boolean {
  if (item.front || item.parent !== null) return false;
  const next = item.stages[item.stage + 1];
  if (!next || next.team === stageOf(item).team) return false;
  return queueOf(world, next.team).length >= settings.company.limits.holdWhenNextQueueHas;
}

export interface Seats {
  inWork: number;
  open: number;
}

export function seatsOf(world: World, team: TeamId): Seats {
  const items = inTeam(world, team);
  const inWork = items.filter((item) => item.status === 'in_work').length;
  return { inWork, open: inWork + items.filter((item) => item.status === 'waiting').length };
}

/** The item that a member of the team can claim now, or the reason why there is none. */
export function nextFor(
  world: World,
  settings: Settings,
  teamId: TeamId,
): { item: Item } | { none: 'stopped' | 'limit' | 'empty' | 'held' } {
  const team = teamOf(settings, teamId);
  if (!team) return { none: 'empty' };
  if (isStopped(world, teamId)) return { none: 'stopped' };
  const queue = queueOf(world, teamId);
  if (queue.length === 0) return { none: 'empty' };
  const seats = seatsOf(world, teamId);
  if (seats.inWork >= team.inWork) return { none: 'limit' };
  // Returned work and side requests can pass the second limit. Other items wait for them.
  const full = seats.open >= team.open;
  let held = false;
  for (const item of queue) {
    if (full && !item.front && item.parent === null) continue;
    if (isHeld(world, settings, item)) {
      held = true;
      continue;
    }
    return { item };
  }
  return { none: held ? 'held' : 'limit' };
}
