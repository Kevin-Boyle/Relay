import { applyTo, type World } from './apply.ts';
import { ended, inTeam, isStopped, nextFor, queueOf, stageOf, teamOf } from './queue.ts';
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
  'side_request',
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

  write(id: ItemId, actor: Actor, kind: EventKind, text: string, data: EventData = {}): void {
    const item = kind === 'created' ? data.item! : this.item(id);
    const claim = kind === 'claimed' ? item.claim + 1 : item.claim;
    const event: LogEvent = {
      item: id,
      at: this.ctx.now,
      actor,
      team: stageOf(item).team,
      stage: stageOf(item).id,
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

  /** Puts an item into the queue of a stage. A long history first goes to the owner as a question. */
  queue(id: ItemId, stage: number, front: boolean): void {
    const teamName = this.teamName(this.item(id).stages[stage]!.team);
    this.write(id, RULE, 'queued', `${teamName} queue`, { stage, front });
    const item = this.item(id);
    const limit = this.settings.company.limits.stepsToOwner;
    if (item.steps - item.stepsAsked >= limit) {
      this.askOwner(id, `This item has taken ${item.steps} steps. Continue with it?`);
    }
  }

  askOwner(id: ItemId, text: string): void {
    const item = this.item(id);
    const waiting: Waiting = {
      on: 'question',
      since: this.ctx.now,
      question: {
        id: `${id}-r${item.sendBacks}-${item.steps}`,
        text,
        options: [
          { id: 'continue', label: 'Continue', effect: 'The item goes back to the queue.' },
          {
            id: 'talk',
            label: 'Continue after a talk',
            effect: 'Write below what the teams agreed. The item then goes back to the queue.',
          },
        ],
        recommended: null,
        to: [item.owner],
        from: RULE,
        at: this.ctx.now,
      },
    };
    this.write(id, RULE, 'question_asked', text, { waiting, steps: item.steps });
  }

  /** Ends an item. Its open side requests end with it, and a parent that waits for it continues. */
  end(id: ItemId, actor: Actor, kind: 'accepted' | 'cancelled' | 'declined', text: string): void {
    this.write(id, actor, kind, text);
    const item = this.item(id);
    for (const child of item.sideRequests) {
      if (!ended(this.item(child))) this.end(child, RULE, 'cancelled', `${id} ended`);
    }
    if (item.parent === null) return;
    const parent = this.item(item.parent);
    if (parent.waiting?.on !== 'side_request' || parent.waiting.child !== id) return;
    this.write(parent.id, RULE, 'side_ended', `${id} is ${kind}. ${text}`.trim(), { child: id });
    this.queue(parent.id, parent.stage, true);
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
    const now = queueOf(d.world, command.team).map((item) => item.id);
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
      d.write(id, actor, 'reordered', `Place ${index + 1} in the queue`, { order: index });
    });
    return null;
  }

  const item = d.item(command.item);
  const id = item.id;
  if (command.do === 'comment') {
    d.write(id, actor, 'comment', needText(command.text, 'a text'));
    return id;
  }
  if (ended(item)) refuse('wrong_state', `${id} has ended. It is ${item.status}.`);
  const stage = stageOf(item);

  switch (command.do) {
    case 'claim': {
      if (item.status !== 'queued') refuse('wrong_state', `${id} is not in a queue.`);
      if (member.team !== stage.team) {
        refuse('not_permitted', `${id} is in the queue of ${d.teamName(stage.team)}.`);
      }
      const next = nextFor(d.world, d.settings, stage.team);
      if ('none' in next) {
        if (next.none === 'stopped') refuse('stopped', 'Work is stopped.');
        if (next.none === 'held') refuse('limit', 'The queue of the next team is too long.');
        refuse('limit', `${d.teamName(stage.team)} is at its limit.`);
      }
      if (next.item.id !== id) refuse('not_next', `${next.item.id} is before ${id}.`);
      d.write(id, actor, 'claimed', stage.name);
      return id;
    }
    case 'take_back': {
      onlyLead(d, stage.team, actor);
      if (item.status !== 'in_work') refuse('wrong_state', `Nobody works on ${id}.`);
      const reason = needText(command.reason, 'a reason');
      d.write(id, actor, 'released', reason, { reason: 'taken_back' });
      d.queue(id, item.stage, true);
      return id;
    }
    case 'release': {
      onlyHolder(item, actor, command.claim);
      const reason = needText(command.reason, 'a reason');
      d.write(id, actor, 'released', reason, { reason: 'released' });
      d.queue(id, item.stage, true);
      return id;
    }
    case 'note':
      onlyHolder(item, actor, command.claim);
      d.write(id, actor, 'note', needText(command.text, 'a text'));
      return id;
    case 'add_result': {
      onlyHolder(item, actor, command.claim);
      // Without this check, a later team could change a text after its approval.
      if (!stage.makes.includes(command.name)) {
        refuse('invalid', `${stage.name} makes: ${stage.makes.join(', ')}.`);
      }
      const version = (latest(item, command.name)?.version ?? 0) + 1;
      const result: Result = {
        name: command.name,
        version,
        hash: command.hash,
        by: actor,
        at: d.ctx.now,
      };
      d.write(id, actor, 'result_added', `${command.name}, version ${version}`, { result });
      return id;
    }
    case 'ask': {
      onlyHolder(item, actor, command.claim);
      ask(d, item, command, actor);
      return id;
    }
    case 'answer': {
      if (item.waiting?.on !== 'question' || item.waiting.question.id !== command.question) {
        refuse('wrong_state', 'This question is not open.');
      }
      const { question } = item.waiting;
      if (!question.to.includes(actor.id)) {
        refuse('not_permitted', 'Only a person who was asked can answer.');
      }
      const option = question.options.find((one) => one.id === command.choice);
      if (command.choice !== null && !option) refuse('invalid', 'This is not one of the options.');
      const text = [option?.label, command.text.trim()].filter(Boolean).join('. ');
      d.write(id, actor, 'answered', needText(text, 'an answer'), { choice: command.choice });
      d.queue(id, item.stage, true);
      return id;
    }
    case 'request_approval': {
      onlyHolder(item, actor, command.claim);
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
      d.write(id, actor, 'approval_asked', `${name}, version ${version}`, { waiting });
      return id;
    }
    case 'decide': {
      if (item.waiting?.on !== 'approval') refuse('wrong_state', 'No approval is open.');
      const { approver, version, result } = item.waiting;
      if (actor.id !== approver) refuse('not_permitted', 'Another person decides this gate.');
      if (command.version !== version) {
        refuse('invalid', `The decision is about version ${version}.`);
      }
      const name = `${result}, version ${version}`;
      if (command.approve) {
        const approval = { result, version, by: actor, at: d.ctx.now };
        const text = [name, command.reason.trim()].filter(Boolean).join('. ');
        d.write(id, actor, 'approved', text, { approval });
      } else {
        const reason = needText(command.reason, 'a reason');
        d.write(id, actor, 'refused', `${name}. ${reason}`, { reason });
      }
      d.queue(id, item.stage, true);
      return id;
    }
    case 'hand_off': {
      onlyHolder(item, actor, command.claim);
      notStopped(d, stage);
      handOff(d, item, command.note, actor);
      return id;
    }
    case 'send_back': {
      onlyHolder(item, actor, command.claim);
      notStopped(d, stage);
      const target = item.stages.findIndex((one) => one.id === command.stage);
      if (target < 0 || target >= item.stage) {
        refuse('invalid', 'Name an earlier stage of this item.');
      }
      back(d, item, target, actor, 'sent_back', command.reason);
      return id;
    }
    case 'return_result': {
      if (item.status !== 'ready') refuse('wrong_state', `${id} is not finished.`);
      if (actor.id !== item.accepter) refuse('not_permitted', 'Only the accepter can do this.');
      const target = item.stages.findIndex((one) => one.id === command.stage);
      if (target < 0) refuse('invalid', 'Name a stage of this item.');
      back(d, item, target, actor, 'returned', command.reason);
      return id;
    }
    case 'side_request': {
      onlyHolder(item, actor, command.claim);
      notStopped(d, stage);
      sideRequest(d, item, command, actor);
      return id;
    }
    case 'accept': {
      if (item.status !== 'ready') refuse('wrong_state', `${id} is not finished.`);
      if (actor.id !== item.accepter) refuse('not_permitted', 'Only the accepter can do this.');
      const open = item.doneChecks.filter((check) => !checkPasses(item, check, command.confirmed));
      if (open.length > 0) {
        refuse('check_failed', `Not done: ${open.map((check) => check.text).join('; ')}.`);
      }
      d.end(id, actor, 'accepted', 'All checks are done');
      return id;
    }
    case 'cancel':
    case 'decline': {
      onlyOwner(item, actor);
      const reason = needText(command.reason, 'a reason');
      d.end(id, actor, command.do === 'cancel' ? 'cancelled' : 'declined', reason);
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
      onlyLead(d, stage.team, actor);
      const other = inTeam(d.world, stage.team).find((one) => one.expedite && one.id !== id);
      if (command.on && other) refuse('limit', `${other.id} is already the expedite item.`);
      const text = command.on ? 'Goes first' : 'Back to the usual order';
      d.write(id, actor, 'expedited', text, { on: command.on });
      return id;
    }
  }
}

