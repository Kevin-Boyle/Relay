import { expect, test } from 'vitest';
import measures from '../../config/floor.json' with { type: 'json' };
import { ACCEPT, makeFloor, stagePoints } from '../../src/web/floor/layout.ts';
import { Bench, settings } from '../helpers.ts';

const floor = (b: Bench) => makeFloor(b.world, settings, measures);
const token = (b: Bench, key: string) => floor(b).tokens.find((one) => one.key === key)!;

test('stages at the same time stand side by side, and the stage that waits for both is after them', () => {
  const at = stagePoints(settings.routes[0]!.stages, measures);
  expect(at.get('documentation')!.x).toBe(at.get('plan')!.x);
  expect(at.get('documentation')!.z).not.toBe(at.get('plan')!.z);
  expect(at.get('outreach')!.x).toBeGreaterThan(at.get('launch')!.x);
  expect(at.get('outreach')!.x).toBeGreaterThan(at.get('plan')!.x);
  // The paths show the split and the join.
  const paths = floor(new Bench(settings)).paths.map((path) => `${path.from}>${path.to}`);
  expect(paths).toEqual(
    expect.arrayContaining([
      'architecture>docs',
      'architecture>success',
      'marketing>accounts',
      'success>accounts',
      `accounts>${ACCEPT}`,
    ]),
  );
  expect(paths).not.toContain('docs>success');
});

test('an item with two open stages is in two stations, with a line between them', () => {
  const b = new Bench(settings);
  const id = b.create();
  b.to(id, 'documentation');
  const { tokens, links } = floor(b);
  expect(tokens.map((one) => `${one.station} ${one.zone}`).sort()).toEqual([
    'docs queue',
    'success queue',
  ]);
  expect(new Set(tokens.map((one) => one.colour)).size).toBe(1);
  // Both come from the team that did the stage before them.
  expect(tokens.map((one) => one.from)).toEqual([['architecture'], ['architecture']]);
  expect(links).toEqual([
    { a: `${id}/documentation`, b: `${id}/plan`, kind: 'same', colour: tokens[0]!.colour },
  ]);
});

test('work that a person does is at a desk, and a question shows that a person must act', () => {
  const b = new Bench(settings);
  const id = b.create();
  const claim = b.claim(id);
  const desk = token(b, `${id}/intake`);
  expect(desk).toMatchObject({ zone: 'desk', station: 'product', attention: false });
  expect(desk.holder).toMatchObject({ kind: 'person' });
  const options = [
    { id: 'a', label: 'A', effect: 'a' },
    { id: 'b', label: 'B', effect: 'b' },
  ];
  b.do({ do: 'ask', item: id, claim, text: 'Which?', options, recommended: 'a' }, desk.holder!);
  expect(token(b, `${id}/intake`)).toMatchObject({ zone: 'wait', attention: true, holder: null });
});

test('a subtask is a small token in the other team, with a line to the stage that asked', () => {
  const b = new Bench(settings);
  const id = b.create();
  const claim = b.claim(id);
  const { holder } = token(b, `${id}/intake`);
  const subtask = { team: 'docs', title: 'Find the old page', outcome: 'A link.', wait: false };
  b.do({ do: 'subtask', item: id, claim, ...subtask }, holder!);
  const { tokens, links } = floor(b);
  expect(tokens.find((one) => one.subtask)).toMatchObject({
    station: 'docs',
    zone: 'queue',
    from: ['product'],
  });
  expect(links).toMatchObject([{ a: `${id}/intake`, b: `${id}/sub-1`, kind: 'subtask' }]);
});

test('finished work waits at its own place, and ended work leaves the floor', () => {
  const b = new Bench(settings);
  const id = b.create();
  b.finish(id);
  expect(floor(b).tokens).toMatchObject([
    { station: ACCEPT, zone: 'accept', attention: true, from: ['accounts'] },
  ]);
  b.do(
    { do: 'accept', item: id, confirmed: ['plan'] },
    { kind: 'person', id: 'priya', by: 'test' },
  );
  expect(floor(b).tokens).toEqual([]);
});

test('no two tokens are in the same place, also with more work than a station has room for', () => {
  const b = new Bench(settings);
  for (let i = 0; i < 14; i++) b.create();
  const places = floor(b).tokens.map((one) => `${one.x.toFixed(2)} ${one.z.toFixed(2)}`);
  expect(new Set(places).size).toBe(places.length);
});
