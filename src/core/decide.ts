import { applyTo, newStep, type World } from './apply.ts';
import {
  ended,
  inTeam,
  isOpen,
  isOver,
  isStopped,
  nextFor,
  type Place,
  placesOf,
  queueOf,
  stageOf,
  stepOf,
  teamOf,
  upstream,
  withAfter,
} from './queue.ts';
import type {
  Actor,
  Agent,
  Command,
  DoneCheck,
  EventData,
  EventKind,
  Item,
  ItemId,
  LogEvent,
  Outcome,
  Person,
  PersonId,
  Refusal,
  RefusalCode,
  Result,
  Settings,
  Stage,
  Waiting,
} from './types.ts';

export interface Context {
  settings: Settings;
  /** Milliseconds since 1970. The caller reads the clock. */
  now: number;
  /** The id for an item that this command makes. */
  newId: ItemId;
}

const RULE: Actor = { kind: 'rule', id: 'rule' };

/** The commands that an agent can use. All other commands are for people. */
const AGENT_COMMANDS: ReadonlySet<Command['do']> = new Set([
  'create',
  'claim',
  'release',
  'note',
  'comment',
  'add_result',
  'ask',
  'request_approval',
  'hand_off',
  'send_back',
  'subtask',
]);

/** Stops a command. It never leaves this file. */
class Refused extends Error {
  readonly refusal: Refusal;
  constructor(code: RefusalCode, text: string) {
    super(text);
    this.refusal = { ok: false, code, text };
  }
}

function refuse(code: RefusalCode, text: string): never {
  throw new Refused(code, text);
}

/** Collects entries and applies each one at once, so a later rule sees the new state. */
class Draft {
  readonly events: LogEvent[] = [];
  readonly world: World;
  readonly ctx: Context;

  constructor(world: World, ctx: Context) {
    this.world = { items: new Map(world.items), stopped: new Set(world.stopped) };
    this.ctx = ctx;
  }

  get settings(): Settings {
    return this.ctx.settings;
  }

  item(id: ItemId): Item {
    return this.world.items.get(id) ?? refuse('not_found', `There is no item ${id}.`);
  }

  /** `stage` is null for an entry about the item as a whole. */
  write(
    id: ItemId,
    stage: string | null,
    actor: Actor,
    kind: EventKind,
    text: string,
    data: EventData = {},
  ): void {
    const item = kind === 'created' ? data.item! : this.item(id);
    const step = stage === null ? undefined : stepOf(item, stage);
    const claim = kind === 'claimed' ? item.claims + 1 : (step?.claim ?? 0);
    const event: LogEvent = {
      item: id,
      at: this.ctx.now,
      actor,
      team: (stage === null ? undefined : stageOf(item, stage)?.team) ?? null,
      stage,
      claim: claim === 0 ? null : claim,
      kind,
      text,
      data,
    };
    this.events.push(event);
    applyTo(this.world, event);
  }

  writeAll(actor: Actor, kind: 'stopped' | 'started', team: string | null, text: string): void {
    const event: LogEvent = {
      item: null,
      at: this.ctx.now,
      actor,
      team,
      stage: null,
      claim: null,
      kind,
      text,
      data: { scope: team },
    };
    this.events.push(event);
    applyTo(this.world, event);
  }

  /** Puts a step into the queue of its team. A long history first goes to the owner as a question. */
  queue(id: ItemId, stage: string, front: boolean): void {
    const teamName = this.teamName(stageOf(this.item(id), stage)!.team);
    this.write(id, stage, RULE, 'queued', `${teamName} queue`, { front });
    const item = this.item(id);
    const limit = this.settings.company.limits.stepsToOwner;
    if (item.claims - item.claimsAsked >= limit) {
      this.askOwner(id, stage, `This item has taken ${item.claims} steps. Continue with it?`);
    }
  }

