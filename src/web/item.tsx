import { useEffect, useState } from 'react';
import { checkPasses, isApproved, latest } from '../core/decide.ts';
import {
  afterOf,
  ended,
  followers,
  isOpen,
  nextFor,
  openPlaces,
  type Place,
  placesOf,
  queueOf,
  teamOf,
  upstream,
} from '../core/queue.ts';
import type { HandoffNote, Item, StepStatus } from '../core/types.ts';
import type { Entry } from '../store/store.ts';
import { Ask, useResult } from './asks.tsx';
import {
  Choice,
  Dialog,
  Field,
  Link,
  Mark,
  ReasonForm,
  submit,
  Text,
  useDraft,
  useSend,
  useSettings,
} from './parts.tsx';
import { blank, getItem, getLog, useNow, useView } from './state.ts';
import {
  actorName,
  dateOf,
  KIND,
  personName,
  resultName,
  stateLine,
  stepLine,
  teamName,
  timeOf,
  waitsFor,
  workersOf,
} from './words.ts';

export function ItemPage({ id }: { id: string }) {
  const settings = useSettings();
  const { world } = useView();
  const now = useNow();
  const live = world.items.get(id);
  // The page keeps only the newest ended items, so an older one comes from the service.
  const [old, setOld] = useState<Item | null | undefined>();
  useEffect(() => {
    if (!live) getItem(id).then(setOld);
  }, [id, live]);
  const item = live ?? old;
  if (!item) {
    return (
      <main>
        <h1 tabIndex={-1}>{id}</h1>
        <p>{old === null ? 'There is no such item.' : 'The item is loading.'}</p>
        <p>
          <Link to="/board">Go to the board</Link>
        </p>
      </main>
    );
  }
  const attention = waitsFor(item).length > 0;
  return (
    <main>
      <div>
        <p className="soft small">
          <Link to="/board">Board</Link> / <span className="id">{item.id}</span>
        </p>
        <h1 tabIndex={-1}>{item.title}</h1>
        <p className={attention ? 'attention' : 'soft'}>{stateLine(settings, item, now)}</p>
      </div>
      <RouteMap item={item} />
      <div className="split">
        <div className="stack wideGap">
          <Ask item={item} now={now} />
          {!ended(item) &&
            openPlaces(item).map((place) => (
              <StepCard key={`${place.stage.id} ${place.step.claim}`} place={place} now={now} />
            ))}
          <Log item={item} />
        </div>
        <aside aria-label="Details" className="stack wideGap">
          <section className="card stack">
            <h2>Outcome</h2>
            <Text>{item.outcome}</Text>
          </section>
          <DoneChecks item={item} />
          <Results item={item} />
          <Facts item={item} />
          {!ended(item) && <OwnerActions item={item} />}
        </aside>
      </div>
    </main>
  );
}

const STEP: Record<StepStatus, string> = {
  not_started: 'Later',
  queued: 'In the queue',
  in_work: 'In work',
  waiting: 'Waiting',
  done: 'Done',
  dropped: 'Left out',
};

/**
 * The route from left to right. Stages in the same column start at the same time. A stage that waits
 * for two stages stands to the right of both.
 */
