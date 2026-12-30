import { options } from '../server/options.ts';
import { loadSettings } from '../server/settings.ts';
import { Store } from '../store/store.ts';
import { Api } from './api.ts';
import { runClaude } from './claude.ts';
import { Dispatcher, Slots } from './dispatcher.ts';
import { loadAgents } from './settings.ts';

const { folder, port } = options();
const settings = loadSettings();

/** This program and the service are for the same user of this computer, so it can make its own key. */
function newKey(agent: string): string {
  const store = new Store(folder, settings);
  try {
    return store.makeKey({ kind: 'agent', agent }, 7 * 24 * 60);
  } finally {
    store.close();
  }
}

const file = loadAgents(settings.company.agents.map((one) => one.id));
// With names after the command, only those agents start. This keeps a first try small.
const wanted = process.argv.slice(2);
const unknown = wanted.filter((id) => !file.agents.some((one) => one.id === id));
if (unknown.length > 0) {
  const known = file.agents.map((one) => one.id).join(', ');
  console.error(`There is no agent "${unknown.join('", "')}". The agents are: ${known}.`);
  process.exit(1);
}
const agents = file.agents.filter((one) => wanted.length === 0 || wanted.includes(one.id));
const slots = new Slots(file.sessionsAtOnce);
const all = agents.map((agent) => {
  const api = new Api(`http://127.0.0.1:${port}`, () => newKey(agent.id));
  const say = (text: string) => console.log(`${agent.id}: ${text}`);
  return new Dispatcher(
    api,
    agent,
    runClaude,
    say,
    5000,
    slots,
    file.secondsToEndAfterClaim * 1000,
  );
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    for (const one of all) one.close();
  });
}
console.log(`Agents: ${agents.map((one) => one.id).join(', ')}. Close with Ctrl+C.`);
await Promise.all(all.map((one) => one.work()));
