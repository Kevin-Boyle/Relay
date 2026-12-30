import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyAll, emptyWorld, type World } from '../core/apply.ts';
import { decide, sweep } from '../core/decide.ts';
import { ended } from '../core/queue.ts';
import type { Actor, Command, Item, ItemId, LogEvent, Refusal, Settings } from '../core/types.ts';
import { SCHEMA } from './schema.ts';

export interface Entry extends LogEvent {
  n: number;
  blanked: boolean;
}

export type Answer = { ok: true; item: ItemId | null; n: number } | Refusal;

/** The text of a result travels beside the command, because the rules need only its hash. */
export type Order =
  | Exclude<Command, { do: 'add_result' }>
  | { do: 'add_result'; item: ItemId; claim: number; name: string; text: string };

export type Key =
  | { kind: 'login' | 'browser' }
  /** For the program that starts an agent. */
  | { kind: 'agent'; agent: string }
  /** For one session of an agent, with one item and one claim. */
  | { kind: 'session'; agent: string; item: ItemId; claim: number };

export const REMOVED = '[removed]';
/** The fields of an entry that hold words of a person or an agent. */
const WORDS = new Set([
  'text',
  'title',
  'outcome',
  'done',
  'next',
  'watch',
  'reason',
  'label',
  'effect',
]);

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

interface Row {
  n: number;
  item: string | null;
  at: number;
  actor: string;
  team: string | null;
  stage: string | null;
  claim: number | null;
  kind: string;
  text: string;
  data: string;
  blanked: number;
}

const entryOf = (row: Row): Entry =>
  ({
    n: row.n,
    item: row.item,
    at: row.at,
    actor: JSON.parse(row.actor),
    team: row.team,
    stage: row.stage,
    claim: row.claim,
    kind: row.kind,
    text: row.text,
    data: JSON.parse(row.data),
    blanked: row.blanked === 1,
  }) as Entry;

export class Store {
  readonly settings: Settings;
  /** Sends 'change' after new entries are safe in the database. */
  readonly changes = new EventEmitter();
  private readonly db: Database.Database;
  private readonly folder: string;
  private readonly clock: () => number;

  constructor(folder: string, settings: Settings, clock: () => number = Date.now) {
    this.settings = settings;
    this.folder = folder;
    this.clock = clock;
    this.changes.setMaxListeners(0);
    // Other users of the computer must not read the keys or the texts.
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    this.db = new Database(join(folder, 'relay.db'), { timeout: 10_000 });
    this.db.pragma('journal_mode = wal');
    this.db.pragma('synchronous = full');
    // Writes zeros over removed words. Without it they stay in the free parts of the file.
    this.db.pragma('secure_delete = on');
    this.write(() => {
      this.db.exec(SCHEMA);
      // An older version had no claim in a key. Keys are for a short time, so new ones replace them.
      const columns = this.db.pragma('table_info(keys)') as { name: string }[];
      if (!columns.some((one) => one.name === 'claim')) this.db.exec(`drop table keys; ${SCHEMA}`);
    });
  }

  close(): void {
    this.db.close();
  }