  /** Starts each stage that waited only for stages that are done now. Then looks if all is done. */
  advance(id: ItemId): void {
    for (const stage of this.item(id).stages) {
      const item = this.item(id);
      if (stepOf(item, stage.id)!.status !== 'not_started') continue;
      const waitsFor = stage.after ?? [];
      if (waitsFor.every((before) => stepOf(item, before)?.status === 'done')) {
        this.queue(id, stage.id, false);
      }
    }
    const item = this.item(id);
    if (item.status === 'open' && item.steps.every(isOver)) {
      const text = `${personName(this.settings, item.accepter)} accepts it next`;
      this.write(id, null, RULE, 'completed', text);
    }
  }

  askOwner(id: ItemId, stage: string, text: string): void {
    const item = this.item(id);
    const waiting: Waiting = {
      on: 'question',
      since: this.ctx.now,
      question: {
        id: `${id}-r${item.sendBacks}-${item.claims}`,
        text,
        options: [
          { id: 'continue', label: 'Continue', effect: 'The work goes back to the queue.' },
          {
            id: 'talk',
            label: 'Continue after a talk',
            effect: 'Write below what the teams agreed. The work then goes back to the queue.',
          },
        ],
        recommended: null,
        to: [item.owner],
        from: RULE,
        at: this.ctx.now,
      },
    };
    this.write(id, stage, RULE, 'question_asked', text, { waiting, claims: item.claims });
  }

  /** Tells the stage that asked for a subtask that it is over. A stage that waited for it continues. */
  subtaskOver(id: ItemId, subtask: Stage, actor: Actor, text: string, dropped: boolean): void {
    const parent = subtask.parent!;
    const waited = stepOf(this.item(id), parent)?.waiting;
    this.write(id, parent, actor, 'subtask_ended', `${subtask.name}: ${text}`, {
      target: subtask.id,
      dropped,
    });
    if (waited?.on === 'subtask' && waited.stage === subtask.id) this.queue(id, parent, true);
  }

  teamName(id: string): string {
    return teamOf(this.settings, id)?.name ?? id;
  }
}

export function decide(world: World, command: Command, actor: Actor, ctx: Context): Outcome {
  const draft = new Draft(world, ctx);
  try {
    const item = run(draft, command, actor);
    return { ok: true, events: draft.events, item };
  } catch (error) {
    if (error instanceof Refused) return error.refusal;
    throw error;
  }
}

