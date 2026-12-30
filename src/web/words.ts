import { stageOf, teamOf } from '../core/queue.ts';
import type { Actor, EventKind, Item, Settings } from '../core/types.ts';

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
export const workersOf = (settings: Settings, item: Item): string[] => {
  const stage = stageOf(item);
  return settings.company.people
    .filter((one) => one.team === stage.team && one.id !== stage.gate?.approver)
    .map((one) => one.id);
};

/** The people whose answer the item waits for. */
export function waitsFor(item: Item): string[] {
  if (item.status === 'ready') return [item.accepter];
  if (item.waiting?.on === 'question') return item.waiting.question.to;
  if (item.waiting?.on === 'approval') return [item.waiting.approver];
  return [];
}

export const waitsSince = (item: Item): number => item.waiting?.since ?? item.readyAt ?? 0;

export function stateLine(settings: Settings, item: Item, now: number): string {
  const team = teamName(settings, stageOf(item).team);
  if (item.waiting) {
    const time = waited(now - item.waiting.since);
    if (item.waiting.on === 'side_request') {
      return `Waiting for the side request ${item.waiting.child}, for ${time}`;
    }
    const names = waitsFor(item).map((id) => personName(settings, id));
    const what = item.waiting.on === 'question' ? 'answer a question' : 'decide an approval';
    return `Waiting for ${names.join(' or ')} to ${what}, for ${time}`;
  }
  switch (item.status) {
    case 'queued':
      return `In the queue of ${team}, for ${waited(now - item.queuedAt)}`;
    case 'in_work':
      return `${actorName(settings, item.holder!)} works on it, for ${waited(now - item.claimedAt!)}`;
    case 'ready':
      return `All stages are done. ${personName(settings, item.accepter)} accepts the result next`;
    case 'accepted':
      return 'Accepted. The work is complete';
    case 'cancelled':
      return 'Cancelled';
    default:
      return 'Declined';
  }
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
  side_request: 'Asked another team',
  side_ended: 'Side request ended',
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
