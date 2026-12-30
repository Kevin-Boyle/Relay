import { describe, expect, test } from 'vitest';
import { applyAll, emptyWorld } from '../../src/core/apply.ts';
import { sweep } from '../../src/core/decide.ts';
import { placesOf, queueOf } from '../../src/core/queue.ts';
import { problemsOf } from '../../src/core/settings.ts';
import type { Command, Settings } from '../../src/core/types.ts';
import { Bench, docsAgent, line, note, person, settings, worker } from '../helpers.ts';

const refusal = (b: Bench, command: Command, actor = person('priya')) => {
  const outcome = b.try(command, actor);
  return outcome.ok ? 'permitted' : outcome.code;
};
const sam = worker.architecture!;
const ravi = worker.marketing!;
const options = [
  { id: 'a', label: 'Leave them out', effect: 'Ten go.' },
  { id: 'b', label: 'Wait', effect: 'All go.' },
];
const minutes = (count: number) => count * 60_000;

test('the settings have no problems', () => {
  expect(problemsOf(settings)).toEqual([]);
  expect(problemsOf(line)).toEqual([]);
});

test('the settings check finds a gate that nobody can pass', () => {
  // Without Ravi and the agent of the team, only the approver is left to write the launch note.
  const people = settings.company.people.filter((one) => one.id !== 'ravi');
  const agents = settings.company.agents.filter((one) => one.team !== 'marketing');
  const wrong: Settings = { ...settings, company: { ...settings.company, people, agents } };
  expect(problemsOf(wrong)).toHaveLength(1);
  // An agent can do the work of the stage, because a person still approves it.
  expect(problemsOf({ ...settings, company: { ...settings.company, people } })).toEqual([]);
});

test('an item goes through six teams and ends when the accepter confirms the checks', () => {
  const b = new Bench();
  const id = b.create();
  for (let i = 0; i < 6; i++) b.step(id);
  expect(b.item(id).status).toBe('ready');
  expect(refusal(b, { do: 'accept', item: id, confirmed: [] })).toBe('check_failed');
  expect(refusal(b, { do: 'accept', item: id, confirmed: ['plan'] }, sam)).toBe('not_permitted');
  b.do({ do: 'accept', item: id, confirmed: ['plan'] }, person('priya'));
  expect(b.item(id).status).toBe('accepted');
  expect(applyAll(emptyWorld(), b.log)).toEqual(b.world);
});

describe('claims', () => {
  test('one of two claims on the same item succeeds', () => {
    const b = new Bench();
    const id = b.create();
    b.claim(id);
    expect(refusal(b, { do: 'claim', item: id })).toBe('wrong_state');
  });

  test('only the team of the stage can claim, and only the first item', () => {
    const b = new Bench();
    const first = b.create('One');
    const second = b.create('Two');
    expect(refusal(b, { do: 'claim', item: first }, sam)).toBe('not_permitted');
    expect(refusal(b, { do: 'claim', item: second })).toBe('not_next');
  });

  test('a session that lost its claim cannot write, also when the same actor claims again', () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'documentation');
    const old = b.claim(id, docsAgent);
    b.now += minutes(11);
    b.add(sweep(b.world, { settings, now: b.now, newId: '' }, () => null));
    expect(b.at(id).step.status).toBe('queued');
    expect(refusal(b, { do: 'note', item: id, claim: old, text: 'late' }, docsAgent)).toBe(
      'old_claim',
    );
    const now = b.claim(id, docsAgent);
    expect(now).toBe(old + 1);
    expect(refusal(b, { do: 'hand_off', item: id, claim: old, note }, docsAgent)).toBe('old_claim');
  });

  test('a report keeps the claim of an agent, until the step takes too long', () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'documentation');
    b.claim(id, docsAgent);
    b.now += minutes(20);
    const ctx = () => ({ settings, now: b.now, newId: '' });
    expect(sweep(b.world, ctx(), () => b.now - 1000)).toEqual([]);
    b.now += minutes(11);
    expect(sweep(b.world, ctx(), () => b.now - 1000)[0]?.data.reason).toBe('too_slow');
  });

  test('the claim of a person does not expire, and the lead can take the item back', () => {
    const b = new Bench();
    const id = b.create();
    b.claim(id);
    b.now += minutes(60 * 24 * 3);
    expect(sweep(b.world, { settings, now: b.now, newId: '' }, () => null)).toEqual([]);
    expect(refusal(b, { do: 'take_back', item: id, reason: 'Away' }, sam)).toBe('not_permitted');
    b.do({ do: 'take_back', item: id, reason: 'Away' }, person('priya'));
    expect(b.at(id).step).toMatchObject({ status: 'queued', holder: null, front: true });
  });

  test('a team has a limit on work, and a second one on work and waiting together', () => {
    const b = new Bench();
    const ids = ['1', '2', '3', '4', '5', '6'].map((title) => b.create(title));
    b.claim(ids[0]!);
    b.claim(ids[1]!);
    expect(refusal(b, { do: 'claim', item: ids[2]! })).toBe('limit');
    for (const id of ids.slice(0, 5)) {
      if (b.at(id).step.status === 'queued') b.claim(id);
      const { claim } = b.at(id).step;
      b.do({ do: 'ask', item: id, claim, text: 'Go?', options, recommended: 'a' }, sam2(b, id));
    }
    expect(refusal(b, { do: 'claim', item: ids[5]! })).toBe('limit');
    // An answered item passes the second limit, because it is already open work of the team.
    b.do(
      { do: 'answer', item: ids[0]!, question: `${ids[0]}-q1`, choice: 'a', text: '' },
      person('priya'),
    );
    b.claim(ids[0]!);
  });
});