function run(d: Draft, command: Command, actor: Actor): ItemId | null {
  if (actor.kind === 'rule') refuse('not_permitted', 'A rule does not use commands.');
  const member = memberOf(d.settings, actor);
  if (actor.kind === 'agent' && !AGENT_COMMANDS.has(command.do)) {
    refuse('not_permitted', `Only a person can use "${command.do}".`);
  }
  if (command.do === 'create') return create(d, command, actor);
  if (command.do === 'stop' || command.do === 'start') {
    const { admin } = d.settings.company;
    const lead = command.team === null ? admin : leadOf(d, command.team);
    if (actor.id !== lead && actor.id !== admin) {
      refuse('not_permitted', 'Only the lead of the team or the administrator can do this.');
    }
    const text = command.do === 'stop' ? needText(command.reason, 'a reason') : 'Work starts again';
    d.writeAll(actor, command.do === 'stop' ? 'stopped' : 'started', command.team, text);
    return null;
  }
  if (command.do === 'reorder') {
    onlyLead(d, command.team, actor);
    const queue = queueOf(d.world, command.team);
    const now = [...new Set(queue.map((place) => place.item.id))];
    const wanted = new Set(command.items);
    if (wanted.size !== now.length || command.items.length !== now.length) {
      refuse(
        'invalid',
        'The list must have each item of the queue one time. Load the queue again.',
      );
    }
    if (now.some((id) => !wanted.has(id))) {
      refuse('invalid', 'The queue has changed. Load it again.');
    }
    command.items.forEach((id, index) => {
      for (const place of queue.filter((one) => one.item.id === id)) {
        const text = `Place ${index + 1} in the queue`;
        d.write(id, place.stage.id, actor, 'reordered', text, { order: index });
      }
    });
    return null;
  }

  const item = d.item(command.item);
  const id = item.id;
  if (command.do === 'comment') {
    d.write(id, null, actor, 'comment', needText(command.text, 'a text'));
    return id;
  }
  if (ended(item)) refuse('wrong_state', `${id} has ended. It is ${item.status}.`);

  switch (command.do) {
    case 'claim': {
      const queued = placesOf(item).filter((place) => place.step.status === 'queued');
      if (queued.length === 0) refuse('wrong_state', `${id} is not in a queue.`);
      const place =
        command.stage === undefined
          ? (queued.find((one) => one.stage.team === member.team) ?? queued[0]!)
          : (queued.find((one) => one.stage.id === command.stage) ??
            refuse('wrong_state', `This step of ${id} is not in a queue.`));
      const { team } = place.stage;
      if (member.team !== team) {
        refuse('not_permitted', `${id} is in the queue of ${d.teamName(team)}.`);
      }
      const next = nextFor(d.world, d.settings, team);
      if ('none' in next) {
        if (next.none === 'stopped') refuse('stopped', 'Work is stopped.');
        if (next.none === 'held') refuse('limit', 'The queue of the next team is too long.');
        refuse('limit', `${d.teamName(team)} is at its limit.`);
      }
      if (next.place.item.id !== id) refuse('not_next', `${next.place.item.id} is before ${id}.`);
      // Two steps of one item can be in the same queue. Without a named stage, the first one is meant.
      const first = next.place.stage;
      if (command.stage !== undefined && first.id !== command.stage) {
        refuse('not_next', `${first.name} of ${id} is before this step.`);
      }
      d.write(id, first.id, actor, 'claimed', first.name);
      return id;
    }
    case 'take_back': {
      const inWork = placesOf(item).filter((place) => place.step.status === 'in_work');
      const place =
        command.stage === undefined
          ? (inWork.find((one) => leadOf(d, one.stage.team) === actor.id) ?? inWork[0])
          : inWork.find((one) => one.stage.id === command.stage);
      if (!place) refuse('wrong_state', `Nobody works on ${id}.`);
      onlyLead(d, place.stage.team, actor);
      const reason = needText(command.reason, 'a reason');
      d.write(id, place.stage.id, actor, 'released', reason, { reason: 'taken_back' });
      d.queue(id, place.stage.id, true);
      return id;
    }
    case 'release': {
      const { stage } = holderOf(item, actor, command.claim);
      const reason = needText(command.reason, 'a reason');
      d.write(id, stage.id, actor, 'released', reason, { reason: 'released' });
      d.queue(id, stage.id, true);
      return id;
    }
    case 'note': {
      const { stage } = holderOf(item, actor, command.claim);
      d.write(id, stage.id, actor, 'note', needText(command.text, 'a text'));
      return id;
    }
    case 'add_result': {
      const { stage } = holderOf(item, actor, command.claim);
      // Without this check, a later team could change a text after its approval.
      if (!stage.makes.includes(command.name)) {
        const makes = stage.makes.length > 0 ? stage.makes.join(', ') : 'no result';
        refuse('invalid', `${stage.name} makes: ${makes}.`);
      }
      const version = (latest(item, command.name)?.version ?? 0) + 1;
      const result: Result = {
        name: command.name,
        version,
        hash: command.hash,
        by: actor,
        at: d.ctx.now,
      };
      const text = `${command.name}, version ${version}`;
      d.write(id, stage.id, actor, 'result_added', text, { result });
      return id;
    }
    case 'ask': {
      ask(d, holderOf(item, actor, command.claim), command, actor);
      return id;
    }
    case 'answer': {
      const place = placesOf(item).find(
        ({ step }) =>
          step.waiting?.on === 'question' && step.waiting.question.id === command.question,
      );
      if (place?.step.waiting?.on !== 'question')
        refuse('wrong_state', 'This question is not open.');
      const { question } = place.step.waiting;
      if (!question.to.includes(actor.id)) {
        refuse('not_permitted', 'Only a person who was asked can answer.');
      }
      const option = question.options.find((one) => one.id === command.choice);
      if (command.choice !== null && !option) refuse('invalid', 'This is not one of the options.');
      const text = [option?.label, command.text.trim()].filter(Boolean).join('. ');
      const stage = place.stage.id;
      d.write(id, stage, actor, 'answered', needText(text, 'an answer'), {
        choice: command.choice,
      });
      d.queue(id, stage, true);
      return id;
    }
    case 'request_approval': {
      const { stage } = holderOf(item, actor, command.claim);
      if (!stage.gate) refuse('invalid', `${stage.name} has no gate.`);
      const { result: name, approver } = stage.gate;
      const result =
        latest(item, name) ?? refuse('check_failed', `The result "${name}" is not there.`);
      if (isApproved(item, name)) refuse('wrong_state', `Version ${result.version} is approved.`);
      if (result.by.id === approver || actor.id === approver) {
        refuse('not_permitted', 'The person who approves cannot also do the work of this stage.');
      }
      const { version } = result;
      const waiting: Waiting = {
        on: 'approval',
        since: d.ctx.now,
        result: name,
        version,
        approver,
      };
      d.write(id, stage.id, actor, 'approval_asked', `${name}, version ${version}`, { waiting });
      return id;
    }
    case 'decide': {
      const open = placesOf(item).filter(
        ({ step }) =>
          step.waiting?.on === 'approval' &&
          (command.result === undefined || step.waiting.result === command.result),
      );
      const place = open[0];
      if (place?.step.waiting?.on !== 'approval') refuse('wrong_state', 'No approval is open.');
      if (open.length > 1) refuse('invalid', 'Two approvals are open. Name the result.');
      const { approver, version, result } = place.step.waiting;
      if (actor.id !== approver) refuse('not_permitted', 'Another person decides this gate.');
      if (command.version !== version) {
        refuse('invalid', `The decision is about version ${version}.`);
      }
      const name = `${result}, version ${version}`;
      const stage = place.stage.id;
      if (command.approve) {
        const approval = { result, version, by: actor, at: d.ctx.now };
        const text = [name, command.reason.trim()].filter(Boolean).join('. ');
        d.write(id, stage, actor, 'approved', text, { approval });
      } else {
        const reason = needText(command.reason, 'a reason');
        d.write(id, stage, actor, 'refused', `${name}. ${reason}`, { reason });
      }
      d.queue(id, stage, true);
      return id;
    }
    case 'hand_off': {
      const place = holderOf(item, actor, command.claim);
      notStopped(d, place.stage);
      handOff(d, place, command.note, actor);
      return id;
    }
    case 'send_back': {
      const { stage } = holderOf(item, actor, command.claim);
      notStopped(d, stage);
      if (stage.parent !== undefined) {
        refuse('invalid', 'A subtask cannot send work back. Say in a note what is wrong.');
      }
      const target = stageOf(item, command.stage);
      if (!target || !upstream(item.stages, stage.id).has(target.id)) {
        refuse('invalid', 'Name an earlier stage of this item.');
      }
      back(d, item, target, stage.id, actor, 'sent_back', command.reason);
      return id;
    }
    case 'return_result': {
      if (item.status !== 'ready') refuse('wrong_state', `${id} is not finished.`);
      if (actor.id !== item.accepter) refuse('not_permitted', 'Only the accepter can do this.');
      const target = stageOf(item, command.stage);
      if (!target || target.parent !== undefined) refuse('invalid', 'Name a stage of this item.');
      back(d, item, target, null, actor, 'returned', command.reason);
      return id;
    }
    case 'subtask': {
      const place = holderOf(item, actor, command.claim);
      notStopped(d, place.stage);
      subtask(d, place, command, actor);
      return id;
    }
    case 'drop_subtask': {
      const place = placesOf(item).find((one) => one.stage.id === command.stage);
      if (place?.stage.parent === undefined) refuse('invalid', 'This is not a subtask.');
      if (!isOpen(place.step)) refuse('wrong_state', 'This subtask is not open.');
      const parent = placesOf(item).find((one) => one.stage.id === place.stage.parent)!;
      const asked =
        parent.step.holder?.id === actor.id ||
        leadOf(d, parent.stage.team) === actor.id ||
        item.owner === actor.id;
      if (!asked) {
        refuse(
          'not_permitted',
          'Only the team that asked for the subtask or the owner can do this.',
        );
      }
      d.subtaskOver(id, place.stage, actor, needText(command.reason, 'a reason'), true);
      d.advance(id);
      return id;
    }
    case 'accept': {
      if (item.status !== 'ready') refuse('wrong_state', `${id} is not finished.`);
      if (actor.id !== item.accepter) refuse('not_permitted', 'Only the accepter can do this.');
      const open = item.doneChecks.filter((check) => !checkPasses(item, check, command.confirmed));
      if (open.length > 0) {
        refuse('check_failed', `Not done: ${open.map((check) => check.text).join('; ')}.`);
      }
      d.write(id, null, actor, 'accepted', 'All checks are done');
      return id;
    }
    case 'cancel':
    case 'decline': {
      onlyOwner(item, actor);
      const reason = needText(command.reason, 'a reason');
      d.write(id, null, actor, command.do === 'cancel' ? 'cancelled' : 'declined', reason);
      return id;
    }
    case 'amend':
      onlyOwner(item, actor);
      amend(d, item, command.change, actor);
      return id;
    case 'reroute':
      onlyOwner(item, actor);
      reroute(d, item, command.stages, needText(command.reason, 'a reason'), actor);
      return id;
    case 'expedite': {
      const open = placesOf(item).filter((place) => isOpen(place.step));
      const place =
        command.stage === undefined
          ? (open.find((one) => leadOf(d, one.stage.team) === actor.id) ?? open[0])
          : open.find((one) => one.stage.id === command.stage);
      if (!place) refuse('wrong_state', `No step of ${id} is open.`);
      const { team } = place.stage;
      onlyLead(d, team, actor);
      const other = inTeam(d.world, team).find((one) => one.step.expedite && one.item.id !== id);
      if (command.on && other) refuse('limit', `${other.item.id} is already the expedite item.`);
      const text = command.on ? 'Goes first' : 'Back to the usual order';
      d.write(id, place.stage.id, actor, 'expedited', text, { on: command.on });
      return id;
    }
  }
}

