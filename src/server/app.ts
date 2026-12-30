import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type { Actor, RefusalCode } from '../core/types.ts';
import type { Key, Store } from '../store/store.ts';
import { orderShape } from './orders.ts';

export interface AppOptions {
  /** The names of this service that a browser can use, for example "127.0.0.1:4750". */
  hosts: string[];
  /** Who sits at the keyboard. The log has this name beside the made-up person. */
  operator: string;
  /** The folder with the built page. */
  pages?: string;
}

type Env = { Variables: { key: Key; secret: string } };

const COOKIE = 'relay';
const BROWSER_MINUTES = 60 * 24 * 7;

const STATUS: Record<RefusalCode, 400 | 403 | 404 | 409> = {
  not_found: 404,
  not_permitted: 403,
  wrong_state: 409,
  old_claim: 409,
  limit: 409,
  not_next: 409,
  stopped: 409,
  check_failed: 409,
  invalid: 400,
};

const request = z.string().min(8).max(100);
const refusal = (code: string, text: string) => ({ ok: false as const, code, text });

export function makeApp(store: Store, options: AppOptions): Hono<Env> {
  const app = new Hono<Env>();
  const origins = new Set(options.hosts.map((host) => `http://${host}`));

  app.use(async (c, next) => {
    // A web page can point its own name at this computer. The Host header then has that name.
    if (!options.hosts.includes(c.req.header('host') ?? '')) {
      return c.json(refusal('not_permitted', 'Unknown host.'), 403);
    }
    const origin = c.req.header('origin');
    if (origin !== undefined && !origins.has(origin)) {
      return c.json(refusal('not_permitted', 'Unknown origin.'), 403);
    }
    await next();
    c.header('x-content-type-options', 'nosniff');
    c.header('x-frame-options', 'DENY');
    c.header('referrer-policy', 'no-referrer');
    c.header(
      'content-security-policy',
      "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
  });
  app.use(bodyLimit({ maxSize: 1_000_000 }));
  app.onError((error, c) => {
    console.error(error);
    return c.json(refusal('failed', 'The service had an error. Its window shows more.'), 500);
  });

  // The code is in the part after "#", which a browser does not send. It thus is in no list of requests.
  app.post('/api/login', async (c) => {
    const body = z.object({ code: z.string().max(200) }).safeParse(await json(c));
    const code = body.success ? body.data.code : '';
    if (store.readKey(code)?.kind !== 'login' || !store.endKey(code)) {
      return c.json(refusal('not_permitted', 'This link is used or too old.'), 401);
    }
    setCookie(c, COOKIE, store.makeKey({ kind: 'browser' }, BROWSER_MINUTES), {
      httpOnly: true,
      sameSite: 'Strict',
      path: '/',
      maxAge: BROWSER_MINUTES * 60,
    });
    return c.json({ ok: true });
  });

  app.use('/api/*', async (c, next) => {
    const bearer = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1];
    const secret = bearer ?? getCookie(c, COOKIE);
    const key = secret === undefined ? undefined : store.readKey(secret);
    // A key for one use does not work in the other place.
    if (!key || key.kind !== (bearer === undefined ? 'browser' : 'agent')) {
      return c.json(refusal('no_key', 'Sign in first.'), 401);
    }
    // A browser sends the cookie by itself, so a change must also come from a page of this service.
    if (key.kind === 'browser' && c.req.method !== 'GET' && c.req.header('origin') === undefined) {
      return c.json(refusal('not_permitted', 'The request has no origin.'), 403);
    }
    c.set('key', key);
    c.set('secret', secret!);
    return next();
  });

  const onlyBrowser = (c: Context<Env>) => c.get('key').kind === 'browser';
  const mayRead = (c: Context<Env>, item: string) => {
    const key = c.get('key');
    if (key.kind !== 'agent' || key.item === null || key.item === item) return true;
    // An agent also needs the item that asked for its side request, and the answers to its own.
    const own = store.item(key.item);
    return own?.parent === item || own?.sideRequests.includes(item) === true;
  };
  const noItem = (c: Context<Env>) => c.json(refusal('not_found', 'There is no such item.'), 404);
  const forPeople = (c: Context<Env>) =>
    c.json(refusal('not_permitted', 'This is for the browser only.'), 403);

  app.post('/api/logout', (c) => {
    const secret = getCookie(c, COOKIE);
    if (secret) store.endKey(secret);
    deleteCookie(c, COOKIE);
    return c.json({ ok: true });
  });

  app.get('/api/state', (c) => {
    if (!onlyBrowser(c)) return forPeople(c);
    const { n, world } = store.snapshot();
    return c.json({
      n,
      now: Date.now(),
      operator: options.operator,
      settings: store.settings,
      items: [...world.items.values()],
      stopped: [...world.stopped],
    });
  });

  app.get('/api/items/:id', (c) => {
    const id = c.req.param('id');
    const item = mayRead(c, id) ? store.item(id) : undefined;
    return item ? c.json({ item }) : noItem(c);
  });

  app.get('/api/items/:id/log', (c) => {
    const id = c.req.param('id');
    if (!mayRead(c, id) || !store.item(id)) return noItem(c);
    return c.json({ entries: store.log(id) });
  });

  app.get('/api/items/:id/results/:name/:version', (c) => {
    const { id, name, version } = c.req.param();
    const text = mayRead(c, id) ? store.result(id, name, Number(version)) : undefined;
    // Plain text only. The words of an agent never run as a page.
    return text === undefined ? noItem(c) : c.text(text);
  });

  /** New entries of the log. After a break, the browser sends the last number that it has. */
  app.get('/api/events', (c) => {
    if (!onlyBrowser(c)) return forPeople(c);
    const from = Number(c.req.header('last-event-id') ?? c.req.query('after') ?? store.last());
    return streamSSE(c, async (stream) => {
      let n = Number.isInteger(from) && from >= 0 ? from : store.last();
      let wake = () => {};
      const onChange = () => wake();
      store.changes.on('change', onChange);
      stream.onAbort(() => {
        store.changes.off('change', onChange);
        wake();
      });
      // A stream can stay open for days, so it ends when its key ends.
      while (!stream.aborted && store.readKey(c.get('secret'))) {
        const changed = new Promise<void>((resolve) => {
          wake = resolve;
        });
        const entries = store.after(n);
        if (entries.length > 0) {
          // One command can write several entries. They go together, because the page must not show the
          // state between them.
          n = entries.at(-1)!.n;
          await stream.writeSSE({ id: String(n), data: JSON.stringify(entries) });
          continue;
        }
        // A line each 15 seconds shows both sides that the connection is alive.
        const quiet = setTimeout(wake, 15_000);
        await changed;
        clearTimeout(quiet);
        if (!stream.aborted) await stream.writeSSE({ event: 'alive', data: '' });
      }
    });
  });

  app.post('/api/commands', async (c) => {
    const body = z
      .object({ request, as: z.string().optional(), command: orderShape })
      .safeParse(await json(c));
    if (!body.success) return c.json(refusal('invalid', z.prettifyError(body.error)), 400);
    const { command, as } = body.data;
    const key = c.get('key');
    let actor: Actor;
    if (key.kind === 'agent') {
      if (key.item !== null && !('item' in command && command.item === key.item)) {
        return c.json(refusal('not_permitted', `This key is for ${key.item} only.`), 403);
      }
      actor = { kind: 'agent', id: key.agent };
    } else {
      if (as === undefined) return c.json(refusal('invalid', 'Say who acts.'), 400);
      actor = { kind: 'person', id: as, by: options.operator };
    }
    const answer = store.run(command, actor, body.data.request);
    return answer.ok ? c.json(answer) : c.json(answer, STATUS[answer.code]);
  });

  app.post('/api/items/:id/report', async (c) => {
    const key = c.get('key');
    const id = c.req.param('id');
    const body = z.object({ claim: z.number().int() }).safeParse(await json(c));
    if (key.kind !== 'agent' || !body.success || (key.item !== null && key.item !== id)) {
      return c.json(refusal('invalid', 'Only the agent that holds the item reports.'), 400);
    }
    const holds = store.report(id, body.data.claim, { kind: 'agent', id: key.agent });
    return holds ? c.json({ ok: true }) : c.json(refusal('old_claim', 'The claim has ended.'), 409);
  });

  app.post('/api/log/:n/blank', async (c) => {
    if (!onlyBrowser(c)) return forPeople(c);
    const body = z
      .object({ as: z.string(), reason: z.string().max(2000) })
      .safeParse(await json(c));
    if (!body.success) return c.json(refusal('invalid', 'Say who acts, and why.'), 400);
    const actor: Actor = { kind: 'person', id: body.data.as, by: options.operator };
    const answer = store.blank(Number(c.req.param('n')), actor, body.data.reason);
    return answer.ok ? c.json(answer) : c.json(answer, STATUS[answer.code]);
  });

  app.all('/api/*', (c) => c.json(refusal('not_found', 'There is no such address.'), 404));

  // The page has an address for each item, and all of them are the same file.
  if (options.pages) {
    app.use(serveStatic({ root: options.pages }));
    app.get('*', serveStatic({ root: options.pages, path: 'index.html' }));
  }
  return app;
}

/** A form of another page cannot send this content type without a question to this service first. */
async function json(c: Context): Promise<unknown> {
  if (!c.req.header('content-type')?.startsWith('application/json')) return undefined;
  return c.req.json().catch(() => undefined);
}
