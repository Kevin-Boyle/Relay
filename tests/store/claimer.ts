import { loadSettings } from '../../src/server/settings.ts';
import { Store } from '../../src/store/store.ts';

// One of the many programs that claim the same item at the same moment.
const [folder, start, name] = process.argv.slice(2) as [string, string, string];
const store = new Store(folder, loadSettings());
while (Date.now() < Number(start)) {}
const answer = store.run(
  { do: 'claim', item: 'W-1' },
  { kind: 'person', id: 'priya' },
  `claim-${name}`,
);
console.log(answer.ok ? 'won' : answer.code);
store.close();
