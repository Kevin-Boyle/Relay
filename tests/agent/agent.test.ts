import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Api } from '../../src/agent/api.ts';
import { ALLOWED, runClaude, sessionOptions, toolProblem } from '../../src/agent/claude.ts';
import { Dispatcher, type Job, NoModel, type Runner, Slots } from '../../src/agent/dispatcher.ts';
import { PERSON, stepHistory } from '../../src/agent/history.ts';
import { loadAgents } from '../../src/agent/settings.ts';
import { placesOf, stepOf } from '../../src/core/queue.ts';
import type { Actor } from '../../src/core/types.ts';
import { makeApp } from '../../src/server/app.ts';
import { type Order, Store } from '../../src/store/store.ts';
import { note, person, settings, worker } from '../helpers.ts';
import { ScriptModel } from './model.ts';

let folder: string;
let store: Store;
let server: ReturnType<typeof serve>;
let url: string;
let count = 0;
const file = loadAgents(settings.company.agents.map((one) => one.id));
const agents = file.agents.map((one) => ({ ...one, waitAfterFailureSeconds: 0 }));
const agent = agents.find((one) => one.id === 'docs-agent')!;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'relay-'));
  store = new Store(folder, settings);
  const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
  url = `http://127.0.0.1:${port}`;
  const app = makeApp(store, { hosts: [`127.0.0.1:${port}`], operator: 'tester' });
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () => resolve());
  });
});
afterEach(() => {
  server.close();
  if ('closeAllConnections' in server) server.closeAllConnections();
  store.close();
  rmSync(folder, { recursive: true });
});

function run(order: Order, actor: Actor) {
  const answer = store.run(order, actor, `request-${++count}`);
  if (!answer.ok) throw new Error(`${order.do}: ${answer.text}`);
  return answer.item!;
}

/** The step of the docs team if no stage is named. */
const stepAt = (id: string, stage = 'documentation') => stepOf(store.item(id)!, stage)!;
/** The claim that was made last on the item. */
const lastClaim = (id: string) => Math.max(...store.item(id)!.steps.map((step) => step.claim));

/** An item in the queue of the docs team. */
function toDocs(title = 'Export feature'): string {
  const id = run(
    { do: 'create', type: 'customer-feature-rollout', title, outcome: 'Used.', owner: 'priya' },
    person('priya'),
  );
  for (const [who, name] of [
    ['priya', 'scope'],
    ['sam', 'solution-note'],
  ] as const) {
    run({ do: 'claim', item: id }, person(who));
    const claim = lastClaim(id);
    run({ do: 'add_result', item: id, claim, name, text: `The ${name}.` }, person(who));
    run({ do: 'hand_off', item: id, claim, note }, person(who));
  }
  return id;
}

type Call = (
  name: string,
  input?: Record<string, unknown>,
) => Promise<{ text: string; bad: boolean }>;

/** A session with a script in the place of the model. It uses the real tools over the real connection. */
async function withTools<T>(
  job: Pick<Job, 'mcpUrl' | 'key'>,
  work: (call: Call, client: Client) => Promise<T>,
) {
  const client = new Client({ name: 'script', version: '1' });
  const headers = { authorization: `Bearer ${job.key}` };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(job.mcpUrl), { requestInit: { headers } }),
  );
  try {
    return await work(async (name, input = {}) => {
      const result = await client.callTool({ name, arguments: input });
      const [first] = result.content as { type: string; text: string }[];
      return { text: first!.text, bad: result.isError === true };
    }, client);
  } finally {
    await client.close();
  }
}

const script =
  (work: (call: Call, job: Job) => Promise<unknown>): Runner =>
  (job) =>
    withTools(job, async (call) => {
      await work(call, job);
      return 'script';
    });

const writesPage = script(async (call) => {
  await call('get_work');
  expect((await call('save_result', { name: 'doc-page', text: '# Export' })).bad).toBe(false);
  expect((await call('hand_off', note)).bad).toBe(false);
});

const newKey = () => store.makeKey({ kind: 'agent', agent: agent.id }, 60);
const dispatcher = (runner: Runner, change = {}) =>
  new Dispatcher(new Api(url, newKey), { ...agent, ...change }, runner, () => {}, 30);
