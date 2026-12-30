import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Actor } from '../../src/core/types.ts';
import { type Order, REMOVED, Store } from '../../src/store/store.ts';
import { note, person, settings } from '../helpers.ts';

let folder: string;
let store: Store;
let now: number;
let count: number;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'relay-'));
  now = 1_800_000_000_000;
  count = 0;
  store = new Store(folder, settings, () => now);
});
afterEach(() => {
  store.close();
  rmSync(folder, { recursive: true });
});

const priya = person('priya');
const newItem: Order = {
  do: 'create',
  type: 'customer-feature-rollout',
  title: 'Export feature',
  outcome: 'Customers export.',
  owner: 'priya',
};

function run(order: Order, actor: Actor = priya) {
  now += 1000;
  const answer = store.run(order, actor, `request-${++count}`);
  if (!answer.ok) throw new Error(`${order.do}: ${answer.text}`);
  return answer;
}

/** An item in work with one result. */
function begun(text = 'The scope.') {
  run(newItem);
  run({ do: 'claim', item: 'W-1' });
  run({ do: 'add_result', item: 'W-1', claim: 1, name: 'scope', text });
}

test('of 40 programs that claim one item, one gets it', async () => {
  run(newItem);
  const start = String(Date.now() + 4000);
  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      promisify(execFile)(process.execPath, [
        '--no-warnings',
        'tests/store/claimer.ts',
        folder,
        start,
        String(i),
      ]),
    ),
  );
  const words = results.map((result) => result.stdout.trim());
  expect(words.filter((word) => word === 'won')).toHaveLength(1);
  expect(words.filter((word) => word === 'wrong_state')).toHaveLength(39);
  expect(store.log('W-1').filter((entry) => entry.kind === 'claimed')).toHaveLength(1);
}, 60_000);

describe('a repeated request', () => {
  test('gets the first answer and does nothing new', () => {
    const first = store.run(newItem, priya, 'request-a');
    expect(store.run(newItem, priya, 'request-a')).toEqual(first);
    expect(store.snapshot().world.items.size).toBe(1);
  });

  test('is refused when the content differs', () => {
    store.run(newItem, priya, 'request-a');
    const other = store.run({ ...newItem, title: 'Other' }, priya, 'request-a');
    expect(other).toMatchObject({ ok: false, code: 'invalid' });
  });
});

describe('the log', () => {
  test('cannot change, and no entry can go', () => {
    begun();
    const raw = new Database(join(folder, 'relay.db'));
    for (const sql of [
      'delete from log where n = 1',
      "update log set actor = '{}' where n = 1",
      "update log set text = 'x' where n = 1",
      "update log set blanked = 1, kind = 'note' where n = 1",
    ]) {
      expect(() => raw.exec(sql), sql).toThrow(/entry/);
    }
    raw.close();
  });

  test('adds up to the stored state, also after a new start', () => {
    begun();
    run({ do: 'hand_off', item: 'W-1', claim: 1, note });
    store.close();
    store = new Store(folder, settings, () => now);
    expect(store.differences()).toEqual([]);
    expect(
      store
        .item('W-1')!
        .steps.map((step) => step.status)
        .slice(0, 3),
    ).toEqual(['done', 'queued', 'not_started']);
  });

  test('shows when the stored state was changed by hand', () => {
    begun();
    const raw = new Database(join(folder, 'relay.db'));
    raw.exec(`update items set state = replace(state, 'in_work', 'queued')`);
    raw.close();
    expect(store.differences()).toEqual(['W-1']);
  });

  test('has running numbers without a gap', () => {
    begun();
    const numbers = store.after(0).map((entry) => entry.n);
    expect(numbers).toEqual(numbers.map((_, i) => i + 1));
  });
});

describe('blank an entry', () => {
  test('removes the words from the log, the state, the file and the database file', () => {
    run({ ...newItem, title: 'hunter2-secret' });
    run({ do: 'claim', item: 'W-1' });
    run({ do: 'add_result', item: 'W-1', claim: 1, name: 'scope', text: 'hunter3-secret' });
    for (const entry of store.log('W-1')) {
      if (JSON.stringify(entry).includes('hunter2') || entry.kind === 'result_added') {
        expect(store.blank(entry.n, priya, 'It has a password').ok).toBe(true);
      }
    }
    expect(store.item('W-1')!.title).toBe(REMOVED);
    expect(store.result('W-1', 'scope', 1)).toBe(REMOVED);
    expect(store.log('W-1').at(-1)).toMatchObject({ kind: 'blanked', actor: priya });
    expect(store.differences()).toEqual([]);
    for (const file of ['relay.db', 'relay.db-wal']) {
      expect(readFileSync(join(folder, file)).toString('latin1'), file).not.toContain('hunter');
    }
  });

  test('is for the administrator only', () => {
    begun();
    expect(store.blank(1, person('sam'), 'x')).toMatchObject({ code: 'not_permitted' });
  });
});

describe('results', () => {
  test('keep each version', () => {
    begun('One.');
    run({ do: 'add_result', item: 'W-1', claim: 1, name: 'scope', text: 'Two.' });
    expect(store.result('W-1', 'scope', 1)).toBe('One.');
    expect(store.result('W-1', 'scope', 2)).toBe('Two.');
  });

  test('do not open when the file was changed', () => {
    begun();
    writeFileSync(join(folder, 'results/W-1/scope.v1.md'), 'Other.');
    expect(() => store.result('W-1', 'scope', 1)).toThrow(/changed/);
  });

  test('open by a name of the item only', () => {
    begun();
    expect(store.result('W-1', '../../relay.db', 1)).toBeUndefined();
  });
});

describe('the clock', () => {
  test('a silent agent loses its item, and an agent that reports keeps it', () => {
    begun();
    run({ do: 'hand_off', item: 'W-1', claim: 1, note });
    const sam = person('sam');
    run({ do: 'claim', item: 'W-1' }, sam);
    run({ do: 'add_result', item: 'W-1', claim: 2, name: 'solution-note', text: 'x' }, sam);
    run({ do: 'hand_off', item: 'W-1', claim: 2, note }, sam);
    const agent: Actor = { kind: 'agent', id: 'docs-agent' };
    run({ do: 'claim', item: 'W-1' }, agent);
    now += 9 * 60_000;
    expect(store.report('W-1', 2, agent)).toBe(false);
    expect(store.report('W-1', 3, agent)).toBe(true);
    now += 9 * 60_000;
    expect(store.sweep()).toBe(0);
    now += 2 * 60_000;
    expect(store.sweep()).toBeGreaterThan(0);
    const docs = store.item('W-1')!.steps.find((step) => step.stage === 'documentation');
    expect(docs).toMatchObject({ status: 'queued', front: true, holder: null });
    expect(store.report('W-1', 3, agent)).toBe(false);
    expect(store.differences()).toEqual([]);
  });
});

describe('keys', () => {
  test('end at their time, and the database does not have them', () => {
    const key = { kind: 'session', agent: 'docs-agent', item: 'W-1', claim: 3 } as const;
    const secret = store.makeKey(key, 30);
    expect(store.readKey(secret)).toEqual(key);
    const raw = new Database(join(folder, 'relay.db'));
    expect(JSON.stringify(raw.prepare('select * from keys').all())).not.toContain(secret);
    raw.close();
    now += 30 * 60_000;
    expect(store.readKey(secret)).toBeUndefined();
  });

  test('no other user of the computer can open the folder', () => {
    expect(statSync(folder).mode & 0o077).toBe(0);
  });
});
