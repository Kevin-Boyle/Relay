import { useEffect, useState } from 'react';
import { checkPasses } from '../core/decide.ts';
import type { Place } from '../core/queue.ts';
import type { Item, Waiting } from '../core/types.ts';
import {
  Choice,
  Field,
  Link,
  ReasonForm,
  submit,
  Text,
  useDraft,
  useSend,
  useSettings,
} from './parts.tsx';
import { getResult } from './state.ts';
import { actorName, owedOf, personName, resultName, teamName, waited } from './words.ts';

/** What people must decide about an item. The list and the item page both show it. */
export function Ask({ item, now, link }: { item: Item; now: number; link?: boolean }) {
  const name = link && (
    <p className="soft small">
      <Link to={`/items/${item.id}`}>{item.title}</Link> <span className="id">{item.id}</span>
    </p>
  );
  if (item.status === 'ready') return <Acceptance item={item} now={now} name={name} />;
  // Stages at the same time can each wait for a person. Each one gets its own card.
  return owedOf(item).map(({ place }) => {
    const waiting = place?.step.waiting;
    if (waiting?.on === 'question') {
      return <QuestionAsk key={waiting.question.id} place={place!} now={now} name={name} />;
    }
    if (waiting?.on === 'approval') {
      const key = `${waiting.result} ${waiting.version}`;
      return <ApprovalAsk key={key} place={place!} now={now} name={name} />;
    }
    return null;
  });
}

interface Props {
  place: Place;
  now: number;
  name: React.ReactNode;
}

function QuestionAsk({ place, now, name }: Props) {
  const settings = useSettings();
  const { busy, error, send } = useSend();
  const { item, stage } = place;
  const waiting = place.step.waiting as Extract<Waiting, { on: 'question' }>;
  const { question } = waiting;
  const [own, setOwn] = useDraft(`answer ${question.id}`);
  const as = question.to[0]!;
  const back = `${item.id} is back in the queue of ${teamName(settings, stage.team)}.`;
  const answer = async (choice: string | null, label: string) => {
    const sent = await send(
      { do: 'answer', item: item.id, question: question.id, choice, text: own },
      as,
      `Answered: ${label}. ${back}`,
    );
    if (sent.ok) setOwn('');
  };
  const to = question.to.map((id) => personName(settings, id)).join(' and ');
  const from = question.from.kind === 'rule' ? 'a rule' : actorName(settings, question.from);
  return (
    <article className="card stack" aria-label="Question">
      <p className="soft small">
        Question to {to} from {from}, waiting {waited(now - waiting.since)}
      </p>
      <h2>{question.text}</h2>
      {name}
      <div className="stack tight">
        {question.options.map((option) => {
          const first = option.id === question.recommended;
          return (
            <button
              type="button"
              key={option.id}
              className={first ? 'option first' : 'option'}
              disabled={busy}
              onClick={() => answer(option.id, option.label)}
            >
              <strong>
                {option.label} {first && <span className="blue">(recommended)</span>}
              </strong>
              <span>{option.effect}</span>
            </button>
          );
        })}
      </div>
      <form className="stack tight" onSubmit={submit(() => answer(null, 'in your own words'))}>
        <Field
          label={question.options.length > 0 ? 'Or answer in your own words' : 'Your answer'}
          hint={
            question.options.length > 0
              ? 'If you write here and choose an option, both go into the answer.'
              : undefined!
          }
          value={own}
          onText={setOwn}
          lines={2}
        />
        <div>
          <button type="submit" disabled={busy}>
            Send my answer
          </button>
        </div>
      </form>
      {error}
    </article>
  );
}

export function useResult(item: string, name: string, version: number | undefined): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let old = false;
    setText(null);
    if (version !== undefined) {
      getResult(item, name, version).then((got) => {
        if (!old) setText(got);
      });
    }
    return () => {
      old = true;
    };
  }, [item, name, version]);
  return text;
}

