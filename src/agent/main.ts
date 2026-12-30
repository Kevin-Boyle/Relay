import { options } from '../server/options.ts';
import { loadSettings } from '../server/settings.ts';
import { Store } from '../store/store.ts';
import { Api } from './api.ts';
import { runClaude } from './claude.ts';
import { Dispatcher } from './dispatcher.ts';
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

const agents = loadAgents(settings.company.agents.map((one) => one.id));
const all = agents.map((agent) => {
  const api = new Api(`http://127.0.0.1:${port}`, () => newKey(agent.id));
  return new Dispatcher(api, agent, runClaude, (text) => console.log(`${agent.id}: ${text}`));
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    for (const one of all) one.close();
  });
}
console.log(`Agents: ${agents.map((one) => one.id).join(', ')}. Close with Ctrl+C.`);
await Promise.all(all.map((one) => one.work()));
