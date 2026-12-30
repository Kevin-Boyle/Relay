import {
  Component,
  type ComponentProps,
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type { Actor, Settings } from '../core/types.ts';
import type { Order } from '../store/store.ts';
import { command, type Sent, say } from './state.ts';
import { actorName } from './words.ts';

export const SettingsContext = createContext<Settings | null>(null);
export const useSettings = (): Settings => useContext(SettingsContext)!;

// --- Addresses ---------------------------------------------------------------------------------------

export function go(path: string) {
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
  scrollTo(0, 0);
}

export function Link({ to, ...rest }: { to: string } & ComponentProps<'a'>) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        go(to);
      }}
    />
  );
}

/** Without this, an error in one part leaves an empty page. */
export class Guard extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main className="narrow">
        <h1>This page has an error</h1>
        <p>Your work is safe in the log. Load the page again to continue.</p>
        <div>
          <button type="button" onClick={() => location.reload()}>
            Load again
          </button>
        </div>
      </main>
    );
  }
}

// --- Commands ----------------------------------------------------------------------------------------

/** Sends a command. It shows a refusal beside the button, and a success at the bottom of the page. */
export function useSend(state?: unknown) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A refusal is about the state at that time. It goes away when the state changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new state is the reason to run
  useEffect(() => setError(''), [state]);
  async function run(work: () => Promise<Sent>, done: string): Promise<Sent> {
    setBusy(true);
    setError('');
    const answer = await work();
    setBusy(false);
    if (answer.ok) say(done);
    else setError(answer.text);
    return answer;
  }
  return {
    busy,
    error: error && (
      <p role="alert" className="refusal">
        {error}
      </p>
    ),
    run,
    send: (order: Order, as: string, done: string) => run(() => command(order, as), done),
  };
}

/** Keeps text that is not sent yet. A reload of the page does not lose it. */
export function useDraft(key: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => sessionStorage.getItem(key) ?? '');
  return [
    text,
    (next) => {
      setText(next);
      if (next) sessionStorage.setItem(key, next);
      else sessionStorage.removeItem(key);
    },
  ];
}

// --- Small parts -------------------------------------------------------------------------------------

export const Mark = ({ kind }: { kind: Actor['kind'] }) => (
  <span aria-hidden="true" className={`mark ${kind}`} />
);

export const Who = ({ actor }: { actor: Actor }) => {
  const settings = useSettings();
  return (
    <span className="who">
      <Mark kind={actor.kind} />
      {actorName(settings, actor)}
    </span>
  );
};

export function Field({
  label,
  hint,
  lines,
  value,
  onText,
  ...rest
}: {
  label: string;
  hint?: string;
  lines?: number;
  value: string;
  onText: (text: string) => void;
} & Omit<ComponentProps<'input'>, 'value' | 'onChange'>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span id={`${id}h`} className="small">
          {hint}
        </span>
      )}
      {lines ? (
        <textarea
          id={id}
          rows={lines}
          value={value}
          aria-describedby={hint && `${id}h`}
          onChange={(event) => onText(event.target.value)}
        />
      ) : (
        <input
          {...rest}
          id={id}
          value={value}
          aria-describedby={hint && `${id}h`}
          onChange={(event) => onText(event.target.value)}
        />
      )}
    </div>
  );
}

export function Choice({
  label,
  value,
  onText,
  options,
}: {
  label: string;
  value: string;
  onText: (value: string) => void;
  options: { id: string; name: string }[];
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onText(event.target.value)}>
        {options.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** A form that asks for one reason and then acts. */
export function ReasonForm({
  label,
  button,
  busy,
  onSend,
  children,
}: {
  label: string;
  button: string;
  busy: boolean;
  onSend: (reason: string) => void;
  children?: ReactNode;
}) {
  const [reason, setReason] = useState('');
  return (
    <form onSubmit={submit(() => onSend(reason))} className="stack">
      {children}
      <Field label={label} value={reason} onText={setReason} lines={2} />
      <div>
        <button type="submit" disabled={busy}>
          {button}
        </button>
      </div>
    </form>
  );
}

export const submit = (work: () => void) => (event: FormEvent) => {
  event.preventDefault();
  work();
};

export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => box.current?.showModal(), []);
  return (
    <dialog ref={box} aria-labelledby={id} onClose={onClose}>
      <div className="stack">
        <div className="between">
          <h2 id={id}>{title}</h2>
          <button type="button" className="quiet" onClick={() => box.current?.close()}>
            Close
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** Text of people and agents. It is always text. Only a full https address becomes a link. */
export function Text({ children }: { children: string }) {
  const parts = children.split(/(https:\/\/[^\s<>"')\]]+)/);
  return (
    <div className="text">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts never change their order
          <a key={i} href={part} target="_blank" rel="noopener noreferrer">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </div>
  );
}