function ApprovalAsk({ place, now, name }: Props) {
  const settings = useSettings();
  const { busy, error, send } = useSend();
  const [refusing, setRefusing] = useState(false);
  const { item, stage } = place;
  const waiting = place.step.waiting as Extract<Waiting, { on: 'approval' }>;
  const { version, approver } = waiting;
  const text = useResult(item.id, waiting.result, version);
  const what = resultName(waiting.result);
  const by = item.results.find((one) => one.name === waiting.result && one.version === version)!.by;
  const team = teamName(settings, stage.team);
  const decide = (approve: boolean, reason: string) =>
    send(
      { do: 'decide', item: item.id, result: waiting.result, version, approve, reason },
      approver,
      approve
        ? `Version ${version} is approved. ${team} can hand it off.`
        : `Version ${version} went back to ${team} with your reason.`,
    );
  return (
    <article className="card stack" aria-label="Approval">
      <p className="soft small">
        Approval by {personName(settings, approver)}, waiting {waited(now - waiting.since)}
      </p>
      <h2>Approve the {what.toLowerCase()}</h2>
      {name}
      <blockquote>
        <Text>{text ?? 'The text is loading.'}</Text>
      </blockquote>
      <p className="soft small">
        Version {version}, by {actorName(settings, by)}. Your approval covers this version only. If
        the text changes, it comes back to you.
      </p>
      <div className="row">
        <button
          type="button"
          className="main"
          disabled={busy || text === null}
          onClick={() => decide(true, '')}
        >
          Approve version {version}
        </button>
        <button type="button" aria-expanded={refusing} onClick={() => setRefusing(!refusing)}>
          Send back with a reason
        </button>
      </div>
      {refusing && (
        <ReasonForm
          label="What must change?"
          button="Send back"
          busy={busy}
          onSend={(reason) => decide(false, reason)}
        />
      )}
      {error}
    </article>
  );
}

function Acceptance({ item, now, name }: { item: Item; now: number; name: React.ReactNode }) {
  const settings = useSettings();
  const { busy, error, send } = useSend();
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [returning, setReturning] = useState(false);
  const stages = item.stages.filter((one) => one.parent === undefined);
  const [stage, setStage] = useState(stages.at(-1)!.id);
  const as = item.accepter;
  return (
    <article className="card stack" aria-label="Acceptance">
      <p className="soft small">
        Finished, waiting {waited(now - (item.readyAt ?? now))} for {personName(settings, as)} to
        accept it
      </p>
      <h2>Accept the finished work</h2>
      {name}
      <ul className="plain stack tight">
        {item.doneChecks.map((check) =>
          check.by === 'person' ? (
            <li key={check.id}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={confirmed.includes(check.id)}
                  onChange={(event) =>
                    setConfirmed(
                      event.target.checked
                        ? [...confirmed, check.id]
                        : confirmed.filter((id) => id !== check.id),
                    )
                  }
                />
                <span>{check.text}</span>
                <span className="attention small">You check this one</span>
              </label>
            </li>
          ) : (
            <li key={check.id} className="between">
              <span>{check.text}</span>
              <span className="soft small">
                {checkPasses(item, check, []) ? 'Checked by a rule' : 'Not done'}
              </span>
            </li>
          ),
        )}
      </ul>
      <div className="row">
        <button
          type="button"
          className="main"
          disabled={busy}
          onClick={() =>
            send(
              { do: 'accept', item: item.id, confirmed },
              as,
              `${item.id} is accepted. The work is complete.`,
            )
          }
        >
          Accept the result
        </button>
        <button type="button" aria-expanded={returning} onClick={() => setReturning(!returning)}>
          Return it to a team
        </button>
      </div>
      {returning && (
        <ReasonForm
          label="What is missing?"
          button="Return it"
          busy={busy}
          onSend={(reason) =>
            send({ do: 'return_result', item: item.id, stage, reason }, as, `${item.id} went back.`)
          }
        >
          <Choice
            label="To which stage?"
            value={stage}
            onText={setStage}
            options={stages.map((one) => ({
              id: one.id,
              name: `${one.name}, ${teamName(settings, one.team)}`,
            }))}
          />
        </ReasonForm>
      )}
      {error}
    </article>
  );
}
