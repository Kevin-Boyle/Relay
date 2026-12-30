import { randomUUID } from 'node:crypto';
import { placesOf } from '../src/core/queue.ts';
import type { Actor, Stage } from '../src/core/types.ts';
import { options } from '../src/server/options.ts';
import { loadSettings } from '../src/server/settings.ts';
import { type Order, Store } from '../src/store/store.ts';

// Fills an empty Relay with made-up work, so that the screens have something to show.

const { folder } = options();
const settings = loadSettings();
// The clock starts hours ago, so the items have waited for different times.
let now = Date.now() - 16 * 3_600_000;
const store = new Store(folder, settings, () => now);
if (store.last() > 0) {
  console.error(`${folder} already has work. Choose another folder with RELAY_DATA.`);
  process.exit(1);
}

const person = (id: string): Actor => ({ kind: 'person', id, by: 'demo' });
const texts: Record<string, string> = {
  scope: 'Who gets it: paid accounts. Not in this release: trial accounts.',
  'solution-note': 'It works for each paid account. No change of the data is necessary.',
  'doc-page': '# How to use it\n\nOpen Settings, then turn it on. It is off at first.',
  'launch-note': 'It is here for all paid plans. An administrator can turn it on in Settings.',
  'customer-plan': 'Tell five accounts each day, the largest accounts first.',
  'customer-message': 'You can now use this in your account. Your administrator turns it on.',
};

function run(order: Order, actor: Actor): string {
  now += 7 * 60_000;
  const answer = store.run(order, actor, randomUUID());
  if (!answer.ok) throw new Error(`${order.do}: ${answer.text}`);
  return answer.item ?? '';
}

/** The stage that is next in the order of the route, or the named one. */
function placeOf(id: string, stage?: string) {
  const places = placesOf(store.item(id)!);
  const place = places.find((one) =>
    stage === undefined ? one.step.status === 'queued' : one.stage.id === stage,
  );
  if (!place) throw new Error(`${id} has no stage to do`);
  return place;
}

function claim(id: string, stageId?: string): { actor: Actor; claim: number; stage: Stage } {
  const { stage } = placeOf(id, stageId);
  const { people } = settings.company;
  const worker = people.find((one) => one.team === stage.team && one.id !== stage.gate?.approver)!;
  run({ do: 'claim', item: id, stage: stage.id }, person(worker.id));
  return { actor: person(worker.id), claim: placeOf(id, stage.id).step.claim, stage };
}

function write(id: string, own: Record<string, string>) {
  let held = claim(id);
  const { stage } = held;
  for (const name of stage.makes) {
    run(
      { do: 'add_result', item: id, claim: held.claim, name, text: own[name] ?? texts[name]! },
      held.actor,
    );
  }
  if (stage.gate) {
    run({ do: 'request_approval', item: id, claim: held.claim }, held.actor);
    const approver = person(stage.gate.approver);
    run({ do: 'decide', item: id, version: 1, approve: true, reason: '' }, approver);
    held = claim(id, stage.id);
  }
  return held;
}

function step(id: string, own: Record<string, string>) {
  const held = write(id, own);
  const note = { done: 'The text is ready.', next: 'Continue with the next part.', watch: '' };
  run({ do: 'hand_off', item: id, claim: held.claim, note }, held.actor);
}

function item(title: string, steps: number, own: Record<string, string> = {}): string {
  const type = 'customer-feature-rollout';
  const outcome = 'Each paid account can use it, and knows that it is there.';
  const id = run({ do: 'create', type, title, outcome, owner: 'priya' }, person('priya'));
  for (let i = 0; i < steps; i++) step(id, own);
  return id;
}

const done = item('Dark theme', 6);
run({ do: 'accept', item: done, confirmed: ['plan'] }, person('priya'));
item('Audit log export for admins', 6);
claim(item('Two-step login', 5));
// Two teams work on this item at the same time.
const both = item('Saved filters', 2);
claim(both, 'documentation');
claim(both, 'plan');

const approval = item('Scheduled reports for all plans', 3);
const ravi = claim(approval, 'launch');
const launch = 'Reports can now arrive by email each morning, week or month.';
run(
  { do: 'add_result', item: approval, claim: ravi.claim, name: 'launch-note', text: launch },
  ravi.actor,
);
run({ do: 'request_approval', item: approval, claim: ravi.claim }, ravi.actor);

// The docs agent has all facts for the first page. For the second one a decision is missing.
item('Export saved reports to CSV', 2, {
  scope:
    'Paid plans get an Export button on each saved report. It makes a CSV file. Trial accounts do not get it. Each person who can see a report can export it.',
  'solution-note':
    'It works for all paid accounts. Open a saved report, choose Export, then CSV. The browser downloads the file. Limit: 100,000 rows. A longer report stops at that row, and the last line of the file says so. Dates are in UTC.',
});
item('Automatic deletion of old files', 2, {
  scope:
    'An administrator can set files to be deleted after a number of days. The shortest time is 30 days. A deleted file can be restored for some time.',
  'solution-note':
    'The setting is in Settings, Storage, Delete old files. It is off at first. It runs each night at 02:00 UTC. A deleted file can stay in the bin for 14 days or for 30 days. Both work, and nobody has decided yet. Customers must know the number before they turn it on.',
});

const question = item('Export feature for 12 pilot customers', 1);
const sam = claim(question);
run(
  {
    do: 'ask',
    item: question,
    claim: sam.claim,
    text: 'Two pilot customers are on the old data model. Leave them out of this rollout?',
    options: [
      {
        id: 'leave',
        label: 'Leave them out',
        effect: 'Ten customers get the feature this week. The other two wait for their migration.',
      },
      {
        id: 'migrate',
        label: 'Migrate them first',
        effect: 'All twelve go together. The rollout starts after the migration.',
      },
    ],
    recommended: 'leave',
    to: 'priya',
  },
  sam.actor,
);
// A subtask for another team. The team that asked continues with its own work.
const regions = item('Regional data storage', 1);
const asks = claim(regions);
run(
  {
    do: 'subtask',
    item: regions,
    claim: asks.claim,
    team: 'accounts',
    title: 'List the accounts that must keep data in the EU',
    outcome: 'A list of the accounts with a contract that names a region.',
    wait: false,
  },
  asks.actor,
);
item('Bulk invite by file', 0);
item('Usage alerts for admins', 0);
if (now > Date.now()) throw new Error('The made-up work ends in the future');
store.close();
console.log(`${folder} has made-up work now. Start the service to see it.`);
