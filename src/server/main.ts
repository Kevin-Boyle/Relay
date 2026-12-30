import { serve } from '@hono/node-server';
import { Store } from '../store/store.ts';
import { makeApp } from './app.ts';
import { loginLink, options } from './options.ts';
import { loadSettings } from './settings.ts';

const { folder, port, operator } = options();
const store = new Store(folder, loadSettings());
const wrong = store.differences();
if (wrong.length > 0) {
  throw new Error(`The state of ${wrong.join(', ')} does not agree with the log`);
}

const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
const app = makeApp(store, { hosts, operator, pages: 'dist' });
// Only this computer can connect.
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () => {
  console.log(`Relay is ready. Open this link. It works one time, for ten minutes:\n`);
  console.log(`  ${loginLink(store, port)}\n`);
  console.log('For a new link: npm run login');
});

server.once('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`Port ${port} is in use. Is Relay open already? RELAY_PORT sets another port.`);
  process.exit(1);
});

const timer = setInterval(() => store.sweep(), 10_000);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(timer);
    server.close();
    if ('closeAllConnections' in server) server.closeAllConnections();
    store.close();
    process.exit(0);
  });
}
