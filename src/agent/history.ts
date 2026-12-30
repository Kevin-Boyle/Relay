import type { Entry } from '../store/store.ts';

/** The start of the reason when a session ends for a cause that is not its own fault. */
export const PAUSED = 'Paused:';
/** The option that leaves the step to a person. */
export const PERSON = 'left-to-a-person';

/** What the log says about the sessions of agents in one stage of the item. */
export function stepHistory(
  all: readonly Entry[],
  stage: string,
): {
  failures: number;
  lastReason: string;
  forPerson: boolean;
} {
  // Work that came back starts all stages after it again, so these entries count for each stage.
  const log = all.filter(
    (entry) => entry.stage === stage || entry.kind === 'sent_back' || entry.kind === 'returned',
  );
  let failures = 0;
  let lastReason = '';
  let forPerson = false;
  for (const entry of log) {
    switch (entry.kind) {
      case 'handed_off':
      case 'sent_back':
      case 'returned':
      case 'answered':
        // A new step or an answer is a new situation, so the count starts again.
        failures = 0;
        forPerson = entry.kind === 'answered' && entry.data.choice === PERSON;
        break;
      case 'released': {
        const own = entry.actor.kind !== 'person' && !entry.text.startsWith(PAUSED);
        if (!own) break;
        failures++;
        lastReason = entry.text;
        break;
      }
    }
  }
  return { failures, lastReason, forPerson };
}