const sam2 = (b: Bench, id: string) => b.at(id).step.holder!;

describe('questions', () => {
  test('an answered item goes to the front of the queue of the same team', () => {
    const b = new Bench();
    const id = b.create('Old');
    const claim = b.claim(id);
    const other = b.create('New');
    b.do(
      { do: 'ask', item: id, claim, text: 'Go?', options, recommended: 'a', to: 'sam' },
      person('priya'),
    );
    const answer: Command = { do: 'answer', item: id, question: `${id}-q1`, choice: 'a', text: '' };
    expect(refusal(b, answer, person('jo'))).toBe('not_permitted');
    b.do(answer, sam);
    expect(queueOf(b.world, 'product').map((place) => place.item.id)).toEqual([id, other]);
  });

  test('a question without an answer also goes to the owner', () => {
    const b = new Bench();
    const id = b.create();
    const claim = b.claim(id);
    b.do(
      { do: 'ask', item: id, claim, text: 'Go?', options, recommended: 'a', to: 'sam' },
      person('priya'),
    );
    b.now += minutes(481);
    b.add(sweep(b.world, { settings, now: b.now, newId: '' }, () => null));
    const { waiting } = b.at(id).step;
    expect(waiting?.on === 'question' && waiting.question.to).toEqual(['sam', 'priya']);
    expect(sweep(b.world, { settings, now: b.now, newId: '' }, () => null)).toEqual([]);
  });

  test('an agent recommends one of its options', () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'documentation');
    const claim = b.claim(id, docsAgent);
    const ask = { do: 'ask', item: id, claim, text: 'Go?' } as const;
    expect(refusal(b, { ...ask, options: [], recommended: null }, docsAgent)).toBe('invalid');
    expect(refusal(b, { ...ask, options, recommended: null }, docsAgent)).toBe('invalid');
  });
});