/** The work of the clock: claims of agents that are silent or slow, and questions without an answer. */
export function sweep(
  world: World,
  ctx: Context,
  /** When the holder last reported. Null when it never did. */
  lastReport: (item: Item, claim: number) => number | null,
): LogEvent[] {
  const d = new Draft(world, ctx);
  const { limits } = ctx.settings.company;
  const minutes = (since: number) => (ctx.now - since) / 60_000;
  for (const item of world.items.values()) {
    if (ended(item)) continue;
    for (const { step, stage } of placesOf(item)) {
      if (step.status === 'in_work' && step.holder?.kind === 'agent') {
        const silent = minutes(Math.max(lastReport(item, step.claim) ?? 0, step.claimedAt!));
        const slow = minutes(step.claimedAt!) >= limits.agentStepMinutes;
        if (silent < limits.agentSilentMinutes && !slow) continue;
        const text = slow
          ? `The step took more than ${limits.agentStepMinutes} minutes`
          : `No report for ${limits.agentSilentMinutes} minutes`;
        const reason = slow ? 'too_slow' : 'silent';
        d.write(item.id, stage.id, RULE, 'released', text, { reason });
        d.queue(item.id, stage.id, true);
      }
      if (step.status === 'waiting' && step.waiting?.on === 'question') {
        const late = minutes(step.waiting.since) >= limits.questionToOwnerMinutes;
        if (!late || step.waiting.question.to.includes(item.owner)) continue;
        const text = `No answer yet, so ${personName(ctx.settings, item.owner)} is asked as well`;
        d.write(item.id, stage.id, RULE, 'question_forwarded', text, { to: item.owner });
      }
    }
  }
  return d.events;
}

