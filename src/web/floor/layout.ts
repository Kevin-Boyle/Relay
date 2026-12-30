import type { World } from '../../core/apply.ts';
import {
  afterOf,
  ended,
  isStopped,
  openPlaces,
  type Place,
  queueOf,
  seatsOf,
} from '../../core/queue.ts';
import type { Actor, Item, Settings, Stage } from '../../core/types.ts';

/**
 * The floor as plain numbers. This file decides where each thing is and the scene only draws it, so a
 * test can read the floor without a picture.
 */

export interface Measures {
  columnGap: number;
  laneGap: number;
  station: { width: number; depth: number; height: number };
  deskGap: number;
  slotGap: number;
}

export interface Point {
  x: number;
  z: number;
}

export interface Station extends Point {
  /** A team id, or ACCEPT for the place where finished work waits for its accepter. */
  id: string;
  name: string;
  line: string;
  stopped: boolean;
  desks: Point[];
}

export const ACCEPT = 'accept';

export type Zone = 'queue' | 'desk' | 'wait' | 'accept';

export interface Token extends Point {
  /** The item and the stage. It stays the same while the step moves in its station. */
  key: string;
  item: string;
  stage: string;
  title: string;
  station: string;
  zone: Zone;
  /** The number of the item. Two tokens of one item have the same colour. */
  colour: number;
  subtask: boolean;
  /** A person must answer or decide before this step continues. */
  attention: boolean;
  holder: Actor | null;
  /** The stations that the work comes from. A new token starts its way at the first one. */
  from: string[];
}

/** A line between two tokens of one item. */
export interface Link {
  a: string;
  b: string;
  /** `same`: two stages of the item are open at the same time. `subtask`: b is a subtask of a. */
  kind: 'same' | 'subtask';
  colour: number;
}

export interface Path {
  from: string;
  to: string;
}

export interface Floor {
  stations: Station[];
  paths: Path[];
  tokens: Token[];
  links: Link[];
}

const mean = (values: readonly number[]) =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * The place of each stage of a route. The column says how many stages come before it. Stages in the same
 * column run at the same time and stand side by side.
 */
export function stagePoints(stages: readonly Stage[], m: Measures): Map<string, Point> {
  const column = new Map<string, number>();
  stages.forEach((stage, index) => {
    const before = afterOf(stages, index).map((id) => column.get(id) ?? 0);
    column.set(stage.id, 1 + Math.max(0, ...before));
  });
  const points = new Map<string, Point>();
  const last = Math.max(0, ...column.values());
  for (let n = 1; n <= last; n++) {
    const here = stages
      .map((stage, index) => ({ stage, index }))
      .filter(({ stage }) => column.get(stage.id) === n)
      // A stage stands near the stages that it comes after, so the paths do not cross without a reason.
      .map((one) => ({
        ...one,
        wish: mean(afterOf(stages, one.index).map((id) => points.get(id)?.z ?? 0)),
      }))
      .sort((a, b) => a.wish - b.wish || a.index - b.index);
    const middle = mean(here.map((one) => one.wish));
    here.forEach(({ stage }, i) => {
      const z = here.length === 1 ? middle : middle + (i - (here.length - 1) / 2) * m.laneGap;
      points.set(stage.id, { x: (n - 1) * m.columnGap, z });
    });
  }
  return points;
}

function makeStations(world: World, settings: Settings, m: Measures) {
  const where = new Map<string, Point>();
  const paths = new Map<string, Path>();
  let right = 0;
  let ends: Point[] = [];
  for (const route of settings.routes) {
    const points = stagePoints(route.stages, m);
    const team = new Map(route.stages.map((stage) => [stage.id, stage.team]));
    const followed = new Set<string>();
    route.stages.forEach((stage, index) => {
      // A team that has two stages keeps the place of its first one.
      if (!where.has(stage.team)) where.set(stage.team, points.get(stage.id)!);
      right = Math.max(right, points.get(stage.id)!.x);
      for (const before of afterOf(route.stages, index)) {
        followed.add(before);
        const from = team.get(before)!;
        if (from !== stage.team) paths.set(`${from}>${stage.team}`, { from, to: stage.team });
      }
    });
    const lasts = route.stages.filter((stage) => !followed.has(stage.id));
    for (const stage of lasts) {
      paths.set(`${stage.team}>${ACCEPT}`, { from: stage.team, to: ACCEPT });
    }
    if (ends.length === 0) ends = lasts.map((stage) => where.get(stage.team)!);
  }
  // A team that is in no route still gets work from subtasks. It stands in a row behind the others.
  const others = settings.company.teams.filter((team) => !where.has(team.id));
  const back = Math.max(0, ...[...where.values()].map((point) => point.z)) + m.laneGap;
  others.forEach((team, i) => {
    where.set(team.id, { x: i * m.columnGap, z: back });
  });

  const stations: Station[] = settings.company.teams.map((team) => {
    const { x, z } = where.get(team.id)!;
    const seats = seatsOf(world, team.id);
    const desks = Array.from({ length: team.inWork }, (_, i) => ({
      x: x + (i - (team.inWork - 1) / 2) * m.deskGap,
      z: z - m.station.depth / 4,
    }));
    const line = `${seats.inWork} of ${team.inWork} in work`;
    return { id: team.id, name: team.name, line, stopped: isStopped(world, team.id), x, z, desks };
  });
  stations.push({
    id: ACCEPT,
    name: 'Ready to accept',
    line: 'The accepter checks the result',
    stopped: false,
    x: right + m.columnGap,
    z: mean(ends.map((point) => point.z)),
    desks: [],
  });
  return { stations, paths: [...paths.values()] };
}