describe('gates', () => {
  const atGate = () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'launch');
    b.claim(id, ravi);
    const add = () =>
      b.do(
        { do: 'add_result', item: id, claim: b.at(id).step.claim, name: 'launch-note', hash: 'h' },
        ravi,
      );
    add();
    return { b, id, add };
  };

  test('a handoff needs the approval', () => {
    const { b, id } = atGate();
    const { claim } = b.at(id).step;
    expect(refusal(b, { do: 'hand_off', item: id, claim, note }, ravi)).toBe('check_failed');
  });

  test('a refused gate gives the item back to the team with the reason', () => {
    const { b, id } = atGate();
    b.do({ do: 'request_approval', item: id, claim: b.at(id).step.claim }, ravi);
    const no = { do: 'decide', item: id, version: 1, approve: false } as const;
    expect(refusal(b, { ...no, reason: ' ' }, person('mara'))).toBe('invalid');
    b.do({ ...no, reason: 'Too long' }, person('mara'));
    expect(b.at(id).step).toMatchObject({ status: 'queued', front: true });
    expect(b.item(id).approvals).toEqual([]);
  });

  test('a new version needs a new approval', () => {
    const { b, id, add } = atGate();
    b.do({ do: 'request_approval', item: id, claim: b.at(id).step.claim }, ravi);
    const yes: Command = { do: 'decide', item: id, version: 1, approve: true, reason: '' };
    b.do(yes, person('mara'));
    b.claim(id, ravi);
    add();
    const { claim } = b.at(id).step;
    expect(refusal(b, { do: 'hand_off', item: id, claim, note }, ravi)).toBe('check_failed');
    b.do({ do: 'request_approval', item: id, claim }, ravi);
    expect(refusal(b, yes, person('mara'))).toBe('invalid');
  });

  test('nobody approves their own work', () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'launch');
    const claim = b.claim(id, person('mara'));
    b.do({ do: 'add_result', item: id, claim, name: 'launch-note', hash: 'h' }, person('mara'));
    expect(refusal(b, { do: 'request_approval', item: id, claim }, person('mara'))).toBe(
      'not_permitted',
    );
  });

  test('a later team cannot change an approved text', () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'plan');
    const claim = b.claim(id);
    const change: Command = { do: 'add_result', item: id, claim, name: 'launch-note', hash: 'x' };
    expect(refusal(b, change, worker.success)).toBe('invalid');
  });

  test('the owner cannot take a gate off the route', () => {
    const b = new Bench();
    const id = b.create();
    const skip: Command = { do: 'reroute', item: id, stages: ['outreach'], reason: 'Fast' };
    expect(refusal(b, skip)).toBe('not_permitted');
  });
});

describe('returns', () => {
  test('a team names the earlier stage, and the approvals from there on end', () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'outreach');
    expect(b.item(id).approvals).toHaveLength(1);
    const claim = b.claim(id);
    b.do(
      { do: 'send_back', item: id, claim, stage: 'solution', reason: 'Wrong limits' },
      person('lena'),
    );
    expect(b.at(id)).toMatchObject({
      stage: { id: 'solution' },
      step: { status: 'queued', front: true },
    });
    expect(b.item(id).approvals).toEqual([]);
  });

  test('the third return asks the owner', () => {
    const b = new Bench();
    const id = b.create();
    for (let i = 0; i < 3; i++) {
      b.to(id, 'solution');
      const claim = b.claim(id);
      b.do({ do: 'send_back', item: id, claim, stage: 'intake', reason: 'No list' }, sam);
    }
    const { waiting } = b.at(id).step;
    expect(waiting?.on === 'question' && waiting.question.to).toEqual(['priya']);
  });

  test('the accepter can return a finished item', () => {
    const b = new Bench();
    const id = b.create();
    for (let i = 0; i < 6; i++) b.step(id);
    b.do({ do: 'return_result', item: id, stage: 'plan', reason: 'No dates' }, person('priya'));
    expect(b.item(id).status).toBe('open');
    expect(b.at(id)).toMatchObject({ stage: { id: 'plan' }, step: { status: 'queued' } });
    // The stage after it runs again too, with a new approval.
    expect(b.at(id, 'outreach').step.status).toBe('not_started');
    expect(b.item(id).approvals.map((one) => one.result)).toEqual(['launch-note']);
  });
});

