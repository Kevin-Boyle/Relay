import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { isApproved, latest } from '../core/decide.ts';
import {
  followers,
  heldPlace,
  isOpen,
  type Place,
  placesOf,
  teamOf,
  upstream,
} from '../core/queue.ts';
import type { Actor } from '../core/types.ts';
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

  /** The step, or nothing when this session does not hold it any more. */
  const mine = (): Place | undefined => {
    const item = store.item(key.item);
    return item && heldPlace(item, key.claim, actor);
  };

  function tool<Shape extends z.ZodObject>(
    name: ToolName,
    inputSchema: Shape,
    work: (place: Place, input: z.output<Shape>) => string | Order,
    done = 'Done.',
  ) {
    const { description, reads } = TOOLS[name];
    const run = (input: unknown) => {
      const place = mine();
      if (!place) return answer('This claim has ended. Stop now. Do not try again.', true);
      const result = work(place, input as z.output<Shape>);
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

  tool('get_work', z.object({}), (place) => describe(store, place));
  tool(
    'read_result',
    // A session reads the results of its own item only. So the input cannot name an item.
    z.strictObject({
      name: z.string(),
      version: z.number().int().optional().describe('The newest version if you leave it out'),
    }),
    ({ item }, input) => {
      const version = input.version ?? latest(item, input.name)?.version;
      const found = version === undefined ? undefined : store.result(item.id, input.name, version);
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
    'subtask',
    z.object({ team: z.string().describe('The id of another team'), title: line, outcome: text }),
    // An agent cannot continue beside a subtask, because its session ends with this call.
    (_, input) => ({ do: 'subtask', ...base, ...input, wait: true }),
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
function approvalOf(store: Store, { item, stage }: Place) {
  const { gate } = stage;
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
function describe(store: Store, place: Place): string {
  const { item, stage } = place;
  const { settings } = store;
  const names = [...new Set(item.results.map((one) => one.name))];
  const team = (id: string) => teamOf(settings, id)?.name;
  const short = (one: Place) => ({
    id: one.stage.id,
    name: one.stage.name,
    team: team(one.stage.team),
    status: one.step.status,
  });
  const places = placesOf(item);
  const before = upstream(item.stages, stage.id);
  const asker = places.find((one) => one.stage.id === stage.parent);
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
      stage: { id: stage.id, name: stage.name, team: team(stage.team) },
      // A subtask has its own outcome. The outcome of the item is the larger aim.
      subtask_for: asker ? { ...short(asker), outcome_of_this_subtask: stage.outcome } : null,
      you_make: stage.makes,
      you_need: stage.needs,
      needs_approval: stage.gate?.result ?? null,
      approval: approvalOf(store, place),
      next_stages: followers(item, stage.id).map(({ name }) => name),
      earlier_stages: places.filter((one) => before.has(one.stage.id)).map(short),
      // Other teams can work on the same item at the same time. Their results can be missing still.
      stages_at_the_same_time: places
        .filter((one) => one !== place && isOpen(one.step) && one.stage.parent === undefined)
        .map(short),
      your_subtasks: places
        .filter((one) => one.stage.parent === stage.id)
        .map((one) => ({ ...short(one), outcome: one.stage.outcome, note: one.step.note })),
      handoff_notes: places
        .filter((one) => (stage.after ?? []).includes(one.stage.id) && one.step.note)
        .map((one) => ({ from: one.stage.name, note: one.step.note })),
      results: names.map((name) => ({ name, newest_version: latest(item, name)!.version })),
      teams: settings.company.teams.map(({ id, name }) => ({ id, name })),
      log,
    },
    null,
    2,
  );
}