const zoneOf = ({ step }: Place): Zone =>
  step.status === 'in_work' ? 'desk' : step.status === 'waiting' ? 'wait' : 'queue';

/** The place of the n-th token of a zone. The queue is at the front and the first in it is at the left. */
function slot(station: Station, zone: Zone, n: number, m: Measures): Point {
  const { width, depth } = m.station;
  const perRow = Math.max(1, Math.floor(width / m.slotGap));
  const row = Math.floor(n / perRow);
  const left = station.x - ((perRow - 1) / 2) * m.slotGap;
  if (zone === 'desk') {
    const desk = station.desks[n];
    // A subtask takes no seat, so a team can have more work than desks. The rest stands beside them.
    const last = station.desks.at(-1) ?? { x: station.x - m.deskGap, z: station.z - depth / 4 };
    const x = desk ? desk.x : last.x + (n - station.desks.length + 1) * m.deskGap;
    return { x, z: last.z };
  }
  if (zone === 'wait') {
    return { x: left + (n % perRow) * m.slotGap, z: station.z + 0.4 + row * m.slotGap };
  }
  const front = station.z + depth / 2 + (zone === 'accept' ? -depth / 2 : 0.9);
  return { x: left + (n % perRow) * m.slotGap, z: front + row * m.slotGap };
}

const number = (item: Item): number => Number(/\d+$/.exec(item.id)?.[0] ?? 0);

export function makeFloor(world: World, settings: Settings, m: Measures): Floor {
  const { stations, paths } = makeStations(world, settings, m);
  const byId = new Map(stations.map((station) => [station.id, station]));
  const counts = new Map<string, number>();
  const tokens: Token[] = [];
  const links: Link[] = [];
  const put = (station: Station, zone: Zone): Point => {
    const name = `${station.id} ${zone}`;
    const n = counts.get(name) ?? 0;
    counts.set(name, n + 1);
    return slot(station, zone, n, m);
  };
  const items = [...world.items.values()]
    .filter((item) => !ended(item))
    .sort((a, b) => number(a) - number(b));

  // The rules give the order of each queue. The floor shows that order and makes no own one.
  const order = new Map<string, number>();
  for (const team of settings.company.teams) {
    queueOf(world, team.id).forEach((place, i) => {
      order.set(`${place.item.id}/${place.stage.id}`, i);
    });
  }

  for (const item of items) {
    const colour = number(item);
    if (item.status === 'ready') {
      const station = byId.get(ACCEPT)!;
      const lasts = item.stages.filter(
        (stage) => !item.stages.some((_, i) => afterOf(item.stages, i).includes(stage.id)),
      );
      tokens.push({
        key: `${item.id}/${ACCEPT}`,
        item: item.id,
        stage: ACCEPT,
        title: item.title,
        station: ACCEPT,
        zone: 'accept',
        colour,
        subtask: false,
        attention: true,
        holder: null,
        from: lasts.map((stage) => stage.team),
        ...put(station, 'accept'),
      });
      continue;
    }
    const main: string[] = [];
    for (const place of openPlaces(item)) {
      const { stage, step } = place;
      const key = `${item.id}/${stage.id}`;
      const index = item.stages.indexOf(stage);
      const parent = item.stages.find((one) => one.id === stage.parent);
      const before = parent
        ? [parent]
        : item.stages.filter((one) => afterOf(item.stages, index).includes(one.id));
      const waiting = step.waiting;
      tokens.push({
        key,
        item: item.id,
        stage: stage.id,
        title: item.title,
        station: stage.team,
        zone: zoneOf(place),
        colour,
        subtask: parent !== undefined,
        attention: waiting?.on === 'question' || waiting?.on === 'approval',
        holder: step.holder,
        from: before.map((one) => one.team),
        x: 0,
        z: 0,
      });
      if (parent) links.push({ a: `${item.id}/${parent.id}`, b: key, kind: 'subtask', colour });
      else main.push(key);
    }
    for (let i = 1; i < main.length; i++) {
      links.push({ a: main[i - 1]!, b: main[i]!, kind: 'same', colour });
    }
  }

  // The places come last, because the place in a queue depends on all items of the team.
  const waitingFirst = (token: Token) => order.get(token.key) ?? 0;
  for (const station of stations) {
    for (const zone of ['queue', 'desk', 'wait'] as const) {
      tokens
        .filter((token) => token.station === station.id && token.zone === zone)
        .sort((a, b) => waitingFirst(a) - waitingFirst(b))
        .forEach((token) => {
          Object.assign(token, put(station, zone));
        });
    }
  }
  // A link to a subtask needs both ends. The stage that asked can be closed for a moment.
  const keys = new Set(tokens.map((token) => token.key));
  return {
    stations,
    paths,
    tokens,
    links: links.filter((link) => keys.has(link.a) && keys.has(link.b)),
  };
}
