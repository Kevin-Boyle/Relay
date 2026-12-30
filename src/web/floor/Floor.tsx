import { useEffect, useMemo, useRef, useState } from 'react';
import look from '../../../config/floor.json' with { type: 'json' };
import { placesOf } from '../../core/queue.ts';
import { Link, Mark, useSettings } from '../parts.tsx';
import { useNow, useView } from '../state.ts';
import { personName, stepLine } from '../words.ts';
import { ACCEPT, makeFloor, type Token } from './layout.ts';
import { type FloorScene, makeScene } from './scene.ts';

/** The work of all teams as a floor in three dimensions. It shows the same state as the board. */
export default function FloorPage() {
  const settings = useSettings();
  const { world, n } = useView();
  const now = useNow();
  const holder = useRef<HTMLDivElement>(null);
  const scene = useRef<FloorScene | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the number of the last entry says when the work changed
  const floor = useMemo(() => makeFloor(world, settings, look), [world, settings, n]);

  useEffect(() => {
    try {
      scene.current = makeScene(holder.current!, look, { pick: setChosen });
    } catch {
      // Some browsers have no 3D graphics. The list beside the picture has the same content.
      setFailed(true);
    }
    return () => {
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);
  useEffect(() => scene.current?.update(floor), [floor]);
  useEffect(() => scene.current?.select(chosen), [chosen]);

  const token = floor.tokens.find((one) => one.key === chosen);
  const choose = (key: string) => {
    setChosen(key);
    scene.current?.focus(key);
  };
  const lineOf = (one: Token): string => {
    if (one.station === ACCEPT)
      return `${personName(settings, world.items.get(one.item)!.accepter)} accepts the result next`;
    const place = placesOf(world.items.get(one.item)!).find((each) => each.stage.id === one.stage)!;
    return `${place.stage.name}. ${stepLine(settings, place, now)}`;
  };
  const twice = new Set(
    floor.links.filter((link) => link.kind === 'same').flatMap((link) => [link.a, link.b]),
  );

  return (
    <main className="wide">
      <div className="between">
        <div>
          <h1 tabIndex={-1}>Floor</h1>
          <p className="soft">
            Each box is one item at one team. An item that two teams have at the same time has two
            boxes of the same colour with a line between them.
          </p>
        </div>
        <button type="button" onClick={() => scene.current?.whole()} disabled={failed}>
          Show the whole floor
        </button>
      </div>
      <div className="floor">
        <div ref={holder} className="floorView">
          {failed && (
            <p className="soft">
              This browser cannot draw the floor. The list shows the same work.
            </p>
          )}
        </div>
        <aside aria-label="Work on the floor" className="stack wideGap">
          <section className="card stack" aria-live="polite">
            <h2>{token ? token.title : 'Choose a box'}</h2>
            {token ? (
              <>
                <p>
                  <span className="id">{token.item}</span> {lineOf(token)}
                </p>
                {twice.has(token.key) && (
                  <p className="soft small">Another team has this item at the same time.</p>
                )}
                {token.subtask && <p className="soft small">This is a subtask for another team.</p>}
                <p>
                  <Link to={`/items/${token.item}`}>Open {token.item}</Link>
                </p>
              </>
            ) : (
              <p className="soft">Choose a box in the picture or in the list to see its state.</p>
            )}
          </section>
          <section className="card stack">
            <h2>Signs</h2>
            <ul className="plain stack tight small">
              <li>
                <Mark kind="person" /> A round figure is a person at work
              </li>
              <li>
                <Mark kind="agent" /> A figure with corners is an agent at work
              </li>
              <li>
                <span className="attention">◆</span> A person must answer or decide
              </li>
              <li>A small box is a subtask. Its line goes to the stage that asked for it</li>
            </ul>
          </section>
          {floor.stations.map((station) => {
            const here = floor.tokens.filter((one) => one.station === station.id);
            return (
              <section key={station.id} className="stack tight">
                <h2 className="small">
                  {station.name}{' '}
                  <span className="soft">{station.stopped ? 'Stopped' : station.line}</span>
                </h2>
                {here.length === 0 ? (
                  <p className="small soft">No work</p>
                ) : (
                  <ul className="plain stack tight">
                    {here.map((one) => (
                      <li key={one.key}>
                        <button
                          type="button"
                          className="option"
                          aria-pressed={one.key === chosen}
                          onClick={() => choose(one.key)}
                        >
                          <strong>
                            {one.item} {one.title}
                          </strong>
                          <span className={one.attention ? 'attention' : undefined}>
                            {lineOf(one)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </aside>
      </div>
    </main>
  );
}