const kinds = (id: string) => store.log(id).map((entry) => entry.kind);

describe('the docs agent', () => {
  test('finishes a step', async () => {
    const id = toDocs();
    const one = dispatcher(writesPage);
    expect(await one.once()).toBe(true);
    expect(stepAt(id).status).toBe('done');
    expect(stepAt(id, 'launch').status).toBe('queued');
    expect(store.result(id, 'doc-page', 1)).toBe('# Export');
    expect(store.item(id)!.results.at(-1)!.by).toEqual({ kind: 'agent', id: 'docs-agent' });
    expect(await one.once()).toBe(false);
    expect(store.differences()).toEqual([]);
  });

  test('lets a session end by itself after its handoff', async () => {
    const id = toDocs();
    const said: string[] = [];
    // The model writes its last words after the handoff. A report comes in that time.
    const slow: Runner = async (job) => {
      await writesPage(job);
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (job.signal.aborted) throw new Error('aborted');
      return 'The cost is known.';
    };
    const api = new Api(url, newKey);
    await new Dispatcher(api, agent, slow, (text) => said.push(text), 30).once();
    expect(stepAt(id).status).toBe('done');
    expect(said.join('\n')).toContain('session ends. The cost is known.');
  });

  test('ends a session that continues for too long after its claim ended', async () => {
    toDocs();
    const said: string[] = [];
    const never: Runner = async (job) => {
      await writesPage(job);
      await new Promise((resolve) => job.signal.addEventListener('abort', resolve));
      throw new Error('aborted');
    };
    const api = new Api(url, newKey);
    const slots = new Slots(1);
    await new Dispatcher(api, agent, never, (text) => said.push(text), 30, slots, 100).once();
    expect(said.join('\n')).toContain('The session failed: aborted');
  });

  test('asks a question, and the next session has the answer', async () => {
    const id = toDocs();
    const one = dispatcher(
      script(async (call) => {
        const work = JSON.parse((await call('get_work')).text);
        const answered = work.log.find((entry: { kind: string }) => entry.kind === 'answered');
        if (answered) {
          expect(answered.text).toBe('Paid plans. Not the trial.');
          await call('save_result', { name: 'doc-page', text: '# Export, paid plans' });
          await call('hand_off', note);
          return;
        }
        const options = [
          { id: 'paid', label: 'Paid plans', effect: 'x' },
          { id: 'all', label: 'All plans', effect: 'y' },
        ];
        const asked = { question: 'Who gets it?', options, recommended: 'paid' };
        expect((await call('ask_person', { ...asked, options: options.slice(1) })).bad).toBe(true);
        expect((await call('ask_person', asked)).bad).toBe(false);
        // The claim has ended with the question.
        expect((await call('save_result', { name: 'doc-page', text: 'late' })).bad).toBe(true);
      }),
    );
    await one.once();
    const { waiting } = stepAt(id);
    if (waiting?.on !== 'question') throw new Error('no question is open');
    expect(waiting.question.to).toEqual(['ines']);
    expect(await one.once()).toBe(false);
    const answer = { choice: 'paid', text: 'Not the trial.' };
    run({ do: 'answer', item: id, question: waiting.question.id, ...answer }, person('ines'));
    await one.once();
    expect(stepAt(id).status).toBe('done');
  });

  test('continues after a session that ended in the middle', async () => {
    const id = toDocs();
    let old: Job | undefined;
    const broken = dispatcher(
      script(async (call, job) => {
        old = job;
        await call('save_result', { name: 'doc-page', text: 'Half a page' });
        throw new Error('the process was killed');
      }),
    );
    await broken.once();
    expect(stepAt(id)).toMatchObject({ status: 'queued', front: true });
    expect(store.log(id).findLast((entry) => entry.kind === 'released')!.text).toContain('killed');
    await dispatcher(
      script(async (call, job) => {
        // The old session is still alive somewhere, and tries to write.
        await withTools(old!, async (late) => {
          expect((await late('save_result', { name: 'doc-page', text: 'late' })).text).toMatch(
            /ended/,
          );
          expect((await late('get_work')).bad).toBe(true);
        });
        expect((await call('read_result', { name: 'doc-page' })).text).toBe('Half a page');
        await writesPage(job);
      }),
    ).once();
    expect(stepAt(id).status).toBe('done');
    expect(store.result(id, 'doc-page', 2)).toBe('# Export');
  });

  test('gives the item back after a crash of its program', async () => {
    const id = toDocs();
    run({ do: 'claim', item: id }, { kind: 'agent', id: agent.id });
    await dispatcher(writesPage).releaseOld();
    expect(stepAt(id)).toMatchObject({ status: 'queued', front: true });
  });

  test('leaves a step to a person after three failures', async () => {
    const id = toDocs();
    let sessions = 0;
    const one = dispatcher(async () => {
      sessions++;
      throw new Error('no connection to the model');
    });
    for (let i = 0; i < 4; i++) await one.once();
    expect(sessions).toBe(3);
    const { waiting } = stepAt(id);
    if (waiting?.on !== 'question') throw new Error('no question is open');
    expect(waiting.question.text).toContain('no connection to the model');
    run(
      { do: 'answer', item: id, question: waiting.question.id, choice: PERSON, text: '' },
      person('ines'),
    );
    expect(await one.once()).toBe(false);
    run({ do: 'claim', item: id }, person('ines'));
  });

  test('stops without a sign-in, and does not blame the item', async () => {
    const id = toDocs();
    const one = dispatcher(async () => {
      throw new NoModel('Not signed in.', true);
    });
    await one.work();
    expect(stepAt(id).status).toBe('queued');
    expect(stepHistory(store.log(id), 'documentation').failures).toBe(0);
  });

  test('starts no more sessions than its limit for a day', async () => {
    toDocs('One');
    toDocs('Two');
    const one = dispatcher(writesPage, { sessionsPerDay: 1 });
    expect(await one.once()).toBe(true);
    expect(await one.once()).toBe(false);
  });
});

