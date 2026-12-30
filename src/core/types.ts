export type PersonId = string;
export type TeamId = string;
export type ItemId = string;

export interface Person {
  id: PersonId;
  name: string;
  team: TeamId;
}

export interface Agent {
  id: string;
  name: string;
  team: TeamId;
  /** The person who answers for what the agent does. */
  responsible: PersonId;
}

export interface Team {
  id: TeamId;
  name: string;
  lead: PersonId;
  /** The most items in work at the same time. */
  inWork: number;
  /** The most items in work and waiting together. Without it a team starts all and finishes nothing. */
  open: number;
}

export interface Limits {
  agentSilentMinutes: number;
  agentStepMinutes: number;
  questionToOwnerMinutes: number;
  sendBacksToOwner: number;
  stepsToOwner: number;
  /** The most subtasks that one item can get in its life. An agent thus cannot ask without an end. */
  subtasks: number;
  holdWhenNextQueueHas: number;
}

export interface Company {
  name: string;
  admin: PersonId;
  people: Person[];
  agents: Agent[];
  teams: Team[];
  limits: Limits;
}

export interface Gate {
  result: string;
  approver: PersonId;
  /** True when the approved text is for people outside the company. It goes to the outbox. */
  outbox?: boolean | undefined;
}

export interface Stage {
  id: string;
  name: string;
  team: TeamId;
  /**
   * The stages that must be done before this one starts. Stages with the same `after` run at the same
   * time. A stage with two entries waits for both. Without it, the stage follows the one before it in
   * the list.
   */
  after?: string[] | undefined;
  /** Results that the item must have when the stage starts. */
  needs: string[];
  /** Results that the item must have before the handoff. */
  makes: string[];
  gate?: Gate | undefined;
  /** For a subtask: the stage that asked for it. That stage cannot hand off while the subtask is open. */
  parent?: string | undefined;
  /** For a subtask: what the stage that asked for it needs. */
  outcome?: string | undefined;
}

export interface DoneCheck {
  id: string;
  text: string;
  /** What proves the check: a result, an approved result, or the word of the accepter. */
  by: { result: string } | { approved: string } | 'person';
}

export interface Route {
  type: string;
  name: string;
  version: number;
  stages: Stage[];
  doneChecks: DoneCheck[];
}

export interface Settings {
  company: Company;
  routes: Route[];
}

/** `by` is the real person at the keyboard when that person acts for a made-up one. */
export type Actor =
  | { kind: 'person'; id: PersonId; by?: string | undefined }
  | { kind: 'agent'; id: string }
  | { kind: 'rule'; id: 'rule' };

/** `open` means that some stage is not done. `ready` means that all stages are done. */
export type Status = 'open' | 'ready' | 'accepted' | 'cancelled' | 'declined';

/** `dropped` is the end of a subtask that nobody needs any more. */
export type StepStatus = 'not_started' | 'queued' | 'in_work' | 'waiting' | 'done' | 'dropped';

export interface Result {
  name: string;
  version: number;
  /** The hash of the text. It shows that the text is still the approved text. */
  hash: string;
  by: Actor;
  at: number;
}

export interface Approval {
  result: string;
  version: number;
  by: Actor;
  at: number;
}

export interface Option {
  id: string;
  label: string;
  effect: string;
}

export interface Question {
  id: string;
  text: string;
  options: Option[];
  recommended: string | null;
  to: PersonId[];
  from: Actor;
  at: number;
}

export type Waiting =
  | { on: 'question'; since: number; question: Question }
  | { on: 'approval'; since: number; result: string; version: number; approver: PersonId }
  | { on: 'subtask'; since: number; stage: string };

export interface HandoffNote {
  done: string;
  next: string;
  watch: string;
}

/** The state of one stage of one item. An item can have some steps open at the same time. */
export interface Step {
  /** The id of the stage. */
  stage: string;
  status: StepStatus;
  holder: Actor | null;
  /** The number of the last claim on this step. No two claims of one item have the same number. */
  claim: number;
  claimedAt: number | null;
  waiting: Waiting | null;
  /** True for a step that comes back to its team. It goes before new work. */
  front: boolean;
  /** The place that the lead gave it, if any. */
  order: number | null;
  expedite: boolean;
  queuedAt: number;
  /** What the holder wrote at the handoff, for the stages that follow. */
  note: HandoffNote | null;
}

export interface Item {
  id: ItemId;
  type: string;
  routeVersion: number;
  /** A copy of the route. A change of the settings does not move an item that is under way. */
  stages: Stage[];
  /** One step for each stage, in the same order. */
  steps: Step[];
  title: string;
  outcome: string;
  doneChecks: DoneCheck[];
  requester: Actor;
  owner: PersonId;
  accepter: PersonId;
  due: string | null;
  status: Status;
  /** It grows with each claim on any step. A session that lost its claim still has the old number. */
  claims: number;
  /** The number of claims at the last question about the length of the work. */
  claimsAsked: number;
  results: Result[];
  approvals: Approval[];
  /** The number of subtasks that the item got in its life. */
  subtasks: number;
  sendBacks: number;
  createdAt: number;
  /** When all stages were done. */
  readyAt: number | null;
  endedAt: number | null;
}