  /** Takes the write lock before it reads. Two programs thus never decide on the same old state. */
  private write<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }

  // --- Commands ------------------------------------------------------------------------------------

  /** Does a command one time. A second call with the same request id gets the first answer. */
  run(order: Order, actor: Actor, request: string): Answer {
    const who = `${actor.kind}:${actor.id}`;
    const hash = sha(JSON.stringify(order));
    const answer = this.write((): Answer => {
      const before = this.db
        .prepare('select hash, item, n from requests where id = ? and actor = ?')
        .get(request, who) as { hash: string; item: string | null; n: number } | undefined;
      if (before) {
        if (before.hash === hash) return { ok: true, item: before.item, n: before.n };
        return { ok: false, code: 'invalid', text: 'This request id belongs to another request.' };
      }
      const command: Command =
        order.do === 'add_result'
          ? {
              do: order.do,
              item: order.item,
              claim: order.claim,
              name: order.name,
              hash: sha(order.text),
            }
          : order;
      if (order.do === 'add_result' && order.text.trim() === '') {
        return { ok: false, code: 'invalid', text: 'The result has no text.' };
      }
      const world = this.load('item' in command ? command.item : null);
      const outcome = decide(world, command, actor, {
        settings: this.settings,
        now: this.clock(),
        newId: this.newId(),
      });
      if (!outcome.ok) return outcome;
      if (order.do === 'add_result') {
        const { version } = outcome.events[0]!.data.result!;
        // The file comes first. A file without an entry does no harm, but an entry needs its file.
        this.writeResult(order.item, order.name, version, order.text);
      }
      const n = this.save(world, outcome.events, request);
      this.db
        .prepare('insert into requests (id, actor, hash, item, n) values (?, ?, ?, ?, ?)')
        .run(request, who, hash, outcome.item, n);
      return { ok: true, item: outcome.item, n };
    });
    if (answer.ok) this.changes.emit('change');
    return answer;
  }

  /** The work of the clock. The service calls it again and again. */
  sweep(): number {
    const count = this.write(() => {
      const world = this.load(null);
      const report = this.db.prepare('select at from reports where item = ? and claim = ?');
      const events = sweep(
        world,
        { settings: this.settings, now: this.clock(), newId: '' },
        (item) => (report.get(item.id, item.claim) as { at: number } | undefined)?.at ?? null,
      );
      if (events.length > 0) this.save(world, events, null);
      return events.length;
    });
    if (count > 0) this.changes.emit('change');
    return count;
  }

  /** An agent session is alive. This is not in the log, because it would hide the other entries. */
  report(id: ItemId, claim: number, actor: Actor): boolean {
    return this.write(() => {
      const item = this.item(id);
      const holds =
        item?.claim === claim && item.holder?.kind === actor.kind && item.holder.id === actor.id;
      if (!holds) return false;
      this.db
        .prepare(
          'insert into reports values (?, ?, ?) on conflict (item) do update set claim = excluded.claim, at = excluded.at',
        )
        .run(id, claim, this.clock());
      return true;
    });
  }

  /** Blanks the words of an entry, for example a password. The entry stays, and a new one tells why. */
  blank(n: number, actor: Actor, reason: string): Answer {
    if (actor.kind !== 'person' || actor.id !== this.settings.company.admin) {
      return { ok: false, code: 'not_permitted', text: 'Only the administrator can do this.' };
    }
    if (reason.trim() === '') return { ok: false, code: 'invalid', text: 'Give a reason.' };
    const answer = this.write((): Answer => {
      const row = this.db.prepare('select * from log where n = ?').get(n) as Row | undefined;
      if (!row) return { ok: false, code: 'not_found', text: `There is no entry ${n}.` };
      if (row.blanked) return { ok: false, code: 'wrong_state', text: 'It is blank already.' };
      const data = JSON.parse(row.data, (key, value) =>
        WORDS.has(key) && typeof value === 'string' && value !== '' ? REMOVED : value,
      );
      this.db
        .prepare('update log set text = ?, data = ?, blanked = 1 where n = ?')
        .run(REMOVED, JSON.stringify(data), n);
      const entry = entryOf(row);
      if (entry.item !== null && entry.data.result) {
        const { name, version } = entry.data.result;
        this.writeResult(entry.item, name, version, REMOVED);
      }
      const event: LogEvent = {
        item: entry.item,
        at: this.clock(),
        actor,
        team: entry.team,
        stage: entry.stage,
        claim: null,
        kind: 'blanked',
        text: `Entry ${n}. ${reason.trim()}`,
        data: {},
      };
      const last = this.append(event, null);
      // The stored state has the same words, so it comes from the log again.
      if (entry.item !== null) {
        const log = this.log(entry.item);
        this.saveItem(applyAll(emptyWorld(), log).items.get(entry.item)!);
      }
      return { ok: true, item: entry.item, n: last };
    });
    // The recent changes are also in a second file, which still has the words.
    if (answer.ok) this.db.pragma('wal_checkpoint(truncate)');
    if (answer.ok) this.changes.emit('change');
    return answer;
  }

  private newId(): ItemId {
    const row = this.db.prepare('select max(number) as last from items').get() as {
      last: number | null;
    };
    return `W-${(row.last ?? 0) + 1}`;
  }

  private save(before: World, events: LogEvent[], request: string | null): number {
    let last = 0;
    for (const event of events) last = this.append(event, request);
    const after = applyAll(before, events);
    for (const [id, item] of after.items) {
      if (before.items.get(id) !== item) this.saveItem(item);
    }
    this.db.prepare('delete from stopped').run();
    for (const scope of after.stopped) {
      this.db.prepare('insert into stopped values (?)').run(scope);
    }
    return last;
  }

  private append(event: LogEvent, request: string | null): number {
    const { lastInsertRowid } = this.db
      .prepare(
        'insert into log (item, at, actor, team, stage, claim, kind, text, data, request) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        event.item,
        event.at,
        JSON.stringify(event.actor),
        event.team,
        event.stage,
        event.claim,
        event.kind,
        event.text,
        JSON.stringify(event.data),
        request,
      );
    return Number(lastInsertRowid);
  }

  private saveItem(item: Item): void {
    this.db
      .prepare(
        'insert into items values (?, ?, ?, ?) on conflict (id) do update set ended = excluded.ended, state = excluded.state',
      )
      .run(item.id, Number(item.id.slice(2)), Number(ended(item)), JSON.stringify(item));
  }

  // --- Reading -------------------------------------------------------------------------------------

  /** The open items, and those that the command touches. Old items stay on the disk. */
  private load(also: ItemId | null): World {
    const world = emptyWorld();
    const rows = this.db.prepare('select state from items where ended = 0').all() as {
      state: string;
    }[];
    for (const row of rows) {
      const item = JSON.parse(row.state) as Item;
      world.items.set(item.id, item);
    }
    const add = (id: ItemId | null) => {
      if (id === null || world.items.has(id)) return;
      const item = this.item(id);
      if (item) world.items.set(id, item);
    };
    add(also);
    for (const item of [...world.items.values()]) for (const id of item.sideRequests) add(id);
    for (const { scope } of this.db.prepare('select scope from stopped').all() as {
      scope: string;
    }[]) {
      world.stopped.add(scope);
    }
    return world;
  }

  /** All open items and the newest ended ones, with the number of the last entry they contain. */
  snapshot(endedCount = 50): { n: number; world: World } {
    return this.db.transaction(() => {
      const world = this.load(null);
      const rows = this.db
        .prepare('select state from items where ended = 1 order by number desc limit ?')
        .all(endedCount) as { state: string }[];
      for (const row of rows) {
        const item = JSON.parse(row.state) as Item;
        world.items.set(item.id, item);
      }
      return { n: this.last(), world };
    })();
  }

  last(): number {
    const row = this.db.prepare('select max(n) as n from log').get() as { n: number | null };
    return row.n ?? 0;
  }

  item(id: ItemId): Item | undefined {
    const row = this.db.prepare('select state from items where id = ?').get(id) as
      | { state: string }
      | undefined;
    return row && (JSON.parse(row.state) as Item);
  }

  log(item: ItemId): Entry[] {
    return (this.db.prepare('select * from log where item = ? order by n').all(item) as Row[]).map(
      entryOf,
    );
  }

  after(n: number): Entry[] {
    return (this.db.prepare('select * from log where n > ? order by n').all(n) as Row[]).map(
      entryOf,
    );
  }

  /** The items whose stored state is not what their log adds up to. It must always be empty. */
  differences(): ItemId[] {
    return this.db.transaction(() => {
      const wrong: ItemId[] = [];
      for (const { id, state } of this.db.prepare('select id, state from items').all() as {
        id: string;
        state: string;
      }[]) {
        const fromLog = applyAll(emptyWorld(), this.log(id)).items.get(id);
        if (canonical(fromLog) !== canonical(JSON.parse(state))) wrong.push(id);
      }
      return wrong;
    })();
  }

  // --- Results -------------------------------------------------------------------------------------

  private resultFile(item: ItemId, name: string, version: number): string {
    return join(this.folder, 'results', item, `${name}.v${version}.md`);
  }

  private writeResult(item: ItemId, name: string, version: number, text: string): void {
    const file = this.resultFile(item, name, version);
    mkdirSync(join(this.folder, 'results', item), { recursive: true });
    writeFileSync(`${file}.new`, text);
    renameSync(`${file}.new`, file);
  }

  /** The text of a result. The names come from the item, so a caller cannot name another file. */
  result(id: ItemId, name: string, version: number): string | undefined {
    const known = this.item(id)?.results.find(
      (one) => one.name === name && one.version === version,
    );
    if (!known) return undefined;
    const file = this.resultFile(id, known.name, known.version);
    if (!existsSync(file)) return undefined;
    const text = readFileSync(file, 'utf8');
    if (text !== REMOVED && sha(text) !== known.hash) {
      throw new Error(`The file of ${name} version ${version} of ${id} was changed`);
    }
    return text;
  }

  // --- Keys ----------------------------------------------------------------------------------------

  /** Makes a key. The database has only its hash, so a copy of the database opens nothing. */
  makeKey(key: Key, minutes: number): string {
    const secret = `relay_${randomBytes(32).toString('base64url')}`;
    const agent = 'agent' in key ? key.agent : null;
    const item = key.kind === 'session' ? key.item : null;
    const claim = key.kind === 'session' ? key.claim : null;
    this.write(() => {
      this.db.prepare('delete from keys where ends <= ?').run(this.clock());
      this.db
        .prepare('insert into keys values (?, ?, ?, ?, ?, ?)')
        .run(sha(secret), key.kind, agent, item, claim, this.clock() + minutes * 60_000);
    });
    return secret;
  }

  readKey(secret: string): Key | undefined {
    const row = this.db
      .prepare('select kind, agent, item, claim from keys where hash = ? and ends > ?')
      .get(sha(secret), this.clock()) as
      | { kind: Key['kind']; agent: string; item: string; claim: number }
      | undefined;
    if (!row) return undefined;
    const { kind, agent, item, claim } = row;
    if (kind === 'session') return { kind, agent, item, claim };
    return kind === 'agent' ? { kind, agent } : { kind };
  }

  /** Ends a key. True when it was there, so that a login code works one time only. */
  endKey(secret: string): boolean {
    return this.write(
      () => this.db.prepare('delete from keys where hash = ?').run(sha(secret)).changes === 1,
    );
  }
}

/** The same text for the same content. The order of the fields does not count. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, one) =>
    one && typeof one === 'object' && !Array.isArray(one)
      ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)))
      : one,
  );
}
