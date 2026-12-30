import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import { applyAll, emptyWorld } from '../../src/core/apply.ts';
import { checkPasses, sweep } from '../../src/core/decide.ts';
import { ended, isStopped, nextFor, queueOf, seatsOf, stageOf } from '../../src/core/queue.ts';
import type { Actor, Command, Item, Settings } from '../../src/core/types.ts';
import { Bench, docsAgent, note, person, settings, worker } from '../helpers.ts';

// Small limits, so that short sequences reach them.
const tight: Settings = {
  ...settings,
  company: {
    ...settings.company,
    teams: settings.company.teams.map((team) => ({ ...team, inWork: 1, open: 2 })),
    limits: {
      ...settings.company.limits,
      holdWhenNextQueueHas: 2,
      stepsToOwner: 6,
      sendBacksToOwner: 2,
    },
  },
};

const teams = tight.company.teams.map((team) => team.id);
const pick = fc.nat({ max: 1_000_000 });
const options = [
  { id: 'a', label: 'A', effect: 'a' },
  { id: 'b', label: 'B', effect: 'b' },
];

type Move = { kind: number; item: number; a: number; b: number };
const move: fc.Arbitrary<Move> = fc.record({ kind: fc.nat(21), item: pick, a: pick, b: pick });

const at = <T>(list: readonly T[], index: number): T => list[index % list.length]!;

/** A command with a good chance to be permitted, and at times the wrong actor or an old claim. */
function commandOf(b: Bench, m: Move): [Command, Actor] {
  const items = [...b.world.items.values()];
  const open = items.filter((item) => !ended(item));
  // Most commands are for an item in one state. A random item would nearly always be in another one.
  const wanted = [4, 5, 6, 7, 8, 9, 11, 13, 14, 15, 16].includes(m.kind)
    ? 'in_work'
    : [10, 12].includes(m.kind)
      ? 'waiting'
      : [19, 20].includes(m.kind)
        ? 'ready'
        : null;
  const fitting = open.filter((one) => one.status === wanted);
  const item = at(fitting.length > 0 ? fitting : open.length > 0 ? open : items, m.item);
  const id = item.id;
  const stage = stageOf(item);
  const holder = item.holder ?? worker[stage.team]!;
  const claim = m.b % 9 === 0 ? item.claim - 1 : item.claim;
  const someone = m.a % 7 === 0 ? docsAgent : at(Object.values(worker), m.a);
  const owner = person(m.b % 9 === 0 ? 'jo' : item.owner);
  const lead = person(tight.company.teams.find((team) => team.id === stage.team)!.lead);
  const waiting = item.waiting;
  const team = at(teams, m.a);
  const first = nextFor(b.world, tight, team);
  switch (m.kind) {
    case 0:
    case 1:
    case 2:
    case 3: {
      const target = 'item' in first ? first.item : item;
      const agent = stageOf(target).team === 'docs' && m.b % 2 === 0;
      return [{ do: 'claim', item: target.id }, agent ? docsAgent : worker[stageOf(target).team]!];
    }
    case 4:
    case 5:
      return [{ do: 'add_result', item: id, claim, name: at(stage.makes, m.a), hash: 'h' }, holder];
    case 6:
    case 7:
    case 8:
      return [{ do: 'hand_off', item: id, claim, note }, holder];
    case 9:
      return [{ do: 'request_approval', item: id, claim }, holder];
    case 10:
      return [
        {
          do: 'decide',
          item: id,
          version: waiting?.on === 'approval' ? waiting.version : 1,
          approve: m.b % 3 !== 0,
          reason: 'r',
        },
        waiting?.on === 'approval' ? person(waiting.approver) : someone,
      ];
    case 11:
      return [{ do: 'ask', item: id, claim, text: 'q', options, recommended: 'a' }, holder];
    case 12:
      return [
        {
          do: 'answer',
          item: id,
          question: waiting?.on === 'question' ? waiting.question.id : 'none',
          choice: waiting?.on === 'question' ? (waiting.question.options[0]?.id ?? null) : 'a',
          text: '',
        },
        waiting?.on === 'question' ? person(waiting.question.to[0]!) : someone,
      ];
    case 13:
      return [
        { do: 'send_back', item: id, claim, stage: at(item.stages, m.a).id, reason: 'r' },
        holder,
      ];
    case 14:
      return [{ do: 'side_request', item: id, claim, team, title: 't', outcome: 'o' }, holder];
    case 15:
      return [{ do: 'release', item: id, claim, reason: 'r' }, holder];
    case 16:
      return [{ do: 'take_back', item: id, reason: 'r' }, lead];
    case 17: {
      const items = queueOf(b.world, team).map((one) => one.id);
      return [{ do: 'reorder', team, items: items.reverse() }, person(leadOf(team))];
    }
    case 18:
      return [{ do: 'expedite', item: id, on: m.b % 2 === 0 }, lead];
    case 19:
      return m.b % 4 === 0
        ? [{ do: 'cancel', item: id, reason: 'r' }, owner]
        : [{ do: 'accept', item: id, confirmed: ['plan'] }, person(item.accepter)];
    case 20:
      return [
        { do: 'return_result', item: id, stage: at(item.stages, m.a).id, reason: 'r' },
        person(item.accepter),
      ];
    default:
      return m.b % 5 === 0
        ? [{ do: 'stop', team: m.a % 2 ? team : null, reason: 'r' }, person('priya')]
        : [{ do: 'start', team: m.a % 2 ? team : null }, person('priya')];
  }
}