// ---------------------------------------------------------------------------------------------------

type Of<K extends Command['do']> = Extract<Command, { do: K }>;

function create(d: Draft, command: Of<'create'>, actor: Actor): ItemId {
  const route = d.settings.routes.find((one) => one.type === command.type);
  if (!route) refuse('invalid', `There is no type of work "${command.type}".`);
  const accepter = command.accepter ?? command.owner;
  needPerson(d, command.owner);
  needPerson(d, accepter);
  const id = d.ctx.newId;
  const stages = withAfter(route.stages);
  const item: Item = {
    id,
    type: route.type,
    routeVersion: route.version,
    stages,
    steps: stages.map((stage) => newStep(stage.id, d.ctx.now)),
    title: needText(command.title, 'a title'),
    outcome: needText(command.outcome, 'an outcome'),
    doneChecks: route.doneChecks,
    requester: actor,
    owner: command.owner,
    accepter,
    due: needDate(command.due ?? null),
    status: 'open',
    claims: 0,
    claimsAsked: 0,
    results: [],
    approvals: [],
    subtasks: 0,
    sendBacks: 0,
    createdAt: d.ctx.now,
    readyAt: null,
    endedAt: null,
  };
  d.write(id, null, actor, 'created', item.outcome, { item });
  d.advance(id);
  return id;
}

