import { useState } from 'react';
import {
  ended,
  inTeam,
  nextFor,
  openPlaces,
  type Place,
  placesOf,
  queueOf,
  seatsOf,
} from '../core/queue.ts';
import type { Item, Team } from '../core/types.ts';
import {
  Choice,
  Dialog,
  Field,
  go,
  Link,
  Mark,
  submit,
  useDraft,
  useSend,
  useSettings,
  Who,
} from './parts.tsx';
import { useNow, useView } from './state.ts';
import { dateOf, personName, stepLine, teamName, waited } from './words.ts';

export function Board() {
  const settings = useSettings();
  const { world } = useView();
  const now = useNow();
  const [adding, setAdding] = useState(false);
  const all = [...world.items.values()];
  const open = all.filter((item) => !ended(item));
  const ready = open.filter((item) => item.status === 'ready');
  const done = all.filter(ended).sort((a, b) => b.endedAt! - a.endedAt!);
  const oldest = open
    .flatMap(placesOf)
    .filter((place) => place.step.status === 'queued')
    .sort((a, b) => a.step.queuedAt - b.step.queuedAt)[0];
  return (
    <main className="wide">
      <div className="between">
        <div>
          <h1 tabIndex={-1}>Board</h1>
          <p className="soft">
            {oldest
              ? `The longest wait in a queue is ${waited(now - oldest.step.queuedAt)}, for ${oldest.item.id}.`
              : 'No item waits in a queue.'}
          </p>
        </div>
        <div className="row">
          <span className="who small">
            <Mark kind="person" /> Person
          </span>
          <span className="who small">
            <Mark kind="agent" /> Agent
          </span>
          <button type="button" className="main" onClick={() => setAdding(true)}>
            New work
          </button>
        </div>
      </div>
      {open.length === 0 && (
        <section className="card stack">
          <h2>No work is open</h2>
          <p>Choose “New work” to start an item. It begins in the queue of the product team.</p>
        </section>
      )}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard must be able to scroll here */}
      <section className="scroll" aria-label="Teams" tabIndex={0}>
        <div className="columns">
          {settings.company.teams.map((team) => (
            <Column key={team.id} team={team} now={now} />
          ))}
        </div>
      </section>
      {ready.length > 0 && <Row title="Ready to accept" items={ready} />}
      {done.length > 0 && <Row title="Ended" items={done.slice(0, 12)} />}
      {adding && <NewItem onClose={() => setAdding(false)} />}
    </main>
  );
}

const NONE: Record<string, string> = {
  stopped: 'Stopped',
  limit: 'At its limit',
  held: 'Held. The next team has a long queue',
};

function Column({ team, now }: { team: Team; now: number }) {
  const settings = useSettings();
  const { world } = useView();
  const here = inTeam(world, team.id);
  const queue = queueOf(world, team.id);
  const oldest = Math.min(...queue.map((place) => place.step.queuedAt));
  const next = nextFor(world, settings, team.id);
  const why = 'none' in next ? NONE[next.none] : undefined;
  return (
    <section aria-label={team.name} className="column">
      <div>
        <h2>{team.name}</h2>
        <p className="small soft">
          {seatsOf(world, team.id).inWork} of {team.inWork} in work
        </p>
        <p className="small soft">
          {queue.length > 0 ? `Oldest in queue: ${waited(now - oldest)}` : 'Queue is empty'}
        </p>
        {why && queue.length > 0 && <p className="small attention">{why}</p>}
      </div>
      <Group
        title="In work"
        places={here.filter((one) => one.step.status === 'in_work')}
        now={now}
      />
      <Group
        title="Waiting"
        places={here.filter((one) => one.step.status === 'waiting')}
        now={now}
      />
      <Group title="Queue, next first" places={queue} now={now} />
    </section>
  );
}

