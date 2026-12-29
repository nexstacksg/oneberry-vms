/** @jest-environment node */
import { applyFewPlan, arrangeFewTiles, pickCameraTiles } from '../js/utils/few-cameras.js';

const tile = (id, more = {}) => ({ instanceId: `t${id}`, cameraId: `cam${id}`, x: 0, y: 0, w: 1, h: 1, ...more });
const tiles = (count) => Array.from({ length: count }, (_, index) => tile(index + 1));
const places = (list) => list.map(({ x, y, shift }) => [x + shift, y]);

describe('arrangeFewTiles', () => {
  test('fills the screen in the order given', () => {
    expect(places(arrangeFewTiles(tiles(1)))).toEqual([[0, 0]]);
    expect(places(arrangeFewTiles(tiles(2)))).toEqual([[0, 0], [1, 0]]);
    expect(places(arrangeFewTiles(tiles(4)))).toEqual([[0, 0], [1, 0], [0, 1], [1, 1]]);
  });

  test('a last row that is not full stands in the middle', () => {
    expect(places(arrangeFewTiles(tiles(3)))).toEqual([[0, 0], [1, 0], [0.5, 1]]);
    expect(places(arrangeFewTiles(tiles(5)))).toEqual([[0, 0], [1, 0], [2, 0], [0.5, 1], [1.5, 1]]);
  });

  test('follows the shape of the screen', () => {
    const cols = (viewportAspect) => new Set(arrangeFewTiles(tiles(3), { viewportAspect }).map(({ x }) => x)).size;
    expect(cols(6)).toBe(3);
    expect(cols(0.5)).toBe(1);
  });

  test('tall cameras never end up over another one, and nothing given is changed', () => {
    const given = [tile(1, { h: 2 }), tile(2), tile(3), tile(4)];
    const copy = JSON.parse(JSON.stringify(given));
    const cells = arrangeFewTiles(given).flatMap(({ x, y, w, h, shift }) => (
      Array.from({ length: w * h }, (_, at) => `${x + shift + (at % w)},${y + Math.floor(at / w)}`)
    ));
    expect(new Set(cells).size).toBe(cells.length);
    expect(given).toEqual(copy);
  });

  test('the largest layout still fits', () => {
    expect(arrangeFewTiles(tiles(63))).toHaveLength(63);
  });
});

test('pickCameraTiles: layout order, then the ones that joined, each camera once', () => {
  const layout = [tile(3, { x: 1 }), tile(1), tile(2, { y: 1 }), { ...tile(1, { y: 2 }), instanceId: 'again' }];
  const few = [tile(1), tile(9)];
  const ids = (names) => pickCameraTiles(layout, few, names).map(({ instanceId }) => instanceId);
  expect(ids(['cam9', 'cam2', 'cam3', 'cam1'])).toEqual(['t1', 't3', 't2', 't9']);
  expect(ids(['cam7'])).toEqual([]);
  expect(pickCameraTiles(layout, null, ['cam9'])).toEqual([]);
});

test('applyFewPlan: swapped cameras take each other\'s place, otherwise all stand on the cells', () => {
  const few = arrangeFewTiles(tiles(3)); // the third one in the middle below
  const at = (list, id) => { const { x, y, shift } = list.find((item) => item.instanceId === id); return [x + shift, y]; };
  const swapped = applyFewPlan(few, few.map((item) => ({ ...item, ...({ t1: { x: 0, y: 1 }, t3: { x: 0, y: 0 } })[item.instanceId] })));
  expect(at(swapped, 't1')).toEqual([0.5, 1]);
  expect(at(swapped, 't3')).toEqual([0, 0]);
  const moved = applyFewPlan(few, few.map((item) => (item.instanceId === 't3' ? { ...item, x: 1 } : item)));
  expect(at(moved, 't3')).toEqual([1, 1]);
});
