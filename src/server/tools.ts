import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { isApproved, latest } from '../core/decide.ts';
import { ended, stageOf, teamOf } from '../core/queue.ts';
import type { Actor, Item } from '../core/types.ts';
import type { Key, Order, Store } from '../store/store.ts';
import { noteShape, optionShape } from './orders.ts';
import { TOOLS, type ToolName } from './tool-names.ts';

type Session = Extract<Key, { kind: 'session' }>;

const answer = (text: string, isError = false) => ({
  content: [{ type: 'text' as const, text }],
  isError,
});

/**
 * The tools of one session. The item, the claim and the agent come from the key and never from the agent.
 * A session thus cannot name another item. The rules in src/core decide if each action is permitted.
 */
export function makeTools(store: Store, key: Session): McpServer {
  const server = new McpServer({ name: 'relay', version: '1.0.0' });
  const actor: Actor = { kind: 'agent', id: key.agent };
  const base = { item: key.item, claim: key.claim };

  /** The item, or nothing when this session does not hold it any more. */
  const mine = (): Item | undefined => {
    const item = store.item(key.item);
    const holds = item?.claim === key.claim && item.holder?.id === key.agent;
    return holds ? item : undefined;
  };

  function tool<Shape extends z.ZodObject>(
    name: ToolName,
    inputSchema: Shape,
    work: (item: Item, input: z.output<Shape>) => string | Order,
    done = 'Done.',
  ) {
    const { description, reads } = TOOLS[name];
    const run = (input: unknown) => {
      const item = mine();
      if (!item) return answer('This claim has ended. Stop now. Do not try again.', true);
      const result = work(item, input as z.output<Shape>);
      if (typeof result === 'string') return answer(result);
      const outcome = store.run(result, actor, randomUUID());
      return outcome.ok ? answer(done) : answer(outcome.text, true);
    };
    const schema: z.ZodObject = inputSchema;
    server.registerTool(
      name,
      { description, inputSchema: schema, annotations: { readOnlyHint: reads } },
      (input: unknown) => run(input),
    );
  }

  const END = 'Done. The item left your hands, so your work is complete. Stop now.';
  const line = z.string().max(300);
  const text = z.string().max(2000);

  tool('get_work', z.object({}), (item) => describe(store, item));
  tool(
    'read_result',
    z.object({
      name: z.string(),
      version: z.number().int().optional().describe('The newest version if you leave it out'),
      item: z.string().optional().describe('A related item. This item if you leave it out'),
    }),
    (item, input) => {
      const id = input.item ?? item.id;
      const related = id === item.id || id === item.parent || item.sideRequests.includes(id);
      const from = related ? store.item(id) : undefined;
      const version = input.version ?? (from && latest(from, input.name)?.version);
      const found = version === undefined ? undefined : store.result(id, input.name, version);
      return found ?? 'There is no such result.';
    },
  );
  tool('write_note', z.object({ text }), (_, input) => ({ do: 'note', ...base, ...input }));
  tool(
    'save_result',
    z.object({ name: z.string(), text: z.string().max(200_000) }),
    (_, input) => ({
      do: 'add_result',
      ...base,
      ...input,
    }),
  );
  tool(
    'ask_person',
    z.object({
      question: text,
      options: z.array(optionShape).min(2).max(4),
      recommended: z.string().describe('The id of the option that you recommend'),
    }),
    (_, { question, ...input }) => ({ do: 'ask', ...base, ...input, text: question }),
    END,
  );
  tool('request_approval', z.object({}), () => ({ do: 'request_approval', ...base }), END);
  tool('hand_off', noteShape, (_, note) => ({ do: 'hand_off', ...base, note }), END);
  tool(
    'send_back',
    z.object({ stage: z.string().describe('The id of an earlier stage'), reason: text }),
    (_, input) => ({ do: 'send_back', ...base, ...input }),
    END,
  );
  tool(
    'side_request',
    z.object({ team: z.string().describe('The id of the team'), title: line, outcome: text }),
    (_, input) => ({ do: 'side_request', ...base, ...input }),
    END,
  );
  tool(
    'give_back',
    z.object({ reason: text }),
    (_, input) => ({ do: 'release', ...base, ...input }),
    END,
  );
  return server;
}

/** The state of the gate of this stage, so that the agent does not have to work it out from the log. */
function approvalOf(store: Store, item: Item) {
  const { gate } = stageOf(item);
  if (!gate) return null;
  const newest = latest(item, gate.result);
  if (!newest) return { state: 'nothing saved yet' };
  if (isApproved(item, gate.result)) {
    return { state: 'approved', version: newest.version, do: 'Hand off. Do not change the text.' };
  }
  const last = store
    .log(item.id)
    .findLast((entry) => entry.kind === 'refused' || entry.kind === 'approval_asked');
  const refused =
    last?.kind === 'refused' && last.text.startsWith(`${gate.result}, version ${newest.version}.`);
  if (refused) return { state: 'refused', version: newest.version, reason: last.data.reason };
  return { state: 'not asked yet', version: newest.version };
}

/** All that the agent needs to start. It is JSON, so the words of people are clearly data. */
function describe(store: Store, item: Item): string {
  const stage = stageOf(item);
  const { settings } = store;
  const names = [...new Set(item.results.map((one) => one.name))];
  const related = [item.parent, ...item.sideRequests].flatMap((id) => {
    const one = id === null ? undefined : store.item(id);
    if (!one) return [];
    return {
      item: one.id,
      relation:
        one.id === item.parent ? 'asked for this side request' : 'side request of this item',
      title: one.title,
      outcome: one.outcome,
      status: one.status,
      ended: ended(one),
      results: [...new Set(one.results.map((result) => result.name))],
    };
  });
  const log = store
    .log(item.id)
    .filter((entry) => entry.kind !== 'queued' && entry.kind !== 'claimed')
    .slice(-40)
    .map((entry) => ({
      kind: entry.kind,
      by: entry.actor.kind === 'rule' ? 'rule' : `${entry.actor.kind} ${entry.actor.id}`,
      stage: entry.stage,
      text: entry.text.slice(0, 4000),
    }));
  return JSON.stringify(
    {
      item: item.id,
      title: item.title,
      outcome: item.outcome,
      due: item.due,
      stage: { id: stage.id, name: stage.name, team: teamOf(settings, stage.team)?.name },
      you_make: stage.makes,
      you_need: stage.needs,
      needs_approval: stage.gate?.result ?? null,
      approval: approvalOf(store, item),
      next_stage: item.stages[item.stage + 1]?.name ?? null,
      earlier_stages: item.stages.slice(0, item.stage).map(({ id, name }) => ({ id, name })),
      handoff_note: item.note,
      results: names.map((name) => ({ name, newest_version: latest(item, name)!.version })),
      related,
      teams: settings.company.teams.map(({ id, name }) => ({ id, name })),
      log,
    },
    null,
    2,
  );
}