function ask(d: Draft, { item, step, stage }: Place, command: Of<'ask'>, actor: Actor): void {
  const { options, recommended } = command;
  if (actor.kind === 'agent' && (options.length < 2 || options.length > 4)) {
    refuse('invalid', 'An agent gives two to four options.');
  }
  if (new Set(options.map((one) => one.id)).size !== options.length) {
    refuse('invalid', 'Two options have the same id.');
  }
  const known = options.some((one) => one.id === recommended);
  if (recommended === null ? actor.kind === 'agent' : !known) {
    refuse('invalid', 'Recommend one of the options.');
  }
  const to = command.to ?? leadOf(d, stage.team);
  needPerson(d, to);
  const text = needText(command.text, 'a question');
  const waiting: Waiting = {
    on: 'question',
    since: d.ctx.now,
    question: {
      id: `${item.id}-q${step.claim}`,
      text,
      options,
      recommended,
      to: [to],
      from: actor,
      at: d.ctx.now,
    },
  };
  d.write(item.id, stage.id, actor, 'question_asked', text, { waiting });
}

function handOff(d: Draft, place: Place, note: Of<'hand_off'>['note'], actor: Actor): void {
  const { item, stage } = place;
  const clean = {
    done: needText(note.done, 'what was done'),
    next: needText(note.next, 'what the next team does'),
    watch: note.watch.trim(),
  };
  const missing = stage.makes.filter((name) => !latest(item, name));
  if (missing.length > 0) refuse('check_failed', `Still to make: ${missing.join(', ')}.`);
  if (stage.gate && !isApproved(item, stage.gate.result)) {
    refuse('check_failed', `The newest version of "${stage.gate.result}" is not approved.`);
  }
  // The stage asked for this work, so it is not done before the work is.
  const open = placesOf(item).filter((one) => one.stage.parent === stage.id && isOpen(one.step));
  if (open.length > 0) {
    const names = open.map((one) => one.stage.name).join('; ');
    refuse('check_failed', `Still open: ${names}. Wait for it, or drop it.`);
  }
  const text = [clean.done, `Next: ${clean.next}`, clean.watch && `Watch for: ${clean.watch}`]
    .filter(Boolean)
    .join(' ');
  d.write(item.id, stage.id, actor, 'handed_off', text, { note: clean });
  if (stage.parent !== undefined) d.subtaskOver(item.id, stage, actor, clean.done, false);
  d.advance(item.id);
}

function back(
  d: Draft,
  item: Item,
  target: Stage,
  from: string | null,
  actor: Actor,
  kind: 'sent_back' | 'returned',
  reason: string,
): void {
  const text = `To ${target.name}. ${needText(reason, 'a reason')}`;
  d.write(item.id, from, actor, kind, text, { target: target.id });
  d.queue(item.id, target.id, true);
  const now = d.item(item.id);
  const limit = d.settings.company.limits.sendBacksToOwner;
  if (stepOf(now, target.id)!.status === 'queued' && now.sendBacks % limit === 0) {
    const question = `This item was sent back ${now.sendBacks} times. How does it continue?`;
    d.askOwner(item.id, target.id, question);
  }
}