function RouteMap({ item }: { item: Item }) {
  const settings = useSettings();
  const column = new Map<string, number>();
  item.stages.forEach((stage, index) => {
    if (stage.parent !== undefined) return;
    const before = afterOf(item.stages, index).map((id) => column.get(id) ?? 0);
    column.set(stage.id, 1 + Math.max(0, ...before));
  });
  const nameOf = (id: string) => item.stages.find((one) => one.id === id)?.name ?? id;
  return (
    <ol aria-label="Route" className="route">
      {placesOf(item).map(({ stage, step }, index) => {
        if (stage.parent !== undefined) return null;
        const open = isOpen(step);
        const before = afterOf(item.stages, index);
        const subtasks = placesOf(item).filter((one) => one.stage.parent === stage.id);
        return (
          <li
            key={stage.id}
            className={step.status === 'done' ? 'done' : open ? 'here' : ''}
            aria-current={open ? 'step' : undefined}
            style={{ '--column': column.get(stage.id) } as React.CSSProperties}
          >
            {teamName(settings, stage.team)}
            <span>
              {stage.name}. {STEP[step.status]}
            </span>
            {before.length > 1 && step.status === 'not_started' && (
              <span>Starts after {before.map(nameOf).join(' and ')}</span>
            )}
            {subtasks.map((one) => (
              <span key={one.stage.id} className="subtask">
                Subtask for {teamName(settings, one.stage.team)}: {one.stage.name}.{' '}
                {STEP[one.step.status]}
              </span>
            ))}
          </li>
        );
      })}
    </ol>
  );
}

function StepCard({ place, now }: { place: Place; now: number }) {
  const settings = useSettings();
  const { step, stage } = place;
  if (step.status === 'queued') return <Queued place={place} />;
  if (step.status === 'in_work') return <InWork place={place} />;
  if (step.waiting?.on !== 'subtask') return null;
  return (
    <section className="card stack">
      <h2>{stage.name}</h2>
      <p>{stepLine(settings, place, now)}. This stage continues when the subtask is done.</p>
    </section>
  );
}

const Note = ({ from, note }: { from: string; note: HandoffNote }) => (
  <blockquote className="stack tight">
    <p className="soft small">From {from}</p>
    <p>
      <strong>Done:</strong> {note.done}
    </p>
    <p>
      <strong>Next:</strong> {note.next}
    </p>
    {note.watch && (
      <p>
        <strong>Watch for:</strong> {note.watch}
      </p>
    )}
  </blockquote>
);

function Queued({ place }: { place: Place }) {
  const settings = useSettings();
  const { world } = useView();
  const { busy, error, send } = useSend();
  const { item, stage, step } = place;
  const team = stage.team;
  const name = teamName(settings, team);
  const lead = teamOf(settings, team)!.lead;
  const queue = queueOf(world, team);
  const same = (one: Place) => one.item.id === item.id && one.stage.id === stage.id;
  const position = queue.findIndex(same) + 1;
  const next = nextFor(world, settings, team);
  const first = 'place' in next && same(next.place);
  const agents = settings.company.agents.filter((one) => one.team === team);
  const why =
    'place' in next
      ? `${next.place.item.id} is before this item.`
      : {
          stopped: 'Work is stopped.',
          limit: `${name} is at its limit of open work.`,
          held: 'The queue of the next team is too long, so this team starts nothing new.',
          empty: '',
        }[next.none];
  const asker = item.stages.find((one) => one.id === stage.parent);
  const notes = placesOf(item).filter(
    (one) => (stage.after ?? []).includes(one.stage.id) && one.step.note,
  );
  const ids = [...new Set(queue.map((one) => one.item.id))];
  return (
    <section className="card stack">
      <h2>{stage.name}</h2>
      {asker && (
        <p>
          A subtask for {teamName(settings, asker.team)}, who work on “{asker.name}”. They need:{' '}
          {stage.outcome}
        </p>
      )}
      <p>
        Place {position} of {queue.length} in the queue of {name}. {!first && why}
      </p>
      {notes.map((one) => (
        <Note key={one.stage.id} from={one.stage.name} note={one.step.note!} />
      ))}
      {first && (
        <div className="row">
          {workersOf(settings, stage).map((person) => (
            <button
              type="button"
              key={person}
              className="main"
              disabled={busy}
              onClick={() =>
                send(
                  { do: 'claim', item: item.id, stage: stage.id },
                  person,
                  `${personName(settings, person)} works on ${item.id}.`,
                )
              }
            >
              Start as {personName(settings, person)}
            </button>
          ))}
        </div>
      )}
      {agents.length > 0 && (
        <p className="soft small">
          {agents.map((one) => one.name).join(' or ')} can also take it when it runs.
        </p>
      )}
      <div className="row">
        {position > 1 && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              send(
                { do: 'reorder', team, items: [item.id, ...ids.filter((id) => id !== item.id)] },
                lead,
                `${item.id} is first in the queue.`,
              )
            }
          >
            Move to the front as {personName(settings, lead)}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            send(
              { do: 'expedite', item: item.id, stage: stage.id, on: !step.expedite },
              lead,
              step.expedite ? 'It has its usual place again.' : 'It is the expedite item.',
            )
          }
        >
          {step.expedite ? 'End expedite' : 'Expedite'} as {personName(settings, lead)}
        </button>
      </div>
      {asker && <DropSubtask place={place} />}
      {error}
    </section>
  );
}