describe('subtasks', () => {
  const ask = { do: 'subtask', team: 'docs', title: 'Formats?', outcome: 'A list' } as const;
  const withSubtask = (wait: boolean) => {
    const b = new Bench();
    const id = b.create();
    const claim = b.claim(id);
    b.do({ ...ask, item: id, claim, wait }, person('priya'));
    return { b, id, claim };
  };

  test('the work on the stage continues while a subtask is open, but the handoff waits', () => {
    const { b, id, claim } = withSubtask(false);
    expect(b.at(id, 'intake').step.status).toBe('in_work');
    expect(b.at(id, 'sub-1')).toMatchObject({
      stage: { team: 'docs' },
      step: { status: 'queued' },
    });
    b.do({ do: 'add_result', item: id, claim, name: 'scope', hash: 'h' }, person('priya'));
    expect(refusal(b, { do: 'hand_off', item: id, claim, note })).toBe('check_failed');
    b.step(id, 'sub-1');
    expect(b.log.findLast((event) => event.kind === 'subtask_ended')?.text).toContain('Done.');
    b.do({ do: 'hand_off', item: id, claim, note }, person('priya'));
    expect(b.at(id, 'solution').step.status).toBe('queued');
  });

  test('a stage that waits for its subtask continues when the subtask is done', () => {
    const { b, id, claim } = withSubtask(true);
    expect(b.at(id, 'intake').step).toMatchObject({ status: 'waiting', holder: null });
    expect(refusal(b, { do: 'note', item: id, claim, text: 'late' })).toBe('old_claim');
    b.step(id, 'sub-1');
    expect(b.at(id, 'intake').step).toMatchObject({ status: 'queued', front: true, waiting: null });
  });

  test('the stage also continues when the subtask is dropped', () => {
    const { b, id } = withSubtask(true);
    const drop: Command = { do: 'drop_subtask', item: id, stage: 'sub-1', reason: 'Not ours' };
    expect(refusal(b, drop, person('ines'))).toBe('not_permitted');
    b.do(drop, person('priya'));
    expect(b.at(id, 'intake').step.status).toBe('queued');
    expect(b.at(id, 'sub-1').step.status).toBe('dropped');
    expect(b.log.findLast((event) => event.kind === 'subtask_ended')?.text).toContain('Not ours');
    expect(refusal(b, drop)).toBe('wrong_state');
  });

  test('an agent always waits for its subtask, and asks another team', () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'documentation');
    const claim = b.claim(id, docsAgent);
    const more = { ...ask, item: id, claim, wait: false };
    expect(refusal(b, more, docsAgent)).toBe('invalid');
    b.do({ ...more, team: 'architecture' }, docsAgent);
    expect(b.at(id, 'documentation').step.status).toBe('waiting');
  });

  test('a cancelled item ends its subtasks', () => {
    const { b, id } = withSubtask(false);
    const claim = b.claim(id, undefined, 'sub-1');
    b.do({ do: 'cancel', item: id, reason: 'No need' }, person('priya'));
    expect(b.item(id).status).toBe('cancelled');
    expect(b.item(id).steps.every((step) => step.holder === null)).toBe(true);
    expect(refusal(b, { do: 'hand_off', item: id, claim, note }, person('ines'))).toBe(
      'wrong_state',
    );
  });

  test('a subtask has no subtask and sends nothing back', () => {
    const { b, id } = withSubtask(false);
    const claim = b.claim(id, undefined, 'sub-1');
    expect(refusal(b, { ...ask, item: id, claim, wait: false }, person('ines'))).toBe('limit');
    const back: Command = { do: 'send_back', item: id, claim, stage: 'intake', reason: 'x' };
    expect(refusal(b, back, person('ines'))).toBe('invalid');
  });

  test('an item has a limit of subtasks for its life', () => {
    const { b, id, claim } = withSubtask(false);
    const { subtasks } = line.company.limits;
    for (let i = 1; i < subtasks; i++)
      b.do({ ...ask, item: id, claim, wait: false }, person('priya'));
    expect(refusal(b, { ...ask, item: id, claim, wait: false })).toBe('limit');
  });

  test('when a stage starts again, the subtasks of it and of the stages after it go away', () => {
    const b = new Bench();
    const id = b.create();
    b.to(id, 'solution');
    const claim = b.claim(id);
    b.do({ ...ask, item: id, claim, wait: false }, sam);
    const inSubtask = b.claim(id, undefined, 'sub-1');
    b.do({ do: 'send_back', item: id, claim, stage: 'intake', reason: 'No list' }, sam);
    expect(placesOf(b.item(id)).map((place) => place.stage.id)).not.toContain('sub-1');
    expect(refusal(b, { do: 'hand_off', item: id, claim: inSubtask, note }, person('ines'))).toBe(
      'old_claim',
    );
    expect(applyAll(emptyWorld(), b.log)).toEqual(b.world);
  });
});