export type EventKind =
  | 'created'
  | 'amended'
  | 'queued'
  | 'claimed'
  | 'released'
  | 'note'
  | 'comment'
  | 'result_added'
  | 'question_asked'
  | 'question_forwarded'
  | 'answered'
  | 'approval_asked'
  | 'approved'
  | 'refused'
  | 'handed_off'
  | 'sent_back'
  | 'subtask_added'
  | 'subtask_ended'
  | 'rerouted'
  | 'reordered'
  | 'expedited'
  | 'completed'
  | 'returned'
  | 'accepted'
  | 'cancelled'
  | 'declined'
  | 'stopped'
  | 'started'
  | 'blanked';

/**
 * An entry of the log. `item` is null for a stop or a start, because those concern a team or all.
 * `stage` is null for an entry about the item as a whole.
 */
export interface LogEvent {
  item: ItemId | null;
  at: number;
  actor: Actor;
  team: TeamId | null;
  stage: string | null;
  claim: number | null;
  kind: EventKind;
  text: string;
  data: EventData;
}

export interface EventData {
  item?: Item;
  amend?: Amend;
  /** The stage that a send-back or a return goes to. */
  target?: string;
  front?: boolean;
  reason?: string;
  result?: Result;
  question?: Question;
  to?: PersonId;
  choice?: string | null;
  approval?: Approval;
  waiting?: Waiting;
  note?: HandoffNote;
  /** The stage of a new subtask. */
  subtask?: Stage;
  /** True when a subtask ended because nobody needs it any more. */
  dropped?: boolean;
  stages?: Stage[];
  order?: number | null;
  on?: boolean;
  claims?: number;
  /** The team of a stop or a start. Null means all teams. */
  scope?: TeamId | null;
}

export interface Amend {
  title?: string | undefined;
  outcome?: string | undefined;
  due?: string | null | undefined;
  doneChecks?: DoneCheck[] | undefined;
}

export type Command =
  | {
      do: 'create';
      type: string;
      title: string;
      outcome: string;
      owner: PersonId;
      accepter?: PersonId | undefined;
      due?: string | null | undefined;
    }
  | { do: 'amend'; item: ItemId; change: Amend }
  /** Without `stage`, it is the step of this item in the queue of the actor's team. */
  | { do: 'claim'; item: ItemId; stage?: string | undefined }
  // The number of a claim names the step. So the commands of a holder need no stage.
  | { do: 'release'; item: ItemId; claim: number; reason: string }
  | { do: 'take_back'; item: ItemId; stage?: string | undefined; reason: string }
  | { do: 'note'; item: ItemId; claim: number; text: string }
  | { do: 'comment'; item: ItemId; text: string }
  | { do: 'add_result'; item: ItemId; claim: number; name: string; hash: string }
  | {
      do: 'ask';
      item: ItemId;
      claim: number;
      text: string;
      options: Option[];
      recommended: string | null;
      to?: PersonId | undefined;
    }
  | { do: 'answer'; item: ItemId; question: string; choice: string | null; text: string }
  | { do: 'request_approval'; item: ItemId; claim: number }
  | {
      do: 'decide';
      item: ItemId;
      /** Necessary only when two approvals of one item are open. */
      result?: string | undefined;
      version: number;
      approve: boolean;
      reason: string;
    }
  | { do: 'hand_off'; item: ItemId; claim: number; note: HandoffNote }
  | { do: 'send_back'; item: ItemId; claim: number; stage: string; reason: string }
  | {
      do: 'subtask';
      item: ItemId;
      claim: number;
      team: TeamId;
      title: string;
      outcome: string;
      /** True when the holder stops until the subtask is done. An agent always waits. */
      wait: boolean;
    }
  | { do: 'drop_subtask'; item: ItemId; stage: string; reason: string }
  | { do: 'reroute'; item: ItemId; stages: string[]; reason: string }
  | { do: 'reorder'; team: TeamId; items: ItemId[] }
  | { do: 'expedite'; item: ItemId; stage?: string | undefined; on: boolean }
  | { do: 'accept'; item: ItemId; confirmed: string[] }
  | { do: 'return_result'; item: ItemId; stage: string; reason: string }
  | { do: 'cancel'; item: ItemId; reason: string }
  | { do: 'decline'; item: ItemId; reason: string }
  | { do: 'stop'; team: TeamId | null; reason: string }
  | { do: 'start'; team: TeamId | null };

export type RefusalCode =
  | 'not_found'
  | 'not_permitted'
  | 'wrong_state'
  | 'old_claim'
  | 'limit'
  | 'not_next'
  | 'stopped'
  | 'check_failed'
  | 'invalid';

export interface Refusal {
  ok: false;
  code: RefusalCode;
  text: string;
}

export type Outcome = { ok: true; events: LogEvent[]; item: ItemId | null } | Refusal;
