import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import './style.css';
import { lazy, StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ended } from '../core/queue.ts';
import type { Item } from '../core/types.ts';
import { Ask } from './asks.tsx';
import { Board } from './board.tsx';

// The floor brings the 3D library, so the other pages do not load it.
const FloorPage = lazy(() => import('./floor/Floor.tsx'));

import { ItemPage, ResultText } from './item.tsx';
import {
  Choice,
  Dialog,
  Guard,
  Link,
  ReasonForm,
  SettingsContext,
  useSend,
  useSettings,
} from './parts.tsx';
import { say, signOut, start, useNow, useView } from './state.ts';
import { personName, resultName, teamName, waitsFor, waitsSince } from './words.ts';

function usePath(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const read = () => setPath(location.pathname);
    addEventListener('popstate', read);
    return () => removeEventListener('popstate', read);
  }, []);
  return path;
}

function App() {
  const view = useView();
  const path = usePath();
  const asks = [...view.world.items.values()]
    .filter((item) => !ended(item) && waitsFor(item).length > 0)
    .sort((a, b) => waitsSince(a) - waitsSince(b));

  const item = /^\/items\/([^/]+)$/.exec(path)?.[1];
  const title =
    item ?? { '/': 'Needs you', '/board': 'Board', '/floor': 'Floor', '/outbox': 'Outbox' }[path];
  useEffect(() => {
    document.title = `${asks.length > 0 ? `(${asks.length}) ` : ''}${title ?? 'Relay'} · Relay`;
  }, [title, asks.length]);
  // A new page starts at its heading for a screen reader.
  const [shown, setShown] = useState(path);
  useEffect(() => {
    if (path === shown) return;
    setShown(path);
    document.querySelector<HTMLElement>('h1')?.focus();
  }, [path, shown]);
  // An answered card goes away with its button. The keyboard then continues at the heading.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs after each new entry
  useEffect(() => {
    if (document.activeElement === document.body && view.message) {
      document.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
    }
  }, [view.n]);

  if (view.link === 'signed_out') {
    return (
      <main className="narrow">
        <h1>Sign in to Relay</h1>
        <p>
          Open the link that the service printed in its window. It works one time. For a new link,
          run <code>npm run login</code> in the folder of Relay.
        </p>
      </main>
    );
  }
  if (!view.settings) {
    return (
      <main className="narrow">
        <h1>Relay</h1>
        <p role="status">
          {view.link === 'lost' ? 'The service does not answer. Trying again.' : 'Loading.'}
        </p>
      </main>
    );
  }
  return (
    <SettingsContext value={view.settings}>
      <Header path={path} count={asks.length} />
      {view.link === 'lost' && (
        <p role="alert" className="banner">
          The connection is lost. This page shows the last known state and tries again by itself.
        </p>
      )}
      <Stopped />
      {item ? (
        <ItemPage key={item} id={decodeURIComponent(item)} />
      ) : path === '/board' ? (
        <Board />
      ) : path === '/floor' ? (
        <Suspense fallback={<main className="narrow">Loading.</main>}>
          <FloorPage />
        </Suspense>
      ) : path === '/outbox' ? (
        <Outbox />
      ) : path === '/' ? (
        <NeedsYou asks={asks} />
      ) : (
        <main className="narrow">
          <h1 tabIndex={-1}>There is no such page</h1>
          <p>
            <Link to="/">Go to the start</Link>
          </p>
        </main>
      )}
      <Message />
    </SettingsContext>
  );
}

function Header({ path, count }: { path: string; count: number }) {
  const { operator, link } = useView();
  const [stopping, setStopping] = useState(false);
  const pages: [string, string][] = [
    ['/', 'Needs you'],
    ['/board', 'Board'],
    ['/floor', 'Floor'],
    ['/outbox', 'Outbox'],
  ];
  return (
    <header>
      <span className="logo">Relay</span>
      <nav aria-label="Main">
        {pages.map(([to, name]) => (
          <Link key={to} to={to} aria-current={path === to ? 'page' : undefined}>
            {name}
            {to === '/' && count > 0 && <span className="count">{count}</span>}
          </Link>
        ))}
      </nav>
      <span className="soft small">
        {operator === 'operator' ? 'You act' : `${operator} acts`} for <strong>all staff</strong>.{' '}
        {link === 'live' ? 'Live' : 'Not live'}
      </span>
      <button type="button" onClick={() => setStopping(true)}>
        Stop work
      </button>
      <button type="button" className="quiet" onClick={signOut}>
        Sign out
      </button>
      {stopping && <StopDialog onClose={() => setStopping(false)} />}
    </header>
  );
}