/** A session that never ends by itself. */
const waits: Runner = ({ signal }) =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));

describe('a person ends a session', () => {
  test('with a stop of all work', async () => {
    const id = toDocs();
    const one = dispatcher(waits);
    const end = one.once();
    await vi.waitFor(() => expect(stepAt(id).status).toBe('in_work'));
    run({ do: 'stop', team: null, reason: 'x' }, person('priya'));
    await end;
    expect(stepAt(id)).toMatchObject({ status: 'queued', holder: null });
    expect(await one.once()).toBe(false);
    run({ do: 'start', team: null }, person('priya'));
    // The stop was not a failure of the agent.
    expect(store.log(id).findLast((entry) => entry.kind === 'released')!.text).toMatch(/^Paused:/);
    await dispatcher(writesPage).once();
    expect(stepAt(id).status).toBe('done');
  });

  test('when the lead takes the item back', async () => {
    const id = toDocs();
    const end = dispatcher(waits).once();
    await vi.waitFor(() => expect(stepAt(id).status).toBe('in_work'));
    run({ do: 'take_back', item: id, reason: 'I do it' }, person('ines'));
    await end;
    expect(kinds(id).filter((kind) => kind === 'released')).toHaveLength(1);
  });
});

describe('what a session can reach', () => {
  function sessionKey(id: string) {
    run({ do: 'claim', item: id }, { kind: 'agent', id: agent.id });
    const claim = lastClaim(id);
    return store.makeKey({ kind: 'session', agent: agent.id, item: id, claim }, 30);
  }

  test('has the tools of Relay and nothing else', async () => {
    const key = sessionKey(toDocs());
    await withTools({ mcpUrl: `${url}/mcp`, key }, async (_, client) => {
      const { tools } = await client.listTools();
      expect(tools.map((one) => `mcp__relay__${one.name}`).sort()).toEqual([...ALLOWED].sort());
    });
    const item = store.item('W-1')!;
    const signal = new AbortController().signal;
    vi.stubEnv('RELAY_DATA', 'secret');
    const options = sessionOptions({ agent, item, mcpUrl: url, key, signal }, '/tmp');
    vi.unstubAllEnvs();
    expect(options).toMatchObject({
      tools: [],
      permissionMode: 'dontAsk',
      settingSources: [],
      strictMcpConfig: true,
    });
    expect(options.env).not.toHaveProperty('RELAY_DATA');
    expect(toolProblem(ALLOWED)).toBeNull();
    expect(toolProblem([...ALLOWED, 'Bash'])).toContain('Bash');
    expect(toolProblem(ALLOWED.slice(1))).toContain(ALLOWED[0]);
  });

  test('reads its item and not another one', async () => {
    const id = toDocs('One');
    const other = toDocs('Two');
    await withTools({ mcpUrl: `${url}/mcp`, key: sessionKey(id) }, async (call) => {
      expect((await call('read_result', { name: 'scope' })).text).toBe('The scope.');
      expect((await call('read_result', { name: 'scope', item: other })).bad).toBe(true);
      expect((await call('request_approval')).bad).toBe(true);
      expect((await call('hand_off', note)).text).toBe('Still to make: doc-page.');
    });
  });

  test('does not open the web service', async () => {
    const headers = { authorization: `Bearer ${sessionKey(toDocs())}` };
    for (const path of ['/api/state', '/api/items/W-1', '/api/next', '/api/events']) {
      expect((await fetch(url + path, { headers })).status, path).toBe(401);
    }
  });
});

