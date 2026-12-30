import { mkdtempSync, rmSync } from 'node:fs';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { makeApp } from '../../src/server/app.ts';
import { type Entry, Store } from '../../src/store/store.ts';
import { note, settings } from '../helpers.ts';

let folder: string;
let store: Store;
let server: ReturnType<typeof serve>;
let base: string;
let cookie: string;
let hosts: string[];
let count = 0;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'relay-'));
  store = new Store(folder, settings);
  hosts = [];
  await listen(0);
  cookie = await login();
});
afterEach(() => {
  stop();
  store.close();
  rmSync(folder, { recursive: true });
});

async function listen(port: number) {
  // The set of origins is made at the start, so the port must be known before.
  const free = port || (await freePort());
  hosts = [`127.0.0.1:${free}`];
  base = `http://${hosts[0]}`;
  const app = makeApp(store, { hosts, operator: 'tester' });
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: free }, () => resolve());
  });
}

function stop() {
  server.close();
  if ('closeAllConnections' in server) server.closeAllConnections();
}

async function freePort(): Promise<number> {
  const { createServer } = await import('node:net');
  return new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

async function login(): Promise<string> {
  const code = store.makeKey({ kind: 'login' }, 10);
  const answer = await post('/api/login', { code }, { origin: base });
  expect(answer.status).toBe(200);
  const header = answer.headers.get('set-cookie')!;
  expect(header).toMatch(/HttpOnly/i);
  expect(header).toMatch(/SameSite=Strict/i);
  expect((await post('/api/login', { code }, { origin: base })).status).toBe(401);
  return header.split(';')[0]!;
}

const browser = () => ({ cookie, origin: base });
const agentKey = (item: string | null) => ({
  authorization: `Bearer ${store.makeKey({ kind: 'agent', agent: 'docs-agent', item }, 30)}`,
});
const command = (order: unknown, as = 'priya', headers: Record<string, string> = browser()) =>
  post('/api/commands', { request: `request-${++count}`, as, command: order }, headers);

const newItem = {
  do: 'create',
  type: 'customer-feature-rollout',
  title: 'Export feature',
  outcome: 'Customers export.',
  owner: 'priya',
};

describe('who can call', () => {
  const calls: [string, string][] = [
    ['GET', '/api/state'],
    ['GET', '/api/items/W-1'],
    ['GET', '/api/items/W-1/log'],
    ['GET', '/api/items/W-1/results/scope/1'],
    ['GET', '/api/events'],
    ['POST', '/api/commands'],
    ['POST', '/api/items/W-1/report'],
    ['POST', '/api/log/1/blank'],
    ['POST', '/api/logout'],
  ];
  test.each(calls)('%s %s needs a key', async (method, path) => {
    expect((await fetch(base + path, { method })).status).toBe(401);
    const headers = { authorization: 'Bearer relay_wrong' };
    expect((await fetch(base + path, { method, headers })).status).toBe(401);
  });

  test('a page of another site cannot act, also with the cookie', async () => {
    const other = { cookie, origin: 'https://other.example' };
    expect((await command(newItem, 'priya', other)).status).toBe(403);
    expect((await command(newItem, 'priya', { cookie })).status).toBe(403);
    expect(store.last()).toBe(0);
  });

  test('a form of another page has the wrong content type', async () => {
    const answer = await fetch(`${base}/api/commands`, {
      method: 'POST',
      headers: { ...browser(), 'content-type': 'text/plain' },
      body: JSON.stringify({ request: 'request-x', as: 'priya', command: newItem }),
    });
    expect(answer.status).toBe(400);
  });

  test('another host name is refused', async () => {
    // fetch does not let the test set the Host header.
    const { port } = new URL(base);
    const status = await new Promise<string>((resolve) => {
      const socket = connect(Number(port), '127.0.0.1', () => {
        socket.write(`GET /api/state HTTP/1.1\r\nHost: evil.example\r\nCookie: ${cookie}\r\n\r\n`);
      });
      socket.once('data', (data) => {
        resolve(data.toString().split('\r\n')[0]!);
        socket.destroy();
      });
    });
    expect(status).toContain('403');
  });

  test('a sign-out ends the key', async () => {
    expect((await post('/api/logout', {}, browser())).status).toBe(200);
    expect((await fetch(`${base}/api/state`, { headers: { cookie } })).status).toBe(401);
  });
});

describe('an agent key', () => {
  test('works for its own item only', async () => {
    await command(newItem);
    await command(newItem);
    const headers = agentKey('W-1');
    expect((await fetch(`${base}/api/items/W-1`, { headers })).status).toBe(200);
    expect((await fetch(`${base}/api/items/W-2`, { headers })).status).toBe(404);
    expect((await fetch(`${base}/api/state`, { headers })).status).toBe(403);
    const other = { do: 'comment', item: 'W-2', text: 'x' };
    expect((await command(other, 'priya', headers)).status).toBe(403);
    expect((await command({ do: 'stop', team: null, reason: 'x' }, 'priya', headers)).status).toBe(
      403,
    );
  });

  test('cannot act as a person', async () => {
    await command(newItem);
    await command({ do: 'comment', item: 'W-1', text: 'x' }, 'priya', agentKey('W-1'));
    expect(store.log('W-1').at(-1)!.actor).toEqual({ kind: 'agent', id: 'docs-agent' });
    const cancel = { do: 'cancel', item: 'W-1', reason: 'x' };
    expect((await command(cancel, 'priya', agentKey('W-1'))).status).toBe(403);
  });
});

test('a person acts, and the log has the name at the keyboard', async () => {
  const made = await command(newItem);
  expect(await made.json()).toMatchObject({ ok: true, item: 'W-1' });
  expect(store.log('W-1')[0]!.actor).toEqual({ kind: 'person', id: 'priya', by: 'tester' });
  await command({ do: 'claim', item: 'W-1' });
  await command({
    do: 'add_result',
    item: 'W-1',
    claim: 1,
    name: 'scope',
    text: '<script>x</script>',
  });
  const text = await fetch(`${base}/api/items/W-1/results/scope/1`, { headers: { cookie } });
  expect(text.headers.get('content-type')).toContain('text/plain');
  expect(await text.text()).toBe('<script>x</script>');
  expect((await command({ do: 'hand_off', item: 'W-1', claim: 1, note })).status).toBe(200);
  const late = await command({ do: 'note', item: 'W-1', claim: 1, text: 'x' });
  expect(late.status).toBe(409);
});

/** Reads entries until it has enough, then breaks the connection. */
async function read(after: number | null, enough: number): Promise<Entry[]> {
  const stop = new AbortController();
  const headers: Record<string, string> = { cookie };
  if (after !== null) headers['last-event-id'] = String(after);
  const open = () => fetch(`${base}/api/events?after=0`, { headers, signal: stop.signal });
  // A browser also tries again when the old connection is gone.
  const answer = await open().catch(open);
  const entries: Entry[] = [];
  let rest = '';
  const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader();
  while (entries.length < enough) {
    const { value, done } = await reader.read();
    if (done) break;
    const parts = (rest + value).split('\n\n');
    rest = parts.pop()!;
    for (const part of parts) {
      const data = /^data: (\[.*)$/m.exec(part)?.[1];
      if (data) entries.push(...JSON.parse(data));
    }
  }
  stop.abort();
  return entries;
}

test('a page that loses its connection misses nothing', async () => {
  const first = read(null, 4);
  await command(newItem);
  await command(newItem);
  const got = await first;
  const last = got.at(-1)!.n;
  // The service stops, and other work goes on before the page is back.
  const { port } = new URL(base);
  stop();
  store.run(
    { do: 'comment', item: 'W-1', text: 'away' },
    { kind: 'person', id: 'sam' },
    'while-away',
  );
  await listen(Number(port));
  const second = read(last, store.last() - last + 1);
  await command({ do: 'comment', item: 'W-1', text: 'back' });
  got.push(...(await second));
  expect(got.map((entry) => entry.n)).toEqual(store.after(0).map((entry) => entry.n));
});