function subtask(d: Draft, { item, stage }: Place, command: Of<'subtask'>, actor: Actor): void {
  if (stage.parent !== undefined) refuse('limit', 'A subtask cannot have its own subtask.');
  const team = teamOf(d.settings, command.team);
  if (!team) refuse('invalid', `There is no team "${command.team}".`);
  // The number is limited for the life of the item. An agent cannot ask without an end.
  if (item.subtasks >= d.settings.company.limits.subtasks) {
    refuse('limit', 'This item has the most subtasks that it can have.');
  }
  // An agent has no memory between sessions, so it always stops until the subtask is done.
  const wait = command.wait || actor.kind === 'agent';
  if (actor.kind === 'agent' && team.id === stage.team) refuse('invalid', 'Ask another team.');
  const made: Stage = {
    id: `sub-${item.subtasks + 1}`,
    name: needText(command.title, 'a title'),
    team: team.id,
    after: [],
    needs: [],
    makes: [],
    parent: stage.id,
    outcome: needText(command.outcome, 'an outcome'),
  };
  const waiting: Waiting = { on: 'subtask', since: d.ctx.now, stage: made.id };
  d.write(item.id, stage.id, actor, 'subtask_added', `To ${team.name}: ${made.name}`, {
    subtask: made,
    ...(wait ? { waiting } : {}),
  });
}

function amend(d: Draft, item: Item, change: Of<'amend'>['change'], actor: Actor): void {
  const amend: Of<'amend'>['change'] = {};
  if (change.title !== undefined) amend.title = needText(change.title, 'a title');
  if (change.outcome !== undefined) amend.outcome = needText(change.outcome, 'an outcome');
  if (change.due !== undefined) amend.due = needDate(change.due);
  if (change.doneChecks !== undefined) {
    if (change.doneChecks.length === 0) refuse('invalid', 'An item has at least one check.');
    if (new Set(change.doneChecks.map((check) => check.id)).size !== change.doneChecks.length) {
      refuse('invalid', 'Two checks have the same id.');
    }
    for (const check of change.doneChecks) checkIsPossible(item, check);
    amend.doneChecks = change.doneChecks;
  }
  const changed = Object.keys(amend);
  if (changed.length === 0) refuse('invalid', 'Nothing changes.');
  const names: Record<string, string> = { doneChecks: 'done checks', due: 'due date' };
  const text = `Changed: ${changed.map((key) => names[key] ?? key).join(', ')}`;
  d.write(item.id, null, actor, 'amended', text, { amend });
}

/**
 * The owner names the stages that are still to start. A stage that is not named goes away, and the stages
 * that waited for it wait for the stages before it. A stage of the route that the item does not have can
 * come in. The stages that started stay as they are.
 */
function reroute(d: Draft, item: Item, ids: string[], reason: string, actor: Actor): void {
  if (item.status === 'ready') refuse('wrong_state', 'All stages are done. Return the item.');
  const route = d.settings.routes.find((one) => one.type === item.type);
  const known = [...item.stages, ...withAfter(route?.stages ?? [])];
  const started = item.stages.filter((stage) => stepOf(item, stage.id)!.status !== 'not_started');
  const future = ids.map(
    (id) =>
      known.find((stage) => stage.id === id) ?? refuse('invalid', `There is no stage "${id}".`),
  );
  const kept = new Set([...started, ...future].map((stage) => stage.id));
  if (kept.size !== started.length + future.length) {
    refuse('invalid', 'A stage can be on the route only one time, and a stage that started stays.');
  }
  // A gate is where something leaves the company, so no route goes around it.
  const lost = item.stages.find((stage) => stage.gate && !kept.has(stage.id));
  if (lost) refuse('not_permitted', `${lost.name} has a gate. The item cannot skip it.`);
  /** The stages that a stage waits for when some stages are not on the route any more. */
  const waitsFor = (stage: Stage, seen = new Set<string>()): string[] =>
    (stage.after ?? []).flatMap((id) => {
      if (kept.has(id)) return [id];
      const gone = known.find((one) => one.id === id);
      if (!gone || seen.has(id)) return [];
      return waitsFor(gone, seen.add(id));
    });
  const stages = [
    ...started,
    ...future.map((stage) => ({ ...stage, after: [...new Set(waitsFor(stage))] })),
  ];
  for (const stage of future) {
    const before = upstream(stages, stage.id);
    const made = new Set(stages.filter((one) => before.has(one.id)).flatMap((one) => one.makes));
    const missing = stage.needs.filter((name) => !made.has(name));
    if (missing.length > 0) refuse('invalid', `${stage.name} needs: ${missing.join(', ')}.`);
  }
  const next = { ...item, stages };
  for (const check of item.doneChecks) checkIsPossible(next, check);
  d.write(item.id, null, actor, 'rerouted', reason, { stages });
  d.advance(item.id);
}