function DropSubtask({ place }: { place: Place }) {
  const settings = useSettings();
  const { busy, error, send } = useSend();
  const { item, stage } = place;
  return (
    <details>
      <summary>This subtask is not necessary any more</summary>
      <ReasonForm
        label="Why?"
        button={`Drop it as ${personName(settings, item.owner)}`}
        busy={busy}
        onSend={(reason) =>
          send(
            { do: 'drop_subtask', item: item.id, stage: stage.id, reason },
            item.owner,
            'The subtask is dropped.',
          )
        }
      />
      {error}
    </details>
  );
}

function InWork({ place }: { place: Place }) {
  const settings = useSettings();
  const { item, stage, step } = place;
  const { busy, error, send } = useSend(item.results.length);
  const holder = step.holder!;
  const lead = teamOf(settings, stage.team)!.lead;
  const { claim } = step;
  const [done, setDone] = useDraft(`done ${item.id} ${claim}`);
  const [next, setNext] = useDraft(`next ${item.id} ${claim}`);
  const [watch, setWatch] = useDraft(`watch ${item.id} ${claim}`);
  const after = followers(item, stage.id);
  const teams = [...new Set(after.map((one) => teamName(settings, one.team)))].join(' and ');
  const asker = item.stages.find((one) => one.id === stage.parent);
  const subtasks = placesOf(item).filter((one) => one.stage.parent === stage.id);
  const openSubtasks = subtasks.filter((one) => isOpen(one.step));

  if (holder.kind !== 'person') {
    return (
      <section className="card stack">
        <h2>{stage.name}</h2>
        <p>{actorName(settings, holder)} works on this step. The log shows what it does.</p>
        <details>
          <summary>Take the item back</summary>
          <ReasonForm
            label="Why?"
            button={`Take it back as ${personName(settings, lead)}`}
            busy={busy}
            onSend={(reason) =>
              send(
                { do: 'take_back', item: item.id, stage: stage.id, reason },
                lead,
                `${item.id} is in the queue.`,
              )
            }
          />
        </details>
        {error}
      </section>
    );
  }

  const gate = stage.gate;
  const newest = gate && latest(item, gate.result);
  const toApprove = gate && newest && !isApproved(item, gate.result);
  const heading = asker
    ? `Finish the subtask for ${teamName(settings, asker.team)}`
    : after.length > 0
      ? `Hand off to ${teams}`
      : 'Finish this stage';
  return (
    <section className="card stack">
      <h2>
        {stage.name}, by {actorName(settings, holder)}
      </h2>
      {asker && (
        <p>
          A subtask for {teamName(settings, asker.team)}. They need: {stage.outcome}
        </p>
      )}
      {stage.makes.map((name) => (
        <ResultForm key={name} place={place} name={name} />
      ))}
      {subtasks.length > 0 && (
        <div className="stack tight">
          <h3>Subtasks</h3>
          <ul className="plain stack tight">
            {subtasks.map((one) => (
              <li key={one.stage.id}>
                {one.stage.name}, {teamName(settings, one.stage.team)}. {STEP[one.step.status]}
                {one.step.note && <Note from={one.stage.name} note={one.step.note} />}
              </li>
            ))}
          </ul>
        </div>
      )}
      {toApprove && (
        <div className="stack tight">
          <p>
            {personName(settings, gate.approver)} must approve version {newest.version} before this
            goes on.
          </p>
          <div>
            <button
              type="button"
              className="main"
              disabled={busy}
              onClick={() =>
                send(
                  { do: 'request_approval', item: item.id, claim },
                  holder.id,
                  `${personName(settings, gate.approver)} is asked for approval.`,
                )
              }
            >
              Ask {personName(settings, gate.approver)} for approval
            </button>
          </div>
        </div>
      )}
      <form
        className="stack"
        onSubmit={submit(() =>
          send(
            { do: 'hand_off', item: item.id, claim, note: { done, next, watch } },
            holder.id,
            `${stage.name} is done.`,
          ),
        )}
      >
        <h3>{heading}</h3>
        {openSubtasks.length > 0 && (
          <p className="soft small">
            The handoff is possible when{' '}
            {openSubtasks.length === 1 ? 'the subtask' : 'each subtask'} is done or dropped.
          </p>
        )}
        <Field label="What was done?" value={done} onText={setDone} lines={2} />
        <Field
          label={
            after.length > 0 || asker
              ? 'What does the next team do?'
              : 'What does the accepter check?'
          }
          value={next}
          onText={setNext}
          lines={2}
        />
        <Field label="Watch for (optional)" value={watch} onText={setWatch} />
        <div>
          <button type="submit" className={toApprove ? '' : 'main'} disabled={busy}>
            Hand off
          </button>
        </div>
      </form>
      {error}
      <OtherActions place={place} holder={holder.id} />
    </section>
  );
}