function Group({ title, places, now }: { title: string; places: Place[]; now: number }) {
  return (
    <div className="stack tight">
      <h3>{title}</h3>
      {places.length === 0 ? (
        <p className="small soft">None</p>
      ) : (
        <ul className="plain stack tight">
          {places.map((place) => (
            <li key={`${place.item.id} ${place.stage.id}`} className="tile">
              <Link to={`/items/${place.item.id}`}>{place.item.title}</Link>
              <span className="id">{place.item.id}</span>
              <Line place={place} now={now} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Line({ place, now }: { place: Place; now: number }) {
  const settings = useSettings();
  const { item, stage, step } = place;
  // Other teams can have the same item at the same time. The tile says so, because a team that sees
  // only its own column would not know.
  const others = openPlaces(item).filter((one) => one.stage.team !== stage.team);
  const also = others.length > 0 && (
    <span className="small soft">
      Also with {[...new Set(others.map((one) => teamName(settings, one.stage.team)))].join(', ')}
    </span>
  );
  const subtask = stage.parent !== undefined && (
    <span className="small soft">Subtask: {stage.name}</span>
  );
  if (step.status === 'in_work') {
    return (
      <>
        {subtask}
        <span className="small soft">
          <Who actor={step.holder!} />, {waited(now - step.claimedAt!)}
        </span>
        {also}
      </>
    );
  }
  const { waiting } = step;
  if (waiting?.on === 'subtask') {
    return (
      <>
        <span className="small soft">{stepLine(settings, place, now)}</span>
        {also}
      </>
    );
  }
  if (waiting) {
    const who = waiting.on === 'question' ? waiting.question.to[0]! : waiting.approver;
    const name = personName(settings, who);
    const what = waiting.on === 'question' ? `Question to ${name}` : `Approval from ${name}`;
    return (
      <>
        {subtask}
        <span className="small attention">
          {what}, {waited(now - waiting.since)}
        </span>
        {also}
      </>
    );
  }
  return (
    <>
      {subtask}
      {step.expedite && <strong className="small attention">Expedite</strong>}
      {item.sendBacks > 0 && (
        <span className="small attention">
          Sent back {item.sendBacks === 1 ? 'once' : `${item.sendBacks} times`}
        </span>
      )}
      <span className="small soft">
        Waited {waited(now - step.queuedAt)}
        {item.due && `, due ${dateOf(item.due)}`}
      </span>
      {also}
    </>
  );
}

const Row = ({ title, items }: { title: string; items: Item[] }) => {
  const settings = useSettings();
  return (
    <section className="card stack">
      <h2>{title}</h2>
      <ul className="plain stack tight">
        {items.map((item) => (
          <li key={item.id} className="between">
            <span>
              <Link to={`/items/${item.id}`}>{item.title}</Link>{' '}
              <span className="id">{item.id}</span>
            </span>
            <span className="soft small">
              {item.status === 'ready'
                ? `${personName(settings, item.accepter)} accepts it next`
                : item.status}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
};

function NewItem({ onClose }: { onClose: () => void }) {
  const settings = useSettings();
  const { busy, error, send } = useSend();
  const [title, setTitle] = useDraft('new title');
  const [outcome, setOutcome] = useDraft('new outcome');
  const [due, setDue] = useState('');
  const [type, setType] = useState(settings.routes[0]!.type);
  const [owner, setOwner] = useState(settings.company.admin);
  const create = async () => {
    const sent = await send(
      { do: 'create', type, title, outcome, owner, due: due || null },
      owner,
      'The item is made.',
    );
    if (!sent.ok) return;
    setTitle('');
    setOutcome('');
    onClose();
    go(`/items/${sent.item}`);
  };
  return (
    <Dialog title="New work" onClose={onClose}>
      <form className="stack" onSubmit={submit(create)}>
        {settings.routes.length > 1 && (
          <Choice
            label="Type"
            value={type}
            onText={setType}
            options={settings.routes.map((route) => ({ id: route.type, name: route.name }))}
          />
        )}
        <Field label="Title" value={title} onText={setTitle} />
        <Field
          label="Outcome"
          hint="What is true when this work is done?"
          value={outcome}
          onText={setOutcome}
          lines={3}
        />
        <Choice
          label="Owner"
          value={owner}
          onText={setOwner}
          options={settings.company.people.map((one) => ({ id: one.id, name: one.name }))}
        />
        <Field label="Due (optional)" type="date" value={due} onText={setDue} />
        {error}
        <div>
          <button type="submit" className="main" disabled={busy}>
            Create
          </button>
        </div>
      </form>
    </Dialog>
  );
}