test('a subtask passes the second limit of the other team', () => {
  const teams = line.company.teams.map((team) => ({ ...team, inWork: 1, open: 1 }));
  const b = new Bench({ ...line, company: { ...line.company, teams } });
  const far = b.create('1');
  b.step(far);
  const near = b.create('2');
  const claim = b.claim(near);
  b.do({ do: 'ask', item: near, claim, text: 'Go?', options, recommended: 'a' }, person('priya'));
  // Product has one waiting step, so it takes no new work. A held subtask could wait for good.
  const other = b.create('3');
  const more = { do: 'subtask', team: 'product', title: 'x', outcome: 'y', wait: true } as const;
  b.do({ ...more, item: far, claim: b.claim(far) }, sam);
  expect(refusal(b, { do: 'claim', item: other })).toBe('not_next');
  b.claim(far, undefined, 'sub-1');
});

describe('work at the same time', () => {
  const split = () => {
    const b = new Bench(settings);
    const id = b.create();
    b.to(id, 'documentation');
    return { b, id };
  };
  const status = (b: Bench, id: string) =>
    Object.fromEntries(placesOf(b.item(id)).map(({ stage, step }) => [stage.id, step.status]));

  test('two teams work on one item after the stage that both wait for', () => {
    const { b, id } = split();
    expect(status(b, id)).toMatchObject({ documentation: 'queued', plan: 'queued' });
    const docs = b.claim(id, undefined, 'documentation');
    const plan = b.claim(id, undefined, 'plan');
    expect(docs).not.toBe(plan);
    expect(status(b, id)).toMatchObject({ documentation: 'in_work', plan: 'in_work' });
    // Each holder writes only the result of its own stage.
    const wrong: Command = { do: 'add_result', item: id, claim: plan, name: 'doc-page', hash: 'h' };
    expect(refusal(b, wrong, worker.success)).toBe('invalid');
    expect(refusal(b, { ...wrong, claim: docs }, worker.success)).toBe('not_permitted');
    b.do({ ...wrong, claim: docs }, worker.docs!);
  });

  test('a stage that waits for two stages starts after both are done', () => {
    const { b, id } = split();
    b.step(id, 'plan');
    b.step(id, 'documentation');
    expect(status(b, id)).toMatchObject({ launch: 'queued', outreach: 'not_started' });
    b.step(id, 'launch');
    expect(status(b, id).outreach).toBe('queued');
    b.step(id, 'outreach');
    expect(b.item(id).status).toBe('ready');
    expect(applyAll(emptyWorld(), b.log)).toEqual(b.world);
  });

  test('the item is not ready while one path is still open', () => {
    const { b, id } = split();
    b.step(id, 'documentation');
    b.step(id, 'launch');
    expect(status(b, id)).toMatchObject({
      launch: 'done',
      plan: 'queued',
      outreach: 'not_started',
    });
    expect(b.item(id).status).toBe('open');
  });

  test('a send-back starts again only what follows the named stage', () => {
    const { b, id } = split();
    const plan = b.claim(id, undefined, 'plan');
    b.step(id, 'documentation');
    const launch = b.claim(id, undefined, 'launch');
    const back = { do: 'send_back', item: id, claim: launch, reason: 'No limits' } as const;
    // The customer plan is on another path, so the launch team cannot send the item there.
    expect(refusal(b, { ...back, stage: 'plan' }, ravi)).toBe('invalid');
    b.do({ ...back, stage: 'documentation' }, ravi);
    expect(status(b, id)).toMatchObject({
      documentation: 'queued',
      launch: 'not_started',
      plan: 'in_work',
    });
    b.do({ do: 'note', item: id, claim: plan, text: 'Still at work' }, worker.success!);
  });

  test('a send-back to the stage before the split ends the claims on all paths', () => {
    const { b, id } = split();
    const plan = b.claim(id, undefined, 'plan');
    const docs = b.claim(id, undefined, 'documentation');
    const back = {
      do: 'send_back',
      item: id,
      claim: docs,
      stage: 'solution',
      reason: 'x',
    } as const;
    b.do(back, worker.docs!);
    expect(status(b, id)).toMatchObject({
      solution: 'queued',
      documentation: 'not_started',
      plan: 'not_started',
    });
    expect(refusal(b, { do: 'hand_off', item: id, claim: plan, note }, worker.success)).toBe(
      'old_claim',
    );
    b.finish(id);
    expect(b.item(id).status).toBe('ready');
  });

  test('a path can end without a stage that waits for it', () => {
    const [route] = settings.routes;
    const survey = { id: 'survey', name: 'Survey', team: 'product', after: ['intake'] };
    const stages = [...route!.stages, { ...survey, needs: ['scope'], makes: ['survey'] }];
    const b = new Bench({ ...settings, routes: [{ ...route!, stages }] });
    expect(problemsOf(b.settings)).toEqual([]);
    const id = b.create();
    b.step(id, 'intake');
    expect(status(b, id)).toMatchObject({ solution: 'queued', survey: 'queued' });
    for (const stage of ['solution', 'documentation', 'plan', 'launch', 'outreach']) {
      b.step(id, stage);
    }
    expect(b.item(id).status).toBe('open');
    b.step(id, 'survey');
    expect(b.item(id).status).toBe('ready');
  });

  test('the settings check finds a stage that cannot start or that needs a result of another path', () => {
    const [route] = settings.routes;
    const change = (id: string, part: object) => ({
      ...settings,
      routes: [
        {
          ...route!,
          stages: route!.stages.map((stage) => (stage.id === id ? { ...stage, ...part } : stage)),
        },
      ],
    });
    expect(problemsOf(change('solution', { after: ['launch'] }))[0]).toContain(
      'not a stage before',
    );
    expect(problemsOf(change('plan', { needs: ['doc-page'] }))[0]).toContain('doc-page');
    expect(problemsOf(change('plan', { makes: ['doc-page'] })).join()).toContain('same result');
  });

  test('the owner takes a stage off the route, and the stages after it wait for the stages before it', () => {
    const [route] = settings.routes;
    const review = { id: 'review', name: 'Review', team: 'product', after: ['documentation'] };
    const stages = route!.stages.flatMap((stage) =>
      stage.id === 'launch'
        ? [
            { ...review, needs: ['doc-page'], makes: ['review'] },
            { ...stage, after: ['review'] },
          ]
        : [stage],
    );
    const b = new Bench({ ...settings, routes: [{ ...route!, stages }] });
    expect(problemsOf(b.settings)).toEqual([]);
    const id = b.create();
    b.step(id, 'intake');
    const rest = ['documentation', 'plan', 'launch', 'outreach'];
    b.do({ do: 'reroute', item: id, stages: rest, reason: 'No review' }, person('priya'));
    expect(b.at(id, 'launch').stage.after).toEqual(['documentation']);
    // A later stage needs the result of the customer plan, so that stage stays.
    const noPlan = rest.filter((stage) => stage !== 'plan');
    expect(refusal(b, { do: 'reroute', item: id, stages: noPlan, reason: 'x' })).toBe('invalid');
    // The stage that is in its queue started, so it is not in the list.
    expect(
      refusal(b, { do: 'reroute', item: id, stages: ['solution', ...rest], reason: 'x' }),
    ).toBe('invalid');
    b.finish(id);
    expect(b.item(id).status).toBe('ready');
    expect(applyAll(emptyWorld(), b.log)).toEqual(b.world);
  });
});

