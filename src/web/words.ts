import { ended, openPlaces, type Place, placesOf, teamOf } from '../core/queue.ts';
import type { Actor, EventKind, Item, Settings, Stage } from '../core/types.ts';

export function waited(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day' : `${days} days`;
}

export const dateOf = (due: string): string =>
  new Date(`${due}T12:00:00`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

export const timeOf = (at: number): string =>
  new Date(at).toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

export const personName = (settings: Settings, id: string): string =>
  settings.company.people.find((one) => one.id === id)?.name ?? id;

export const teamName = (settings: Settings, id: string): string =>
  teamOf(settings, id)?.name ?? id;

export function actorName(settings: Settings, actor: Actor): string {
  if (actor.kind === 'rule') return 'Rule';
  if (actor.kind === 'person') return personName(settings, actor.id);
  return settings.company.agents.find((one) => one.id === actor.id)?.name ?? actor.id;
}

/** "launch-note" is a name for programs. People see "Launch note". */
export const resultName = (name: string): string => {
  const text = name.replaceAll('-', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The people who can do the work of this stage. The approver of a gate cannot do its work. */
export const workersOf = (settings: Settings, stage: Stage): string[] =>
  settings.company.people
    .filter((one) => one.team === stage.team && one.id !== stage.gate?.approver)
    .map((one) => one.id);

/** One decision that people owe to an item. Without a place it is the acceptance at the end. */
export interface Owed {
  place: Place | null;
  people: string[];
  since: number;
}

/** An item with stages at the same time can wait for more than one decision. */
export function owedOf(item: Item): Owed[] {
  if (item.status === 'ready') {
    return [{ place: null, people: [item.accepter], since: item.readyAt ?? 0 }];
  }
  if (ended(item)) return [];
  return placesOf(item).flatMap((place): Owed[] => {
    const { waiting } = place.step;
    if (waiting?.on === 'question') {
      return [{ place, people: waiting.question.to, since: waiting.since }];
    }
    if (waiting?.on === 'approval') {
      return [{ place, people: [waiting.approver], since: waiting.since }];
    }
    return [];
  });
}

/** The people whose answer the item waits for. */
export const waitsFor = (item: Item): string[] => owedOf(item).flatMap((one) => one.people);

export const waitsSince = (item: Item): number => Math.min(...owedOf(item).map((one) => one.since));

/** The state of one step, without the name of its stage. */
export function stepLine(settings: Settings, { item, stage, step }: Place, now: number): string {
  const team = teamName(settings, stage.team);
  const { waiting } = step;
  if (waiting) {
    const time = waited(now - waiting.since);
    if (waiting.on === 'subtask') {
      const subtask = item.stages.find((one) => one.id === waiting.stage);
      return `Waiting for the subtask “${subtask?.name ?? waiting.stage}”, for ${time}`;
    }
    const people = waiting.on === 'question' ? waiting.question.to : [waiting.approver];
    const names = people.map((id) => personName(settings, id));
    const what = waiting.on === 'question' ? 'answer a question' : 'decide an approval';
    return `Waiting for ${names.join(' or ')} to ${what}, for ${time}`;
  }
  switch (step.status) {
    case 'queued':
      return `In the queue of ${team}, for ${waited(now - step.queuedAt)}`;
    case 'in_work':
      return `${actorName(settings, step.holder!)} works on it, for ${waited(now - step.claimedAt!)}`;
    case 'done':
      return 'Done';
    case 'dropped':
      return 'Not necessary any more';
    default:
      return 'Starts when the stages before it are done';
  }
}

export function stateLine(settings: Settings, item: Item, now: number): string {
  switch (item.status) {
    case 'ready':
      return `All stages are done. ${personName(settings, item.accepter)} accepts the result next`;
    case 'accepted':
      return 'Accepted. The work is complete';
    case 'cancelled':
      return 'Cancelled';
    case 'declined':
      return 'Declined';
  }
  const open = openPlaces(item);
  if (open.length === 1) return `${open[0]!.stage.name}. ${stepLine(settings, open[0]!, now)}`;
  const teams = [...new Set(open.map((place) => teamName(settings, place.stage.team)))];
  return `${open.length} stages are open at the same time: ${teams.join(', ')}`;
}

export const KIND: Record<EventKind, string> = {
  created: 'Created',
  amended: 'Changed',
  queued: 'Queued',
  claimed: 'Started work',
  released: 'Work stopped',
  note: 'Note',
  comment: 'Comment',
  result_added: 'Added a result',
  question_asked: 'Asked a question',
  question_forwarded: 'Question sent on',
  answered: 'Answered',
  approval_asked: 'Asked for approval',
  approved: 'Approved',
  refused: 'Not approved',
  handed_off: 'Handed off',
  sent_back: 'Sent back',
  subtask_added: 'Gave a subtask',
  subtask_ended: 'Subtask ended',
  rerouted: 'Route changed',
  reordered: 'Order changed',
  expedited: 'Expedite',
  completed: 'All stages done',
  returned: 'Returned',
  accepted: 'Accepted',
  cancelled: 'Cancelled',
  declined: 'Declined',
  stopped: 'Work stopped',
  started: 'Work started',
  blanked: 'Words removed',
};
