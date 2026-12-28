import {
  areaToShow,
  areaWithSide,
  isOnOpenedSide,
  planMove,
  planResize,
  pushedSide,
} from '../js/utils/scene-drag.js';
import { sceneArea, spanForAspect } from '../js/utils/scene-layout.js';

const tile = (id, x, y, w = 1, h = 1) => ({ instanceId: id, x, y, w, h });
const places = (tiles) => Object.fromEntries(tiles.map((t) => [t.instanceId, [t.x, t.y, t.w].join()]));
const four = [tile('a', 0, 0), tile('b', 1, 0), tile('c', 0, 1), tile('d', 1, 1)];
const largeAndFive = [tile('big', 0, 0, 2, 2), tile('r1', 2, 0), tile('r2', 2, 1), tile('b1', 0, 2), tile('b2', 1, 2), tile('b3', 2, 2)];
const middle = { x: 0.5, y: 0.5 };

describe('planMove', () => {
  const move = (tiles, id, x, y, grab = middle, area = sceneArea(tiles)) => places(planMove(tiles, id, { x, y }, grab, area));

  it('same size: swap', () => {
    expect(move(four, 'a', 1.5, 0.5)).toEqual({ a: '1,0,1', b: '0,0,1', c: '0,1,1', d: '1,1,1' });
  });
  it('a large camera keeps its size and stays in the grid', () => {
    const after = move(largeAndFive, 'big', 2.5, 0.5, { x: 0.9, y: 0.1 });
    expect(after.big).toBe('1,0,2');
    expect(Object.values(after).filter((place) => place.endsWith(',1'))).toHaveLength(5);
  });
  it('a small camera on a large one: both keep their size', () => {
    const after = move(largeAndFive, 'r1', 0.5, 0.5);
    expect(after).toMatchObject({ r1: '0,0,1', big: '1,0,2' });
  });
  it('outside the grid counts as its nearest cell unless a side was opened', () => {
    expect(move(four, 'a', 2.6, 0.5).a).toBe('1,0,1');
    expect(move(four, 'a', 2.6, 0.5, middle, areaWithSide(sceneArea(four), 'right'))).toEqual({ a: '2,0,1', b: '1,0,1', c: '0,1,1', d: '1,1,1' });
    expect(move(four, 'a', 0.5, -0.5, middle, areaWithSide(sceneArea(four), 'top')).a).toBe('0,-1,1');
  });
  it('back at its own place: nothing changes', () => {
    expect(planMove(four, 'a', { x: 0.2, y: 0.9 }, middle, sceneArea(four))).toBe(four);
  });
});

describe('planResize', () => {
  const base = { w: 1, h: 1 };
  it('a camera added as 3x2 shrinks to one cell', () => {
    const tiles = [tile('a', 0, 0), tile('b', 1, 0, 3, 2)];
    const after = planResize(tiles, 'b', spanForAspect(16 / 9, 704 / 576), 'se', 1, sceneArea(tiles), {});
    expect(after.find(({ instanceId }) => instanceId === 'b')).toMatchObject({ w: 1, h: 1 });
  });
  const resize = (tiles, id, edges, steps, span = base) => planResize(tiles, id, span, edges, steps, sceneArea(tiles), {});

  it('grows inward and pushes the others aside', () => {
    expect(places(resize(four, 'd', 'nw', 2)).d).toBe('0,0,2');
  });
  it('grows outward from its opposite corner', () => {
    expect(places(resize(four, 'd', 'se', 2))).toEqual({ a: '0,0,1', b: '1,0,1', c: '0,1,1', d: '1,1,2' });
    expect(places(resize(four, 'b', 'ne', 2)).b).toBe('1,-1,2');
  });
  it('shrinking closes up the grid', () => {
    const after = resize(largeAndFive, 'big', 'se', 1);
    expect(areaToShow(sceneArea([]), after)).toEqual({ x0: 0, y0: 0, x1: 3, y1: 2 });
  });
  it('same size: nothing changes', () => {
    expect(resize(four, 'a', 'se', 1)).toBe(four);
  });
  it('a portrait camera grows in its own shape', () => {
    const tiles = [tile('p', 0, 0, 1, 3), tile('a', 1, 0)];
    expect(resize(tiles, 'p', 'se', 2, { w: 1, h: 3 })[0]).toMatchObject({ w: 2, h: 6 });
  });
});

describe('pushedSide', () => {
  const view = { width: 800, height: 450 };
  const full = { left: 0, top: 0, right: 800, bottom: 450 };

  it('at an edge of the view', () => {
    expect(pushedSide({ x: 400, y: 200 }, view, full)).toBe('');
    expect(pushedSide({ x: 790, y: 200 }, view, full)).toBe('right');
    expect(pushedSide({ x: 5, y: 200 }, view, full)).toBe('left');
    expect(pushedSide({ x: 400, y: 2 }, view, full)).toBe('top');
    expect(pushedSide({ x: 400, y: 460 }, view, full)).toBe('bottom');
  });
  it('one side only near a corner: the one pushed hardest', () => {
    expect(pushedSide({ x: 798, y: 435 }, view, full)).toBe('right');
  });
  it('beyond a grid that does not fill the view', () => {
    expect(pushedSide({ x: 700, y: 200 }, view, { ...full, left: 200, right: 600 })).toBe('right');
  });
  it('not for an edge that is out of sight', () => {
    expect(pushedSide({ x: 798, y: 200 }, view, { ...full, right: 1600 })).toBe('');
  });
  it('resizing: only a side the camera touches and grows towards', () => {
    const resize = { edges: 'se', tile: four[3], area: sceneArea(four) };
    expect(pushedSide({ x: 798, y: 200 }, view, full, resize)).toBe('right');
    expect(pushedSide({ x: 2, y: 200 }, view, full, resize)).toBe('');
    expect(pushedSide({ x: 798, y: 200 }, view, full, { ...resize, tile: four[0] })).toBe('');
  });
});

describe('isOnOpenedSide', () => {
  it('until the pointer is back in the grid', () => {
    const area = sceneArea(four);
    expect(isOnOpenedSide({ x: 2.1, y: 0 }, area, 'right')).toBe(true);
    expect(isOnOpenedSide({ x: 1.9, y: 0 }, area, 'right')).toBe(false);
    expect(isOnOpenedSide({ x: 0, y: -0.1 }, area, 'top')).toBe(true);
  });
});