/** The work of the clock: claims of agents that are silent or slow, and questions without an answer. */
export function sweep(
  world: World,
  ctx: Context,
  /** When the holder last reported. Null when it never did. */
  lastReport: (item: Item) => number | null,
): LogEvent[] {
  const d = new Draft(world, ctx);
  const { limits } = ctx.settings.company;
  const minutes = (since: number) => (ctx.now - since) / 60_000;
  for (const item of world.items.values()) {
    if (item.status === 'in_work' && item.holder?.kind === 'agent') {
      const silent = minutes(Math.max(lastReport(item) ?? 0, item.claimedAt!));
      const slow = minutes(item.claimedAt!) >= limits.agentStepMinutes;
      if (silent < limits.agentSilentMinutes && !slow) continue;
      const text = slow
        ? `The step took more than ${limits.agentStepMinutes} minutes`
        : `No report for ${limits.agentSilentMinutes} minutes`;
      d.write(item.id, RULE, 'released', text, { reason: slow ? 'too_slow' : 'silent' });
      d.queue(item.id, item.stage, true);
    }
    if (item.status === 'waiting' && item.waiting?.on === 'question') {
      const late = minutes(item.waiting.since) >= limits.questionToOwnerMinutes;
      if (!late || item.waiting.question.to.includes(item.owner)) continue;
      const text = `No answer yet, so ${personName(ctx.settings, item.owner)} is asked as well`;
      d.write(item.id, RULE, 'question_forwarded', text, { to: item.owner });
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
  const item = newItem(d, {
    id,
    type: route.type,
    routeVersion: route.version,
    stages: route.stages,
    title: needText(command.title, 'a title'),
    outcome: needText(command.outcome, 'an outcome'),
    doneChecks: route.doneChecks,
    requester: actor,
    owner: command.owner,
    accepter,
    due: needDate(command.due ?? null),
    parent: null,
  });
  d.write(id, actor, 'created', item.outcome, { item });
  d.queue(id, 0, false);
  return id;
}

type NewItem = Pick<
  Item,
  | 'id'
  | 'type'
  | 'routeVersion'
  | 'stages'
  | 'title'
  | 'outcome'
  | 'doneChecks'
  | 'requester'
  | 'owner'
  | 'accepter'
  | 'due'
  | 'parent'
>;

function newItem(d: Draft, given: NewItem): Item {
  return {
    ...given,
    expedite: false,
    status: 'queued',
    stage: 0,
    holder: null,
    claim: 0,
    claimedAt: null,
    waiting: null,
    front: false,
    order: null,
    queuedAt: d.ctx.now,
    results: [],
    approvals: [],
    sideRequests: [],
    sendBacks: 0,
    steps: 0,
    stepsAsked: 0,
    note: null,
    createdAt: d.ctx.now,
    readyAt: null,
    endedAt: null,
  };
}

function ask(d: Draft, item: Item, command: Of<'ask'>, actor: Actor): void {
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
  const to = command.to ?? leadOf(d, stageOf(item).team);
  needPerson(d, to);
  const text = needText(command.text, 'a question');
  const waiting: Waiting = {
    on: 'question',
    since: d.ctx.now,
    question: {
      id: `${item.id}-q${item.claim}`,
      text,
      options,
      recommended,
      to: [to],
      from: actor,
      at: d.ctx.now,
    },
  };
  d.write(item.id, actor, 'question_asked', text, { waiting });
}

function handOff(d: Draft, item: Item, note: Of<'hand_off'>['note'], actor: Actor): void {
  const stage = stageOf(item);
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
  const next = item.stages[item.stage + 1];
  const needs = next?.needs.filter((name) => !latest(item, name)) ?? [];
  if (needs.length > 0) refuse('check_failed', `${next!.name} needs: ${needs.join(', ')}.`);
  const text = [clean.done, `Next: ${clean.next}`, clean.watch && `Watch for: ${clean.watch}`]
    .filter(Boolean)
    .join(' ');
  d.write(item.id, actor, 'handed_off', text, { note: clean });
  if (next) {
    d.queue(item.id, item.stage + 1, false);
  } else {
    d.write(item.id, RULE, 'completed', `${personName(d.settings, item.accepter)} accepts it next`);
  }
}

function back(
  d: Draft,
  item: Item,
  stage: number,
  actor: Actor,
  kind: 'sent_back' | 'returned',
  reason: string,
): void {
  const text = `To ${item.stages[stage]!.name}. ${needText(reason, 'a reason')}`;
  d.write(item.id, actor, kind, text, { stage });
  d.queue(item.id, stage, true);
  const now = d.item(item.id);
  const limit = d.settings.company.limits.sendBacksToOwner;
  if (now.status === 'queued' && now.sendBacks % limit === 0) {
    d.askOwner(item.id, `This item was sent back ${now.sendBacks} times. How does it continue?`);
  }
}

function sideRequest(d: Draft, item: Item, command: Of<'side_request'>, actor: Actor): void {
  if (item.parent !== null) refuse('limit', 'A side request cannot have its own side request.');
  if (command.team === stageOf(item).team) refuse('invalid', 'Ask another team.');
  const team = teamOf(d.settings, command.team);
  if (!team) refuse('invalid', `There is no team "${command.team}".`);
  // The number of requests is limited for the life of the item. An agent cannot ask without an end.
  if (item.sideRequests.length >= d.settings.company.limits.openSideRequests) {
    refuse('limit', 'This item has the most side requests that it can have.');
  }
  const child = d.ctx.newId;
  const stage: Stage = {
    id: 'side',
    name: 'Side request',
    team: team.id,
    needs: [],
    makes: ['answer'],
  };
  const made = newItem(d, {
    id: child,
    type: 'side-request',
    routeVersion: 1,
    stages: [stage],
    title: needText(command.title, 'a title'),
    outcome: needText(command.outcome, 'an outcome'),
    doneChecks: [{ id: 'answer', text: 'The answer is there', by: { result: 'answer' } }],
    requester: actor,
    owner: item.owner,
    accepter: leadOf(d, stageOf(item).team),
    due: item.due,
    parent: item.id,
  });
  const waiting: Waiting = { on: 'side_request', since: d.ctx.now, child };
  d.write(item.id, actor, 'side_request', `${child} to ${team.name}: ${made.title}`, {
    child,
    waiting,
  });
  d.write(child, actor, 'created', made.outcome, { item: made });
  d.queue(child, 0, false);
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
  d.write(item.id, actor, 'amended', text, { amend });
}

/** The owner names the stages that come after this one. The stages before it stay as they are. */
function reroute(d: Draft, item: Item, ids: string[], reason: string, actor: Actor): void {
  if (item.status === 'ready') refuse('wrong_state', 'All stages are done. Return the item.');
  const route = d.settings.routes.find((one) => one.type === item.type);
  const known = [...item.stages, ...(route?.stages ?? [])];
  const past = item.stages.slice(0, item.stage + 1);
  const future = ids.map(
    (id) =>
      known.find((stage) => stage.id === id) ?? refuse('invalid', `There is no stage "${id}".`),
  );
  const stages = [...past, ...future];
  if (new Set(stages.map((stage) => stage.id)).size !== stages.length) {
    refuse('invalid', 'A stage can be on the route only one time.');
  }
  // A gate is where something leaves the company, so no route goes around it.
  const lost = item.stages.find(
    (stage) => stage.gate && !stages.some((one) => one.id === stage.id),
  );
  if (lost) refuse('not_permitted', `${lost.name} has a gate. The item cannot skip it.`);
  const made = new Set(past.flatMap((stage) => stage.makes));
  for (const stage of future) {
    const missing = stage.needs.filter((name) => !made.has(name));
    if (missing.length > 0) refuse('invalid', `${stage.name} needs: ${missing.join(', ')}.`);
    for (const name of stage.makes) made.add(name);
  }
  const next = { ...item, stages };
  for (const check of item.doneChecks) checkIsPossible(next, check);
  d.write(item.id, actor, 'rerouted', reason, { stages });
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

function onlyHolder(item: Item, actor: Actor, claim: number): void {
  if (claim !== item.claim) {
    refuse('old_claim', `This claim on ${item.id} has ended. Stop the work on it.`);
  }
  if (item.status !== 'in_work' || !item.holder) {
    refuse('old_claim', `Nobody holds ${item.id} now. Stop the work on it.`);
  }
  if (item.holder.kind !== actor.kind || item.holder.id !== actor.id) {
    refuse('not_permitted', `Another actor holds ${item.id}.`);
  }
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