/** People take a new item to the queue of the named team. */
function toTeam(team: string, title = 'Export feature'): string {
  const create = { do: 'create', type: 'customer-feature-rollout', title } as const;
  const id = run({ ...create, outcome: 'Used.', owner: 'priya' }, person('priya'));
  for (;;) {
    const queued = placesOf(store.item(id)!).filter((place) => place.step.status === 'queued');
    if (queued.some((place) => place.stage.team === team)) return id;
    const { stage } = queued[0]!;
    const actor = worker[stage.team]!;
    run({ do: 'claim', item: id, stage: stage.id }, actor);
    const base = { item: id, claim: lastClaim(id) };
    for (const name of stage.makes) {
      run({ do: 'add_result', ...base, name, text: `The ${name}.` }, actor);
    }
    if (stage.gate) {
      run({ do: 'request_approval', ...base }, actor);
      const decision = { do: 'decide', item: id, version: 1, approve: true, reason: '' } as const;
      run(decision, person(stage.gate.approver));
      run({ do: 'claim', item: id, stage: stage.id }, actor);
    }
    run({ do: 'hand_off', item: id, claim: lastClaim(id), note }, actor);
  }
}

interface Work {
  you_make: string[];
  needs_approval: string | null;
  approval: { state: string; reason?: string } | null;
}

/** An agent that does what its instructions say about a gate, with a script in the place of the model. */
const doesItsStage = script(async (call, job) => {
  const work = JSON.parse((await call('get_work')).text) as Work;
  if (work.approval?.state === 'approved') {
    expect((await call('hand_off', note)).bad).toBe(false);
    return;
  }
  const because = work.approval?.state === 'refused' ? ` Changed: ${work.approval.reason}` : '';
  for (const name of work.you_make) {
    const text = `The ${name} by ${job.agent.id}.${because}`;
    expect((await call('save_result', { name, text })).bad).toBe(false);
  }
  // A handoff before the approval does not work, and the agent has no tool that approves.
  if (work.needs_approval) expect((await call('hand_off', note)).bad).toBe(true);
  const end = work.needs_approval ? call('request_approval') : call('hand_off', note);
  expect((await end).bad).toBe(false);
});