function StopDialog({ onClose }: { onClose: () => void }) {
  const settings = useSettings();
  const { busy, error, send } = useSend();
  const [scope, setScope] = useState('*');
  const all = scope === '*';
  return (
    <Dialog title="Stop work" onClose={onClose}>
      <p>
        No new work starts and nothing goes to another team. Agents that work now are ended. People
        can still save what they have.
      </p>
      <ReasonForm
        label="Why?"
        button="Stop work"
        busy={busy}
        onSend={async (reason) => {
          const sent = await send(
            { do: 'stop', team: all ? null : scope, reason },
            settings.company.admin,
            'Work is stopped.',
          );
          if (sent.ok) onClose();
        }}
      >
        <Choice
          label="Which teams?"
          value={scope}
          onText={setScope}
          options={[{ id: '*', name: 'All teams' }, ...settings.company.teams]}
        />
      </ReasonForm>
      {error}
    </Dialog>
  );
}

function Stopped() {
  const settings = useSettings();
  const { world } = useView();
  const { busy, error, send } = useSend();
  return [...world.stopped].map((scope) => (
    <div key={scope} className="banner between">
      <p>
        <strong>Work is stopped</strong> for{' '}
        {scope === '*' ? 'all teams' : teamName(settings, scope)}. No item moves.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          send(
            { do: 'start', team: scope === '*' ? null : scope },
            settings.company.admin,
            'Work starts again.',
          )
        }
      >
        Start again
      </button>
      {error}
    </div>
  ));
}

function NeedsYou({ asks }: { asks: Item[] }) {
  const now = useNow();
  const { world } = useView();
  return (
    <main className="narrow">
      <div>
        <h1 tabIndex={-1}>Needs you</h1>
        <p className="soft">
          {asks.length === 0
            ? 'Nothing waits for an answer.'
            : `${asks.length === 1 ? 'One item waits' : `${asks.length} items wait`} for your answer. The one that has waited longest is first.`}
        </p>
      </div>
      {asks.map((item) => (
        <Ask key={item.id} item={item} now={now} link />
      ))}
      {asks.length === 0 && (
        <p>
          <Link to="/board">
            {world.items.size === 0 ? 'Go to the board to start work' : 'See the work on the board'}
          </Link>
        </p>
      )}
    </main>
  );
}

function Outbox() {
  const settings = useSettings();
  const { world } = useView();
  const messages = [...world.items.values()].flatMap((item) =>
    item.approvals
      .filter((one) =>
        item.stages.some((stage) => stage.gate?.outbox && stage.gate.result === one.result),
      )
      .map((approval) => ({ item, approval })),
  );
  messages.sort((a, b) => b.approval.at - a.approval.at);
  return (
    <main className="narrow">
      <div>
        <h1 tabIndex={-1}>Outbox</h1>
        <p className="soft">
          Approved messages to customers. Relay is a demonstration and sends nothing.
        </p>
      </div>
      {messages.length === 0 && <p>No message is approved yet.</p>}
      {messages.map(({ item, approval }) => (
        <article key={`${item.id} ${approval.version}`} className="card stack">
          <p className="soft small">Approved by {personName(settings, approval.by.id)}. Not sent</p>
          <h2>
            {resultName(approval.result)} for {item.title}
          </h2>
          <blockquote>
            <ResultText item={item.id} name={approval.result} version={approval.version} />
          </blockquote>
          <p className="small">
            <Link to={`/items/${item.id}`}>{item.id}</Link>
          </p>
        </article>
      ))}
    </main>
  );
}

function Message() {
  const { message } = useView();
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => say(''), 6000);
    return () => clearTimeout(timer);
  }, [message]);
  return (
    <div role="status" className={message ? 'message' : ''}>
      {message}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Guard>
      <App />
    </Guard>
  </StrictMode>,
);
start();
