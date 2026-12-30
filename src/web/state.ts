import { useEffect, useState, useSyncExternalStore } from 'react';
import { applyAll, type World } from '../core/apply.ts';
import type { Item, Settings } from '../core/types.ts';
import type { Entry, Order } from '../store/store.ts';

/** What the page knows. The rules in src/core make it from the same log entries as in the service. */
export interface View {
  link: 'starting' | 'live' | 'lost' | 'signed_out';
  n: number;
  operator: string;
  settings: Settings | null;
  world: World;
  /** The newest entries that came while the page was open. */
  entries: Entry[];
  /** The clock of the service minus the clock of the browser. */
  offset: number;
  message: string;
}

let view: View = {
  link: 'starting',
  n: 0,
  operator: '',
  settings: null,
  world: { items: new Map(), stopped: new Set() },
  entries: [],
  offset: 0,
  message: '',
};
const readers = new Set<() => void>();

function set(change: Partial<View>) {
  view = { ...view, ...change };
  for (const reader of readers) reader();
}

export const useView = (): View =>
  useSyncExternalStore(
    (reader) => {
      readers.add(reader);
      return () => readers.delete(reader);
    },
    () => view,
  );

export const say = (message: string) => set({ message });

/** The time of the service. It moves each 20 seconds, so waiting times stay right. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  const { offset } = useView();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(now, Date.now()) + offset;
}

// --- Connection --------------------------------------------------------------------------------------

let source: EventSource | null = null;
let again: ReturnType<typeof setTimeout> | undefined;

export async function start(): Promise<void> {
  const code = /^#login=(.+)$/.exec(location.hash)?.[1];
  if (code) {
    // The code goes out of the address first, so it is not in the history of the browser.
    history.replaceState(null, '', location.pathname);
    await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    }).catch(() => null);
  }
  await load();
}

async function load(): Promise<void> {
  clearTimeout(again);
  source?.close();
  const answer = await fetch('/api/state').catch(() => null);
  if (answer?.status === 401) return set({ link: 'signed_out' });
  if (!answer?.ok) return retry();
  const body = await answer.json();
  set({
    n: body.n,
    operator: body.operator,
    settings: body.settings,
    offset: body.now - Date.now(),
    world: {
      items: new Map(body.items.map((item: Item) => [item.id, item])),
      stopped: new Set(body.stopped),
    },
  });
  listen();
}

function retry() {
  if (view.link !== 'signed_out') set({ link: 'lost' });
  clearTimeout(again);
  again = setTimeout(load, 2000);
}

function listen() {
  source = new EventSource(`/api/events?after=${view.n}`);
  source.onopen = () => set({ link: 'live' });
  // The browser would also try again by itself, but not after an error of the service.
  source.onerror = () => {
    source?.close();
    retry();
  };
  source.onmessage = (message) => {
    const all = JSON.parse(message.data) as Entry[];
    const entries = all.filter((entry) => entry.n > view.n);
    if (entries.length === 0) return;
    // A blanked entry changes old text, and an old item can be missing here. Both need a full load.
    const made = new Set(entries.filter((one) => one.kind === 'created').map((one) => one.item));
    const strange = entries.some(
      ({ item, kind }) =>
        kind === 'blanked' || (item !== null && !made.has(item) && !view.world.items.has(item)),
    );
    if (strange) {
      set({ entries: [] });
      load();
      return;
    }
    set({
      n: entries.at(-1)!.n,
      world: applyAll(view.world, entries),
      entries: [...view.entries.slice(-500), ...entries],
    });
  };
}

// --- Commands ----------------------------------------------------------------------------------------

export type Sent = { ok: true; item: string | null } | { ok: false; text: string };

const LOST: Sent = {
  ok: false,
  text: 'No answer from the service. Look at the log before you try again.',
};

async function post(path: string, body: unknown): Promise<Sent> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (answer?.status === 401) set({ link: 'signed_out' });
    const result = (await answer?.json().catch(() => null)) as Sent | null;
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
  return LOST;
}

/** All attempts have the same request id, so the service does the command one time. */
export const command = (order: Order, as: string): Promise<Sent> =>
  post('/api/commands', { request: crypto.randomUUID(), as, command: order });

export const blank = (n: number, as: string, reason: string): Promise<Sent> =>
  post(`/api/log/${n}/blank`, { as, reason });

export async function signOut(): Promise<void> {
  await post('/api/logout', {});
  source?.close();
  set({ link: 'signed_out' });
}

export async function getItem(id: string): Promise<Item | null> {
  const answer = await fetch(`/api/items/${encodeURIComponent(id)}`).catch(() => null);
  return answer?.ok ? (await answer.json()).item : null;
}

export async function getLog(id: string): Promise<Entry[] | null> {
  const answer = await fetch(`/api/items/${encodeURIComponent(id)}/log`).catch(() => null);
  return answer?.ok ? (await answer.json()).entries : null;
}

export async function getResult(id: string, name: string, version: number): Promise<string> {
  const answer = await fetch(
    `/api/items/${encodeURIComponent(id)}/results/${encodeURIComponent(name)}/${version}`,
  ).catch(() => null);
  return answer?.ok ? answer.text() : 'The text cannot be opened.';
}