function ResultForm({ place, name }: { place: Place; name: string }) {
  const { busy, error, send } = useSend();
  const { item, step } = place;
  const newest = latest(item, name);
  const saved = useResult(item.id, name, newest?.version);
  const [draft, setDraft] = useDraft(`result ${item.id} ${name}`);
  const [editing, setEditing] = useState(false);
  const what = resultName(name);
  if (newest && !editing && !draft) {
    return (
      <div className="stack tight">
        <h3>
          {what}, version {newest.version}
        </h3>
        <blockquote>
          <Text>{saved ?? 'The text is loading.'}</Text>
        </blockquote>
        <div>
          <button
            type="button"
            disabled={saved === null}
            onClick={() => {
              setDraft(saved!);
              setEditing(true);
            }}
          >
            Write a new version
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="stack tight"
      onSubmit={submit(async () => {
        const sent = await send(
          { do: 'add_result', item: item.id, claim: step.claim, name, text: draft },
          step.holder!.id,
          `${what} is saved.`,
        );
        if (!sent.ok) return;
        setDraft('');
        setEditing(false);
      })}
    >
      <Field label={what} value={draft} onText={setDraft} lines={6} />
      <div>
        <button type="submit" disabled={busy}>
          Save version {(newest?.version ?? 0) + 1}
        </button>
      </div>
      {error}
    </form>
  );
}

function OtherActions({ place, holder }: { place: Place; holder: string }) {
  const settings = useSettings();
  const { busy, error, send } = useSend();
  const { item, stage, step } = place;
  const { claim } = step;
  const before = upstream(item.stages, stage.id);
  const earlier = item.stages.filter((one) => before.has(one.id) && one.parent === undefined);
  const main = stage.parent === undefined;
  const others = settings.company.teams.filter((team) => team.id !== stage.team);
  const [kind, setKind] = useState('note');
  const [target, setTarget] = useState(earlier.at(-1)?.id ?? '');
  const [team, setTeam] = useState(others[0]!.id);
  const [to, setTo] = useState(teamOf(settings, stage.team)!.lead);
  const [outcome, setOutcome] = useState('');
  const [wait, setWait] = useState(false);
  const kinds = [
    { id: 'note', name: 'Write a note' },
    { id: 'ask', name: 'Ask a person' },
    ...(main ? [{ id: 'subtask', name: 'Give another team a subtask' }] : []),
    ...(main && earlier.length > 0
      ? [{ id: 'send_back', name: 'Send back to an earlier stage' }]
      : []),
    { id: 'release', name: 'Put it back in the queue' },
  ];
  const labels: Record<string, string> = {
    note: 'Note',
    ask: 'Question',
    subtask: 'What do you need?',
    send_back: 'What must change?',
    release: 'Why?',
  };
  const act = (text: string) => {
    const base = { item: item.id, claim };
    if (kind === 'note') return send({ do: 'note', ...base, text }, holder, 'The note is saved.');
    if (kind === 'ask') {
      return send(
        { do: 'ask', ...base, text, options: [], recommended: null, to },
        holder,
        `${personName(settings, to)} is asked.`,
      );
    }
    if (kind === 'subtask') {
      return send(
        { do: 'subtask', ...base, team, title: text, outcome, wait },
        holder,
        `${teamName(settings, team)} has a subtask.`,
      );
    }
    if (kind === 'send_back') {
      const reason = text;
      return send({ do: 'send_back', ...base, stage: target, reason }, holder, 'It is sent back.');
    }
    return send({ do: 'release', ...base, reason: text }, holder, `${item.id} is in the queue.`);
  };
  return (
    <details>
      <summary>Other actions</summary>
      <div className="stack">
        <Choice label="Action" value={kind} onText={setKind} options={kinds} />
        <ReasonForm key={kind} label={labels[kind]!} button="Send" busy={busy} onSend={act}>
          {kind === 'send_back' && (
            <>
              <Choice
                label="To which stage?"
                value={target}
                onText={setTarget}
                options={earlier.map((one) => ({ id: one.id, name: one.name }))}
              />
              <p className="soft small">
                The stages that follow that stage start again. Work at the same time that does not
                follow it continues.
              </p>
            </>
          )}
          {kind === 'ask' && (
            <Choice label="Person" value={to} onText={setTo} options={settings.company.people} />
          )}
          {kind === 'subtask' && (
            <>
              <Choice label="Team" value={team} onText={setTeam} options={others} />
              <Field
                label="Outcome"
                hint="What do you have when it is done?"
                value={outcome}
                onText={setOutcome}
              />
              <label className="check">
                <input type="checkbox" checked={wait} onChange={() => setWait(!wait)} />
                <span>Stop my work until it is done</span>
              </label>
              <p className="soft small">
                Without the check mark you continue with your work. You cannot hand off before the
                subtask is done.
              </p>
            </>
          )}
        </ReasonForm>
        {error}
      </div>
    </details>
  );
}

function DoneChecks({ item }: { item: Item }) {
  const settings = useSettings();
  return (
    <section className="card stack">
      <h2>Done means</h2>
      <ul className="plain stack">
        {item.doneChecks.map((check) => {
          const { by } = check;
          const yes = checkPasses(item, check, item.status === 'accepted' ? [check.id] : []);
          const gate =
            by !== 'person' && 'approved' in by
              ? item.stages.find((stage) => stage.gate?.result === by.approved)?.gate
              : undefined;
          const who =
            by === 'person'
              ? `${personName(settings, item.accepter)} checks at the end`
              : gate
                ? `${personName(settings, gate.approver)} approves`
                : 'A rule checks this';
          return (
            <li key={check.id}>
              {check.text}
              <span className="small soft block">
                {who}. {yes ? 'Done' : 'Not yet'}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Results({ item }: { item: Item }) {
  const settings = useSettings();
  const [open, setOpen] = useState<{ name: string; version: number } | null>(null);
  const names = [...new Set(item.results.map((one) => one.name))];
  return (
    <section className="card stack">
      <h2>Results</h2>
      {names.length === 0 && <p className="soft">None yet</p>}
      {names.map((name) => (
        <div key={name}>
          <strong>{resultName(name)}</strong>
          <ul className="plain">
            {item.results
              .filter((one) => one.name === name)
              .toReversed()
              .map((one) => (
                <li key={one.version} className="small soft">
                  <button type="button" className="link" onClick={() => setOpen(one)}>
                    Version {one.version}
                  </button>
                  {` by ${actorName(settings, one.by)}`}
                  {item.approvals.some((a) => a.result === name && a.version === one.version) &&
                    ', approved'}
                </li>
              ))}
          </ul>
        </div>
      ))}
      {open && (
        <Dialog
          title={`${resultName(open.name)}, version ${open.version}`}
          onClose={() => setOpen(null)}
        >
          <ResultText item={item.id} {...open} />
        </Dialog>
      )}
    </section>
  );
}

export function ResultText(props: { item: string; name: string; version: number }) {
  const text = useResult(props.item, props.name, props.version);
  return <Text>{text ?? 'The text is loading.'}</Text>;
}

function Facts({ item }: { item: Item }) {
  const settings = useSettings();
  const facts: [string, React.ReactNode][] = [
    ['Owner', personName(settings, item.owner)],
    ['Accepts the result', personName(settings, item.accepter)],
    ['Due', item.due ? dateOf(item.due) : 'No date'],
    ['Sent back', item.sendBacks === 1 ? 'Once' : `${item.sendBacks} times`],
  ];
  if (item.subtasks > 0) facts.push(['Subtasks', String(item.subtasks)]);
  return (
    <section className="card">
      <h2 className="hidden">Facts</h2>
      <dl>
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function OwnerActions({ item }: { item: Item }) {
  const settings = useSettings();
  const { busy, error, send } = useSend();
  const { owner } = item;
  const [title, setTitle] = useState(item.title);
  const [due, setDue] = useState(item.due ?? '');
  // Only a stage that has not started can leave the route.
  const later = placesOf(item)
    .filter((one) => one.step.status === 'not_started' && one.stage.parent === undefined)
    .map((one) => one.stage);
  const [keep, setKeep] = useState(() => new Set(later.map((stage) => stage.id)));
  return (
    <section className="card stack">
      <h2>Change this item</h2>
      <details>
        <summary>Title and due date</summary>
        <form
          className="stack"
          onSubmit={submit(() =>
            send(
              { do: 'amend', item: item.id, change: { title, due: due || null } },
              owner,
              'The item is changed.',
            ),
          )}
        >
          <Field label="Title" value={title} onText={setTitle} />
          <Field label="Due" type="date" value={due} onText={setDue} />
          <div>
            <button type="submit" disabled={busy}>
              Save as {personName(settings, owner)}
            </button>
          </div>
        </form>
      </details>
      {later.length > 0 && item.status !== 'ready' && (
        <details>
          <summary>Skip a later stage</summary>
          <ReasonForm
            label="Why?"
            button={`Change the route as ${personName(settings, owner)}`}
            busy={busy}
            onSend={(reason) =>
              send(
                {
                  do: 'reroute',
                  item: item.id,
                  stages: later.map((stage) => stage.id).filter((id) => keep.has(id)),
                  reason,
                },
                owner,
                'The route is changed.',
              )
            }
          >
            <fieldset>
              <legend>Stages to keep</legend>
              {later.map((stage) => (
                <label key={stage.id} className="check">
                  <input
                    type="checkbox"
                    checked={keep.has(stage.id)}
                    disabled={stage.gate !== undefined}
                    onChange={() => {
                      const next = new Set(keep);
                      if (!next.delete(stage.id)) next.add(stage.id);
                      setKeep(next);
                    }}
                  />
                  <span>
                    {stage.name}
                    {stage.gate && ' (has a gate, stays)'}
                  </span>
                </label>
              ))}
            </fieldset>
          </ReasonForm>
        </details>
      )}
      <details>
        <summary>Cancel the item</summary>
        <ReasonForm
          label="Why?"
          button={`Cancel it as ${personName(settings, owner)}`}
          busy={busy}
          onSend={(reason) =>
            send({ do: 'cancel', item: item.id, reason }, owner, `${item.id} is cancelled.`)
          }
        />
      </details>
      {error}
    </section>
  );
}

function Log({ item }: { item: Item }) {
  const settings = useSettings();
  const { entries, link, n } = useView();
  const { busy, error, run, send } = useSend();
  const [first, setFirst] = useState<Entry[] | null>(null);
  const [text, setText] = useState('');
  const [cleaning, setCleaning] = useState(false);
  const [chosen, setChosen] = useState<Entry | null>(null);
  const { admin } = settings.company;
  // After a break or a blanked entry the page has no complete list, so it loads the log again.
  const whole = entries.length === 0 ? n : 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the last two say when to load again
  useEffect(() => {
    getLog(item.id).then((got) => got && setFirst(got));
  }, [item.id, link, whole]);
  const last = first?.at(-1)?.n ?? 0;
  const all = [
    ...(first ?? []),
    ...entries.filter((entry) => entry.item === item.id && entry.n > last),
  ];
  return (
    <section className="card stack" aria-label="Log">
      <div className="between">
        <h2>Log</h2>
        <button
          type="button"
          className="quiet small"
          aria-pressed={cleaning}
          onClick={() => setCleaning(!cleaning)}
        >
          Remove words
        </button>
      </div>
      {cleaning && (
        <p className="small soft">
          Choose an entry with something private in it, for example a password. The entry stays and
          its words go for good. The log says who did it. Later entries can have the same words.
        </p>
      )}
      <form
        className="stack tight"
        onSubmit={submit(async () => {
          const sent = await send(
            { do: 'comment', item: item.id, text },
            item.owner,
            'The comment is in the log.',
          );
          if (sent.ok) setText('');
        })}
      >
        <Field
          label={`Comment as ${personName(settings, item.owner)}`}
          value={text}
          onText={setText}
          lines={2}
        />
        <div>
          <button type="submit" disabled={busy}>
            Add comment
          </button>
        </div>
        {error}
      </form>
      <ol className="log" reversed>
        {all.toReversed().map((entry) => (
          <li key={entry.n}>
            <Mark kind={entry.actor.kind} />
            <div>
              <div className="between">
                <strong>{KIND[entry.kind]}</strong>
                <time className="small soft" dateTime={new Date(entry.at).toISOString()}>
                  {timeOf(entry.at)}
                </time>
              </div>
              <span className="small soft">
                {actorName(settings, entry.actor)}
                {entry.team && entry.actor.kind !== 'rule' && `, ${teamName(settings, entry.team)}`}
              </span>
              <Text>{entry.text}</Text>
              {cleaning && !entry.blanked && entry.kind !== 'blanked' && (
                <button type="button" className="quiet small" onClick={() => setChosen(entry)}>
                  Remove the words of entry {entry.n}
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {chosen && (
        <Dialog title={`Remove the words of entry ${chosen.n}`} onClose={() => setChosen(null)}>
          <Text>{chosen.text}</Text>
          <p>This cannot be undone.</p>
          <ReasonForm
            label="Why? Do not repeat the private words."
            button={`Remove them as ${personName(settings, admin)}`}
            busy={busy}
            onSend={async (reason) => {
              const sent = await run(
                () => blank(chosen.n, admin, reason),
                'The words are removed.',
              );
              if (sent.ok) setChosen(null);
            }}
          />
          {error}
        </Dialog>
      )}
    </section>
  );
}