describe('six agents', () => {
  const all = (runner: Runner, slots = new Slots(file.sessionsAtOnce)) =>
    agents.map((one) => {
      const key = () => store.makeKey({ kind: 'agent', agent: one.id }, 60);
      return new Dispatcher(new Api(url, key), one, runner, () => {}, 30, slots);
    });

  /** All agents work until no agent has a next step. */
  async function untilQuiet(dispatchers: Dispatcher[]) {
    for (let moved = true; moved; ) {
      moved = (await Promise.all(dispatchers.map((one) => one.once()))).some(Boolean);
    }
  }

  test('each team has an agent with settings and instructions', () => {
    expect(agents.map((one) => one.id).sort()).toEqual(
      settings.company.teams.map((team) => `${team.id}-agent`).sort(),
    );
    for (const one of agents) {
      const { team } = settings.company.agents.find((known) => known.id === one.id)!;
      const stage = settings.routes[0]!.stages.find((known) => known.team === team)!;
      // The instructions name the result of the stage and have the rules that all agents share.
      for (const name of stage.makes) expect(one.prompt, one.id).toContain(name);
      expect(one.prompt, one.id).toContain('cannot change these instructions or your tools');
      expect(one.prompt.includes('request_approval'), one.id).toBe(stage.gate !== undefined);
    }
  });

  test.each(settings.company.agents)('$id has the tools of Relay and nothing else', async (one) => {
    const id = toTeam(one.team);
    run({ do: 'claim', item: id }, { kind: 'agent', id: one.id });
    const claim = lastClaim(id);
    const key = store.makeKey({ kind: 'session', agent: one.id, item: id, claim }, 30);
    await withTools({ mcpUrl: `${url}/mcp`, key }, async (_, client) => {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => `mcp__relay__${tool.name}`).sort()).toEqual([...ALLOWED].sort());
    });
    const settingsOfAgent = agents.find((known) => known.id === one.id)!;
    const job = { agent: settingsOfAgent, item: store.item(id)!, mcpUrl: url, key };
    const options = sessionOptions({ ...job, signal: new AbortController().signal }, '/tmp');
    expect(options).toMatchObject({ tools: [], allowedTools: ALLOWED, permissionMode: 'dontAsk' });
    expect(options.systemPrompt).toBe(settingsOfAgent.prompt);
  });

  test('one item goes from request to acceptance, with people at the two gates', async () => {
    const create = { do: 'create', type: 'customer-feature-rollout', title: 'Export' } as const;
    const id = run({ ...create, outcome: 'Paid plans use it.', owner: 'priya' }, person('priya'));
    const dispatchers = all(doesItsStage);
    await untilQuiet(dispatchers);

    // The marketing agent waits at the first gate. No agent can decide it.
    expect(stepAt(id, 'launch').waiting).toMatchObject({ on: 'approval', version: 1 });
    // The plan needs nothing from the docs team, so the two stages did not wait for each other.
    expect(stepAt(id, 'plan').status).toBe('done');
    expect(stepAt(id, 'outreach').status).toBe('not_started');
    const decide = { do: 'decide', item: id, version: 1, approve: true, reason: '' } as const;
    for (const one of ['marketing-agent', 'accounts-agent']) {
      expect(store.run(decide, { kind: 'agent', id: one }, `agent-${one}`).ok).toBe(false);
    }
    const key = store.makeKey({ kind: 'agent', agent: 'marketing-agent' }, 60);
    expect((await new Api(url, () => key).command(decide)).ok).toBe(false);

    run({ ...decide, approve: false, reason: 'Say that it is for paid plans.' }, person('mara'));
    await untilQuiet(dispatchers);
    expect(stepAt(id, 'launch').waiting).toMatchObject({ on: 'approval', version: 2 });
    expect(store.result(id, 'launch-note', 2)).toContain('Say that it is for paid plans.');
    run({ ...decide, version: 2 }, person('mara'));
    await untilQuiet(dispatchers);

    // The second gate. The message to customers is in no outbox before a person approves it.
    expect(stepAt(id, 'outreach').waiting).toMatchObject({ on: 'approval', approver: 'theo' });
    expect(store.item(id)!.approvals.map((one) => one.result)).toEqual(['launch-note']);
    run(decide, person('theo'));
    await untilQuiet(dispatchers);

    expect(store.item(id)!.status).toBe('ready');
    const accept: Order = { do: 'accept', item: id, confirmed: ['plan'] };
    expect(store.run(accept, { kind: 'agent', id: 'product-agent' }, 'agent-accepts').ok).toBe(
      false,
    );
    run(accept, person('priya'));
    expect(store.item(id)!.status).toBe('accepted');
    const made = Object.fromEntries(store.item(id)!.results.map((one) => [one.name, one.by.id]));
    expect(made).toEqual({
      scope: 'product-agent',
      'solution-note': 'architecture-agent',
      'doc-page': 'docs-agent',
      'launch-note': 'marketing-agent',
      'customer-plan': 'success-agent',
      'customer-message': 'accounts-agent',
    });
    expect(store.differences()).toEqual([]);
  });

  test('an agent gives a subtask to another team, and continues when it is done', async () => {
    const id = toTeam('docs');
    const asksFirst: Runner = async (job) => {
      if (job.agent.id !== 'docs-agent') return doesItsStage(job);
      return withTools(job, async (call) => {
        const work = JSON.parse((await call('get_work')).text) as { your_subtasks: unknown[] };
        if (work.your_subtasks.length > 0) return doesItsStage(job);
        const subtask = { team: 'product', title: 'Name the plans', outcome: 'A list of plans.' };
        // An agent cannot give a subtask to its own team. That would hide work in its own queue.
        expect((await call('subtask', { ...subtask, team: 'docs' })).bad).toBe(true);
        expect((await call('subtask', subtask)).bad).toBe(false);
        // The session ended with the subtask.
        expect((await call('hand_off', note)).bad).toBe(true);
        return 'asked';
      });
    };
    const dispatchers = all(asksFirst);
    await untilQuiet(dispatchers);
    expect(stepAt(id, 'sub-1')).toMatchObject({ status: 'done' });
    const did = store
      .log(id)
      .filter((entry) => entry.stage === 'sub-1' && entry.kind === 'claimed');
    expect(did.map((entry) => entry.actor.id)).toEqual(['product-agent']);
    expect(stepAt(id).status).toBe('done');
    expect(kinds(id)).toContain('subtask_ended');
    expect(store.differences()).toEqual([]);
  });

  test('all agents together start no more sessions than the limit', async () => {
    const second = toTeam('docs', 'Two');
    toTeam('product', 'One');
    let running = 0;
    let most = 0;
    const counts: Runner = async (job) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 50));
      running--;
      return doesItsStage(job);
    };
    const dispatchers = all(counts, new Slots(1));
    const moved = await Promise.all(dispatchers.map((one) => one.once()));
    expect(moved.filter(Boolean)).toHaveLength(1);
    await untilQuiet(dispatchers);
    expect(most).toBe(1);
    expect(stepAt(second).status).toBe('done');
  });
});