describe('order and stop', () => {
  test('the lead sets the order and one expedite item', () => {
    const b = new Bench();
    const [one, two, three] = ['1', '2', '3'].map((title) => b.create(title));
    b.do({ do: 'expedite', item: three!, on: true }, person('priya'));
    expect(queueOf(b.world, 'product')[0]?.item.id).toBe(three);
    expect(refusal(b, { do: 'expedite', item: two!, on: true })).toBe('limit');
    const items = [two!, one!, three!];
    expect(refusal(b, { do: 'reorder', team: 'product', items }, sam)).toBe('not_permitted');
    b.do({ do: 'reorder', team: 'product', items }, person('priya'));
    expect(queueOf(b.world, 'product').map((place) => place.item.id)).toEqual(items);
  });

  test('a long next queue holds new starts and not returned work', () => {
    const limits = { ...settings.company.limits, holdWhenNextQueueHas: 1 };
    const b = new Bench({ ...settings, company: { ...settings.company, limits } });
    const first = b.create('1');
    b.step(first);
    const claim = b.claim(first);
    b.step(b.create('2'));
    const third = b.create('3');
    expect(refusal(b, { do: 'claim', item: third })).toBe('limit');
    b.do({ do: 'send_back', item: first, claim, stage: 'intake', reason: 'x' }, sam);
    b.claim(first);
  });

  test('a stop refuses claims and handoffs, and still takes notes', () => {
    const b = new Bench();
    const id = b.create();
    const claim = b.claim(id);
    expect(refusal(b, { do: 'stop', team: null, reason: 'Pause' }, sam)).toBe('not_permitted');
    b.do({ do: 'stop', team: null, reason: 'Pause' }, person('priya'));
    b.do({ do: 'note', item: id, claim, text: 'I stop here' }, person('priya'));
    b.do({ do: 'add_result', item: id, claim, name: 'scope', hash: 'h' }, person('priya'));
    expect(refusal(b, { do: 'hand_off', item: id, claim, note })).toBe('stopped');
    b.do({ do: 'release', item: id, claim, reason: 'Stopped' }, person('priya'));
    expect(refusal(b, { do: 'claim', item: id })).toBe('stopped');
    b.do({ do: 'start', team: null }, person('priya'));
    b.claim(id);
  });
});

