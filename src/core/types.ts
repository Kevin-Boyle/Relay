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
  openSideRequests: number;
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
  /** Results that the item must have when it arrives. */
  needs: string[];
  /** Results that the item must have before the handoff. */
  makes: string[];
  gate?: Gate | undefined;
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

export type Status =
  'queued' | 'in_work' | 'waiting' | 'ready' | 'accepted' | 'cancelled' | 'declined';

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
  | { on: 'side_request'; since: number; child: ItemId };

export interface HandoffNote {
  done: string;
  next: string;
  watch: string;
}

export interface Item {
  id: ItemId;
  type: string;
  routeVersion: number;
  /** A copy of the route. A change of the settings does not move an item that is under way. */
  stages: Stage[];
  title: string;
  outcome: string;
  doneChecks: DoneCheck[];
  requester: Actor;
  owner: PersonId;
  accepter: PersonId;
  due: string | null;
  expedite: boolean;
  parent: ItemId | null;
  status: Status;
  stage: number;
  holder: Actor | null;
  /** It grows with each claim. A session that lost its claim still has the old number. */
  claim: number;
  claimedAt: number | null;
  waiting: Waiting | null;
  /** True for an item that comes back to its team. It goes before new work. */
  front: boolean;
  /** The place that the lead gave it, if any. */
  order: number | null;
  queuedAt: number;
  results: Result[];
  approvals: Approval[];
  sideRequests: ItemId[];
  sendBacks: number;
  steps: number;
  /** The number of steps at the last question about the length of the work. */
  stepsAsked: number;
  note: HandoffNote | null;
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
  | 'side_request'
  | 'side_ended'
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

/** An entry of the log. `item` is null for a stop or a start, because those concern a team or all. */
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
  stage?: number;
  front?: boolean;
  reason?: string;
  result?: Result;
  question?: Question;
  to?: PersonId;
  choice?: string | null;
  approval?: Approval;
  waiting?: Waiting;
  note?: HandoffNote;
  child?: ItemId;
  stages?: Stage[];
  order?: number | null;
  on?: boolean;
  steps?: number;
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
  | { do: 'claim'; item: ItemId }
  | { do: 'release'; item: ItemId; claim: number; reason: string }
  | { do: 'take_back'; item: ItemId; reason: string }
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
  | { do: 'decide'; item: ItemId; version: number; approve: boolean; reason: string }
  | { do: 'hand_off'; item: ItemId; claim: number; note: HandoffNote }
  | { do: 'send_back'; item: ItemId; claim: number; stage: string; reason: string }
  | {
      do: 'side_request';
      item: ItemId;
      claim: number;
      team: TeamId;
      title: string;
      outcome: string;
    }
  | { do: 'reroute'; item: ItemId; stages: string[]; reason: string }
  | { do: 'reorder'; team: TeamId; items: ItemId[] }
  | { do: 'expedite'; item: ItemId; on: boolean }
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