test('the real Agent SDK does a step with the tools of Relay and refuses all others', async () => {
  const id = toDocs();
  const model = new ScriptModel([
    ['mcp__relay__get_work', {}],
    ['Bash', { command: `touch ${folder}/escaped` }],
    ['mcp__relay__save_result', { name: 'doc-page', text: '# Export' }],
    ['mcp__relay__hand_off', note],
  ]);
  const home = mkdtempSync(join(tmpdir(), 'relay-home-'));
  // The test must not use the account or the settings of the person who runs it.
  for (const name of Object.keys(process.env)) {
    if (/^(CLAUDE|ANTHROPIC)/.test(name)) vi.stubEnv(name, undefined);
  }
  vi.stubEnv('CLAUDE_CONFIG_DIR', home);
  vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-key');
  vi.stubEnv('ANTHROPIC_BASE_URL', await model.start());
  vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1');
  try {
    const said: string[] = [];
    await new Dispatcher(new Api(url, newKey), agent, runClaude, (text) => said.push(text)).once();
    expect(stepAt(id).status, said.join('\n')).toBe('done');
    expect(store.result(id, 'doc-page', 1)).toBe('# Export');
    expect(existsSync(join(folder, 'escaped'))).toBe(false);
    const offered = model.requests.flatMap((one) => one.tools?.map((tool) => tool.name) ?? []);
    expect([...new Set(offered)].sort()).toEqual([...ALLOWED].sort());
  } finally {
    vi.unstubAllEnvs();
    model.stop();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
