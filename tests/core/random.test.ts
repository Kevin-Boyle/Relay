import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import { applyAll, emptyWorld } from '../../src/core/apply.ts';
import { checkPasses, isApproved, sweep } from '../../src/core/decide.ts';
import {
  ended,
  isOpen,
  isOver,
  isStopped,
  nextFor,
  type Place,
  placesOf,
  queueOf,
  seatsOf,
} from '../../src/core/queue.ts';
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
const move: fc.Arbitrary<Move> = fc.record({ kind: fc.nat(22), item: pick, a: pick, b: pick });

const at = <T>(list: readonly T[], index: number): T => list[index % list.length]!;

const allPlaces = (b: Bench): Place[] =>
  [...b.world.items.values()].filter((item) => !ended(item)).flatMap(placesOf);

/** A command with a good chance to be permitted, and at times the wrong actor or an old claim. */
function commandOf(b: Bench, m: Move): [Command, Actor] {
  const items = [...b.world.items.values()];
  const places = allPlaces(b);
  // Most commands are for a step in one state. A random step would nearly always be in another one.
  const wanted = [4, 5, 6, 7, 8, 9, 11, 13, 14, 15, 16].includes(m.kind)
    ? 'in_work'
    : [10, 12].includes(m.kind)
      ? 'waiting'
      : null;
  const fitting = places.filter((one) => one.step.status === wanted);
  const ready = items.filter((one) => one.status === 'ready');
  const place: Place | undefined = at(fitting.length > 0 ? fitting : places, m.item);
  const item = [19, 20].includes(m.kind) && ready.length > 0 ? at(ready, m.item) : place?.item;
  if (!item || !place) return [{ do: 'start', team: null }, person('priya')];
  const id = item.id;
  const { stage, step } = place.item === item ? place : placesOf(item)[0]!;
  const holder = step.holder ?? worker[stage.team]!;
  const claim = m.b % 9 === 0 ? step.claim - 1 : step.claim;
  const someone = m.a % 7 === 0 ? docsAgent : at(Object.values(worker), m.a);
  const owner = person(m.b % 9 === 0 ? 'jo' : item.owner);
  const lead = person(leadOf(stage.team));
  const waiting = step.waiting;
  const team = at(teams, m.a);
  const first = nextFor(b.world, tight, team);
  switch (m.kind) {
    case 0:
    case 1:
    case 2:
    case 3: {
      const target = 'place' in first ? first.place : place;
      const agent = target.stage.team === 'docs' && m.b % 2 === 0;
      const by = agent ? docsAgent : worker[target.stage.team]!;
      // At times the command names no stage, as a person does who has one step of the item.
      const named = m.b % 3 === 0 ? {} : { stage: target.stage.id };
      return [{ do: 'claim', item: target.item.id, ...named }, by];
    }
    case 4:
    case 5: {
      const name = stage.makes.length > 0 ? at(stage.makes, m.a) : 'none';
      return [{ do: 'add_result', item: id, claim, name, hash: 'h' }, holder];
    }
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
          result: waiting?.on === 'approval' ? waiting.result : undefined,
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
      return [
        { do: 'subtask', item: id, claim, team, title: 't', outcome: 'o', wait: m.b % 2 === 0 },
        holder,
      ];
    case 15:
      return [{ do: 'release', item: id, claim, reason: 'r' }, holder];
    case 16:
      return [{ do: 'take_back', item: id, stage: stage.id, reason: 'r' }, lead];
    case 17: {
      const queue = [...new Set(queueOf(b.world, team).map((one) => one.item.id))];
      return [{ do: 'reorder', team, items: queue.reverse() }, person(leadOf(team))];
    }
    case 18:
      return [{ do: 'expedite', item: id, stage: stage.id, on: m.b % 2 === 0 }, lead];
    case 19:
      return m.b % 4 === 0
        ? [{ do: 'cancel', item: id, reason: 'r' }, owner]
        : [{ do: 'accept', item: id, confirmed: ['plan'] }, person(item.accepter)];
    case 20:
      return [
        { do: 'return_result', item: id, stage: at(item.stages, m.a).id, reason: 'r' },
        person(item.accepter),
      ];
    case 21: {
      const subtasks = places.filter((one) => one.stage.parent !== undefined && isOpen(one.step));
      const one = subtasks.length > 0 ? at(subtasks, m.a) : place;
      const by = m.b % 5 === 0 ? someone : person(one.item.owner);
      return [{ do: 'drop_subtask', item: one.item.id, stage: one.stage.id, reason: 'r' }, by];
    }
    default:
      return m.b % 5 === 0
        ? [{ do: 'stop', team: m.a % 2 ? team : null, reason: 'r' }, person('priya')]
        : [{ do: 'start', team: m.a % 2 ? team : null }, person('priya')];
  }
}

const leadOf = (team: string) => tight.company.teams.find((one) => one.id === team)!.lead;

