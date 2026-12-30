/** The database refuses a change of the log. The one exception blanks the texts of an entry. */
export const SCHEMA = `
create table if not exists log (
  n integer primary key autoincrement,
  item text,
  at integer not null,
  actor text not null,
  team text,
  stage text,
  claim integer,
  kind text not null,
  text text not null,
  data text not null,
  request text,
  version integer not null default 1,
  blanked integer not null default 0
);
create index if not exists log_item on log (item, n);
create trigger if not exists log_no_delete before delete on log
begin select raise(abort, 'The log keeps each entry'); end;
create trigger if not exists log_no_change before update on log
when not (
  old.blanked = 0 and new.blanked = 1 and new.n = old.n and new.item is old.item
  and new.at = old.at and new.actor = old.actor and new.team is old.team
  and new.stage is old.stage and new.claim is old.claim and new.kind = old.kind
  and new.request is old.request and new.version = old.version
)
begin select raise(abort, 'An entry of the log does not change'); end;

create table if not exists items (
  id text primary key,
  number integer not null,
  ended integer not null,
  state text not null
);
create index if not exists items_ended on items (ended);
create table if not exists stopped (scope text primary key);
create table if not exists step_reports (
  item text not null,
  claim integer not null,
  at integer not null,
  primary key (item, claim)
);
create table if not exists requests (
  id text not null,
  actor text not null,
  hash text not null,
  item text,
  n integer not null,
  primary key (id, actor)
);
create table if not exists keys (
  hash text primary key,
  kind text not null,
  agent text,
  item text,
  claim integer,
  ends integer not null
);
`;