function checkIsPossible(item: Item, check: DoneCheck): void {
  needText(check.text, 'a text for each check');
  if (check.by === 'person') return;
  const approved = 'approved' in check.by;
  const name = 'approved' in check.by ? check.by.approved : check.by.result;
  const possible = item.stages.some((stage) =>
    approved ? stage.gate?.result === name : stage.makes.includes(name),
  );
  if (!possible) refuse('invalid', `No stage of this item can prove: ${check.text}.`);
}

export function checkPasses(item: Item, check: DoneCheck, confirmed: readonly string[]): boolean {
  if (check.by === 'person') return confirmed.includes(check.id);
  if ('approved' in check.by) return isApproved(item, check.by.approved);
  return latest(item, check.by.result) !== undefined;
}

export const latest = (item: Item, name: string): Result | undefined =>
  item.results.findLast((result) => result.name === name);

/** An approval is for one version. A newer version needs a new approval. */
export function isApproved(item: Item, name: string): boolean {
  const version = latest(item, name)?.version;
  return item.approvals.some((one) => one.result === name && one.version === version);
}

function memberOf(settings: Settings, actor: Actor): Person | Agent {
  const { people, agents } = settings.company;
  const list: (Person | Agent)[] = actor.kind === 'agent' ? agents : people;
  return (
    list.find((one) => one.id === actor.id) ??
    refuse('not_permitted', `"${actor.id}" is not known here.`)
  );
}

/** The step that the actor holds with this claim. The number of the claim names the step. */
function holderOf(item: Item, actor: Actor, claim: number): Place {
  const place = placesOf(item).find((one) => one.step.claim === claim && claim > 0);
  const holder = place?.step.status === 'in_work' ? place.step.holder : null;
  if (!place || !holder) {
    refuse('old_claim', `This claim on ${item.id} has ended. Stop the work on it.`);
  }
  if (holder.kind !== actor.kind || holder.id !== actor.id) {
    refuse('not_permitted', `Another actor holds this step of ${item.id}.`);
  }
  return place;
}

function onlyOwner(item: Item, actor: Actor): void {
  if (actor.id !== item.owner) refuse('not_permitted', `Only the owner of ${item.id} can do this.`);
}

function onlyLead(d: Draft, team: string, actor: Actor): void {
  if (actor.id !== leadOf(d, team)) {
    refuse('not_permitted', `Only the lead of ${d.teamName(team)} can do this.`);
  }
}

function leadOf(d: Draft, team: string): PersonId {
  return teamOf(d.settings, team)?.lead ?? refuse('invalid', `There is no team "${team}".`);
}

function notStopped(d: Draft, stage: Stage): void {
  if (isStopped(d.world, stage.team)) refuse('stopped', 'Work is stopped.');
}

function needPerson(d: Draft, id: PersonId): void {
  if (!d.settings.company.people.some((person) => person.id === id)) {
    refuse('invalid', `"${id}" is not a person here.`);
  }
}

const personName = (settings: Settings, id: PersonId): string =>
  settings.company.people.find((person) => person.id === id)?.name ?? id;

function needText(text: string, what: string): string {
  const clean = text.trim();
  return clean === '' ? refuse('invalid', `Give ${what}.`) : clean;
}

function needDate(date: string | null): string | null {
  if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    refuse('invalid', 'Write the due date as 2027-01-31.');
  }
  return date;
}