function checkAll(b: Bench): void {
  const places = allPlaces(b);
  for (const team of tight.company.teams) {
    expect(seatsOf(b.world, team.id).inWork).toBeLessThanOrEqual(team.inWork);
    const expedite = places.filter(
      (place) => place.step.expedite && isOpen(place.step) && place.stage.team === team.id,
    );
    expect(new Set(expedite.map((place) => place.item.id)).size).toBeLessThanOrEqual(1);
  }
  for (const item of b.world.items.values()) {
    expect(item.steps.map((step) => step.stage)).toEqual(item.stages.map((stage) => stage.id));
    const claims = item.steps.map((step) => step.claim).filter((claim) => claim > 0);
    expect(new Set(claims).size).toBe(claims.length);
    const status = (id: string) => item.steps.find((step) => step.stage === id)?.status;
    for (const { step, stage } of placesOf(item)) {
      expect(step.holder !== null).toBe(step.status === 'in_work');
      expect(step.waiting !== null).toBe(step.status === 'waiting');
      // No step starts before the stages that it waits for are done.
      if (step.status !== 'not_started' && step.status !== 'dropped') {
        expect((stage.after ?? []).every((before) => status(before) === 'done')).toBe(true);
      }
      if (step.status === 'done') {
        const open = placesOf(item).filter(
          (one) => one.stage.parent === stage.id && isOpen(one.step),
        );
        expect(open).toEqual([]);
        if (stage.gate) expect(isApproved(item, stage.gate.result)).toBe(true);
      }
      if (step.waiting?.on === 'subtask')
        expect(status(step.waiting.stage)).toMatch(/queued|in_work|waiting/);
      // A subtask is there only as long as the stage that asked for it has started.
      if (stage.parent !== undefined && isOpen(step))
        expect(status(stage.parent)).toMatch(/queued|in_work|waiting/);
    }
    if (!ended(item)) {
      expect(item.status === 'ready').toBe(item.steps.every(isOver));
    } else {
      expect(item.steps.every(isOver)).toBe(true);
    }
    if (item.status === 'accepted') {
      expect(item.doneChecks.every((check) => checkPasses(item, check, ['plan']))).toBe(true);
    }
  }
}

/** People do the usual thing each time. Nobody cancels. All items must come to an end. */
function finish(b: Bench): void {
  for (const scope of [...b.world.stopped]) {
    b.do({ do: 'start', team: scope === '*' ? null : scope }, person('priya'));
  }
  const open = () => [...b.world.items.values()].filter((item) => !ended(item));
  for (let round = 0; round < 5000 && open().length > 0; round++) {
    const done = open().some((item) => help(b, item)) || teams.some((team) => start(b, team));
    if (!done) {
      const stuck = allPlaces(b)
        .filter((place) => isOpen(place.step))
        .map(({ item, stage, step }) => `${item.id} ${stage.id} ${step.status}`);
      throw new Error(`No step can move: ${stuck.join(', ')}`);
    }
  }
  expect(open()).toEqual([]);
}

function start(b: Bench, team: string): boolean {
  const next = nextFor(b.world, tight, team);
  if (!('place' in next)) return false;
  b.claim(next.place.item.id, undefined, next.place.stage.id);
  return true;
}

function help(b: Bench, item: Item): boolean {
  const id = item.id;
  if (item.status === 'ready') {
    b.do({ do: 'accept', item: id, confirmed: ['plan'] }, person(item.accepter));
    return true;
  }
  for (const { step, stage } of placesOf(item)) {
    if (step.waiting?.on === 'question') {
      const { question } = step.waiting;
      const choice = question.options[0]!.id;
      const to = person(question.to[0]!);
      b.do({ do: 'answer', item: id, question: question.id, choice, text: '' }, to);
      return true;
    }
    if (step.waiting?.on === 'approval') {
      const { version, approver, result } = step.waiting;
      const yes = { do: 'decide', item: id, result, version, approve: true, reason: '' } as const;
      b.do(yes, person(approver));
      return true;
    }
    if (step.status !== 'in_work') continue;
    const { claim } = step;
    const holder = step.holder!;
    const missing = stage.makes.find((name) => !item.results.some((one) => one.name === name));
    if (missing) {
      b.do({ do: 'add_result', item: id, claim, name: missing, hash: 'h' }, holder);
      return true;
    }
    if (b.try({ do: 'hand_off', item: id, claim, note }, holder).ok) return true;
    if (stage.gate && !isApproved(item, stage.gate.result)) {
      b.do({ do: 'request_approval', item: id, claim }, holder);
      return true;
    }
    // The handoff waits for a subtask. Another step moves first.
  }
  return false;
}

// Items begin at different stages. From the first stage, random moves seldom reach a gate.
// Some items begin with all stages done, so that the accepter has work too.
const starts = fc.array(fc.nat(6), { minLength: 1, maxLength: 6 });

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
          // A long next queue or a full team can hold the item before it is there.
          for (let n = 0; n < stage; n++) {
            const next = placesOf(b.item(id)).find((place) => {
              const first = nextFor(b.world, tight, place.stage.team);
              return (
                'place' in first && first.place.item.id === id && first.place.step === place.step
              );
            });
            if (next) {
              b.step(id, next.stage.id);
              continue;
            }
            // The owner gets a question when an item has taken many steps. The owner says yes.
            const asked = b.item(id).steps.some((step) => step.waiting?.on === 'question');
            if (!asked || !help(b, b.item(id))) break;
            n--;
          }
        }
        for (const m of moves) {
          if (m.b % 40 === 0) {
            b.now += 11 * 60_000;
            b.add(sweep(b.world, { settings: tight, now: b.now, newId: '' }, () => null));
          }
          const [command, actor] = commandOf(b, m);
          const team =
            command.do === 'claim' && actor.kind === 'person'
              ? tight.company.people.find((one) => one.id === actor.id)?.team
              : undefined;
          const stopped = team !== undefined && isStopped(b.world, team);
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
    'subtask',
    'drop_subtask',
    'send_back',
    'decide',
    'answer',
    'reorder',
    'expedite',
    'accept',
    'return_result',
    'hand_off',
  ]) {
    expect(seen.get(command) ?? 0, command).toBeGreaterThan(50);
  }
}, 60_000);