describe('agents', () => {
  const people: Command[] = [
    { do: 'answer', item: 'W-1', question: 'q', choice: null, text: 'yes' },
    { do: 'decide', item: 'W-1', version: 1, approve: true, reason: '' },
    { do: 'accept', item: 'W-1', confirmed: ['plan'] },
    { do: 'return_result', item: 'W-1', stage: 'plan', reason: 'x' },
    { do: 'amend', item: 'W-1', change: { title: 'x' } },
    { do: 'reroute', item: 'W-1', stages: [], reason: 'x' },
    { do: 'reorder', team: 'docs', items: [] },
    { do: 'expedite', item: 'W-1', on: true },
    { do: 'take_back', item: 'W-1', reason: 'x' },
    { do: 'drop_subtask', item: 'W-1', stage: 'sub-1', reason: 'x' },
    { do: 'cancel', item: 'W-1', reason: 'x' },
    { do: 'decline', item: 'W-1', reason: 'x' },
    { do: 'stop', team: null, reason: 'x' },
    { do: 'start', team: null },
  ];
  test.each(people)('an agent cannot use $do', (command) => {
    const b = new Bench();
    b.create();
    expect(refusal(b, command, docsAgent)).toBe('not_permitted');
  });

  test('an unknown actor can do nothing', () => {
    const b = new Bench();
    const id = b.create();
    expect(refusal(b, { do: 'comment', item: id, text: 'x' }, person('nobody'))).toBe(
      'not_permitted',
    );
  });
});

test('only the owner changes the done checks, and only to checks that a stage can prove', () => {
  const b = new Bench();
  const id = b.create();
  const weak = [{ id: 'x', text: 'It is good', by: 'person' as const }];
  expect(refusal(b, { do: 'amend', item: id, change: { doneChecks: weak } }, sam)).toBe(
    'not_permitted',
  );
  const impossible = [{ id: 'x', text: 'Video', by: { result: 'video' } }];
  expect(refusal(b, { do: 'amend', item: id, change: { doneChecks: impossible } })).toBe('invalid');
  b.do({ do: 'amend', item: id, change: { doneChecks: weak } }, person('priya'));
  expect(b.item(id).doneChecks).toEqual(weak);
});

test('a change of the route in the settings does not move an item that is under way', () => {
  const b = new Bench();
  const id = b.create();
  const before = b.item(id).stages;
  (b.settings as Settings) = { ...settings, routes: [] };
  b.step(id);
  expect(b.item(id).stages).toEqual(before);
});