const leadOf = (team: string) => tight.company.teams.find((one) => one.id === team)!.lead;

function checkAll(b: Bench): void {
  for (const team of tight.company.teams) {
    expect(seatsOf(b.world, team.id).inWork).toBeLessThanOrEqual(team.inWork);
    const expedite = [...b.world.items.values()].filter(
      (item) => item.expedite && !ended(item) && stageOf(item).team === team.id,
    );
    expect(expedite.length).toBeLessThanOrEqual(1);
  }
  for (const item of b.world.items.values()) {
    expect(item.holder !== null).toBe(item.status === 'in_work');
    expect(item.waiting !== null).toBe(item.status === 'waiting');
    if (item.status === 'accepted') {
      expect(item.doneChecks.every((check) => checkPasses(item, check, ['plan']))).toBe(true);
    }
    if (item.waiting?.on === 'side_request') {
      expect(ended(b.item(item.waiting.child))).toBe(false);
    }
  }
}

/** People do the usual thing each time. Nobody cancels. All items must come to an end. */
function finish(b: Bench): void {
  for (const scope of [...b.world.stopped]) {
    b.do({ do: 'start', team: scope === '*' ? null : scope }, person('priya'));
  }
  const open = () => [...b.world.items.values()].filter((item) => !ended(item));
  for (let round = 0; round < 3000 && open().length > 0; round++) {
    const done = open().some((item) => help(b, item)) || teams.some((team) => start(b, team));
    if (!done) {
      const stuck = open().map((item) => `${item.id} ${item.status} ${stageOf(item).id}`);
      throw new Error(`No item can move: ${stuck.join(', ')}`);
    }
  }
  expect(open()).toEqual([]);
}

function canStart(b: Bench, id: string): boolean {
  const next = nextFor(b.world, tight, stageOf(b.item(id)).team);
  return 'item' in next && next.item.id === id;
}

function start(b: Bench, team: string): boolean {
  const next = nextFor(b.world, tight, team);
  if (!('item' in next)) return false;
  b.claim(next.item.id);
  return true;
}

function help(b: Bench, item: Item): boolean {
  const id = item.id;
  if (item.status === 'ready') {
    b.do({ do: 'accept', item: id, confirmed: ['plan'] }, person(item.accepter));
    return true;
  }
  if (item.waiting?.on === 'question') {
    const { question } = item.waiting;
    const choice = question.options[0]!.id;
    const to = person(question.to[0]!);
    b.do({ do: 'answer', item: id, question: question.id, choice, text: '' }, to);
    return true;
  }
  if (item.waiting?.on === 'approval') {
    const { version, approver } = item.waiting;
    b.do({ do: 'decide', item: id, version, approve: true, reason: '' }, person(approver));
    return true;
  }
  if (item.status !== 'in_work') return false;
  const stage = stageOf(item);
  const { claim } = item;
  const holder = item.holder!;
  const missing = stage.makes.find((name) => !item.results.some((one) => one.name === name));
  if (missing) {
    b.do({ do: 'add_result', item: id, claim, name: missing, hash: 'h' }, holder);
    return true;
  }
  const outcome = b.try({ do: 'hand_off', item: id, claim, note }, holder);
  if (outcome.ok) return true;
  b.do({ do: 'request_approval', item: id, claim }, holder);
  return true;
}

// Items begin at different stages. From the first stage, random moves seldom reach a gate.
const starts = fc.array(fc.nat(5), { minLength: 1, maxLength: 6 });

test('random work breaks no rule, and each item can still come to its end', async () => {
  const seen = new Map<string, number>();
  await fc.assert(
    fc.property(
      starts,
      fc.array(move, { minLength: 20, maxLength: 200, size: 'max' }),
      (from, moves) => {
        const b = new Bench(tight);
        // The item that goes farthest comes first, so no item stands in the way of the next one.
        for (const stage of from.sort((a, b) => b - a)) {
          const id = b.create();
          // A long next queue can hold the item before it is there.
          for (let n = 0; n < stage && canStart(b, id); n++) b.step(id);
        }
        for (const m of moves) {
          if (m.b % 40 === 0) {
            b.now += 11 * 60_000;
            b.add(sweep(b.world, { settings: tight, now: b.now, newId: '' }, () => null));
          }
          const [command, actor] = commandOf(b, m);
          const stopped =
            command.do === 'claim' && isStopped(b.world, stageOf(b.item(command.item)).team);
          const outcome = b.try(command, actor);
          if (stopped) expect(outcome.ok).toBe(false);
          if (outcome.ok) seen.set(command.do, (seen.get(command.do) ?? 0) + 1);
          checkAll(b);
        }
        finish(b);
        checkAll(b);
        expect(applyAll(emptyWorld(), b.log)).toEqual(b.world);
        // The log is JSON in the database, so the state must also come back from JSON.
        expect(applyAll(emptyWorld(), JSON.parse(JSON.stringify(b.log)))).toEqual(b.world);
      },
    ),
    { numRuns: 1000 },
  );
  if (process.env.SHOW) console.log(seen);
  // A test that never reaches a rule says nothing about it.
  for (const command of [
    'side_request',
    'send_back',
    'decide',
    'answer',
    'reorder',
    'expedite',
    'accept',
  ]) {
    expect(seen.get(command) ?? 0, command).toBeGreaterThan(50);
  }
}, 60_000);
