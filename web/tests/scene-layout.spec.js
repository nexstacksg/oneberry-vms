import {
  addTileToScene,
  applyScenePlan,
  convertLegacyAreasToCells,
  findSceneSpot,
  findSequentialSpot,
  isAreaFree,
  normalizeSceneOrigin,
  packSceneTiles,
  packSequentialTiles,
  planTilePlace,
  refitScene,
  stepCellSpacing,
  sceneBounds,
  sequenceColumns,
  spanForAspect,
} from '../js/utils/scene-layout.js';

const tile = (id, x, y, w = 1, h = 1) => ({ instanceId: id, x, y, w, h });

describe('spanForAspect', () => {
  it('a camera with the cell shape takes one cell', () => {
    expect(spanForAspect(16 / 9, 16 / 9)).toEqual({ w: 1, h: 1 });
  });
  it('a portrait camera in 16:9 cells takes a tall span', () => {
    expect(spanForAspect(9 / 16, 16 / 9)).toEqual({ w: 1, h: 3 });
  });
  it('a 4:3 camera in 16:9 cells stays one cell (closest shape)', () => {
    expect(spanForAspect(4 / 3, 16 / 9)).toEqual({ w: 1, h: 1 });
  });
  it('ordinary shapes take one cell whichever camera shapes the cells', () => {
    const shapes = [16 / 9, 2688 / 1520, 4 / 3, 5 / 4, 704 / 576];
    shapes.forEach((camera) => shapes.forEach((cell) => {
      expect(spanForAspect(camera, cell)).toEqual({ w: 1, h: 1 });
    }));
  });
  it('a panoramic camera takes a wide span', () => {
    expect(spanForAspect(32 / 9, 16 / 9)).toEqual({ w: 2, h: 1 });
  });
  it('unknown shape -> one cell', () => {
    expect(spanForAspect(0, 16 / 9)).toEqual({ w: 1, h: 1 });
  });
});

describe('scene bounds and origin', () => {
  it('covers all tiles', () => {
    expect(sceneBounds([tile('a', 0, 0), tile('b', 2, 1, 1, 2)])).toEqual({ cols: 3, rows: 3 });
    expect(sceneBounds([])).toEqual({ cols: 1, rows: 1 });
  });
  it('moves the scene back to the top-left', () => {
    expect(normalizeSceneOrigin([tile('a', 2, 1), tile('b', 3, 2)]).map((t) => [t.x, t.y])).toEqual([[0, 0], [1, 1]]);
  });
  it('checks free areas', () => {
    const tiles = [tile('a', 0, 0, 2, 2)];
    expect(isAreaFree(tiles, 1, 1, 1, 1)).toBe(false);
    expect(isAreaFree(tiles, 2, 0, 1, 1)).toBe(true);
    expect(isAreaFree(tiles, 1, 1, 1, 1, 'a')).toBe(true);
  });
});

describe('findSceneSpot', () => {
  it('uses a free cell inside the scene first', () => {
    const tiles = [tile('a', 0, 0), tile('b', 1, 0), tile('c', 0, 1)];
    expect(findSceneSpot(tiles, 1, 1)).toEqual({ x: 1, y: 1 });
  });
  it('grows the scene on the side that keeps it closest to the screen shape', () => {
    // 1 cell in a wide screen: add to the right, not below
    expect(findSceneSpot([tile('a', 0, 0)], 1, 1, { cellAspect: 16 / 9, viewportAspect: 16 / 9 })).toEqual({ x: 1, y: 0 });
    // 2 cells side by side: a 2x2 is closer to 16:9 than 3x1
    expect(findSceneSpot([tile('a', 0, 0), tile('b', 1, 0)], 1, 1, { cellAspect: 16 / 9, viewportAspect: 16 / 9 })).toEqual({ x: 0, y: 1 });
  });
  it('prefers the cell nearest the drop point', () => {
    const tiles = [tile('a', 0, 0, 3, 1)];
    // scene is 3x1 and full: grows; with room after growing, drop point steers
    expect(findSceneSpot([...tiles, tile('b', 0, 1)], 1, 1, { preferred: { x: 2, y: 1 } })).toEqual({ x: 2, y: 1 });
  });
});

describe('packSceneTiles', () => {
  it('4 one-cell cameras on a 16:9 screen -> 2x2', () => {
    const packed = packSceneTiles([tile('a', 0, 0), tile('b', 0, 0), tile('c', 0, 0), tile('d', 0, 0)]);
    expect(sceneBounds(packed)).toEqual({ cols: 2, rows: 2 });
  });
  it('keeps each tile size and never overlaps', () => {
    const packed = packSceneTiles([tile('tall', 0, 0, 1, 3), tile('b', 0, 0), tile('c', 0, 0), tile('d', 0, 0)]);
    expect(packed.find((t) => t.instanceId === 'tall')).toMatchObject({ w: 1, h: 3 });
    packed.forEach((t) => expect(isAreaFree(packed, t.x, t.y, t.w, t.h, t.instanceId)).toBe(true));
  });
});

describe('convertLegacyAreasToCells', () => {
  it('turns an old 48x48 2x2 layout into a 2x2 scene', () => {
    const old = [tile('a', 0, 0, 24, 24), tile('b', 24, 0, 24, 24), tile('c', 0, 24, 24, 24), tile('d', 24, 24, 24, 24)];
    expect(convertLegacyAreasToCells(old).map((t) => [t.x, t.y, t.w, t.h])).toEqual([[0, 0, 1, 1], [1, 0, 1, 1], [0, 1, 1, 1], [1, 1, 1, 1]]);
  });
  it('keeps a big tile big (1 large + small ones)', () => {
    const old = [tile('big', 0, 0, 32, 32), tile('s1', 32, 0, 16, 16), tile('s2', 32, 16, 16, 16)];
    const converted = convertLegacyAreasToCells(old);
    expect(converted[0]).toMatchObject({ w: 2, h: 2 });
    expect(converted.slice(1).every((t) => t.w === 1 && t.h === 1)).toBe(true);
  });
});

const places = (tiles) => Object.fromEntries(tiles.map((t) => [t.instanceId, [t.x, t.y, t.w].join()]));
const grid = (n) => Array.from({ length: n * n }, (_, i) => tile(String(i + 1), i % n, Math.floor(i / n)));
const without = (tiles, ...ids) => ids.reduce((left, id) => refitScene(left.filter((t) => t.instanceId !== id)), tiles);
// One large camera, two small ones on its right, three below
const largeAndFive = [tile('big', 0, 0, 2, 2), tile('r1', 2, 0), tile('r2', 2, 1), tile('b1', 0, 2), tile('b2', 1, 2), tile('b3', 2, 2)];

describe('refitScene (after a camera is removed or made smaller)', () => {
  it('2x2, one removed: nothing moves', () => {
    expect(places(without(grid(2), '2'))).toEqual({ 1: '0,0,1', 3: '0,1,1', 4: '1,1,1' });
  });
  it('2x2, a diagonal pair left: side by side', () => {
    expect(places(without(grid(2), '2', '3'))).toEqual({ 1: '0,0,1', 4: '1,0,1' });
  });
  it('2x2, a full column left: stays stacked', () => {
    expect(places(without(grid(2), '2', '4'))).toEqual({ 1: '0,0,1', 3: '0,1,1' });
  });
  it('first row or column removed: the rest starts at the top left', () => {
    expect(places(without(grid(2), '1', '3'))).toEqual({ 2: '0,0,1', 4: '0,1,1' });
    expect(places(without(grid(2), '1', '2'))).toEqual({ 3: '0,0,1', 4: '1,0,1' });
  });
  it('a large camera with two below stays that way when the right column goes', () => {
    expect(places(without(largeAndFive, 'r1', 'r2', 'b3'))).toEqual({ big: '0,0,2', b1: '0,2,1', b2: '1,2,1' });
  });
  it('three left in one column: 2x2, because pictures get bigger', () => {
    expect(sceneBounds(without(grid(3), '2', '5', '8', '3', '6', '9'))).toEqual({ cols: 2, rows: 2 });
  });
  it('3x3: stays until six are left, then 3x2 in reading order', () => {
    expect(places(without(grid(3), '5'))['9']).toBe('2,2,1');
    expect(places(without(grid(3), '1', '5', '9'))).toEqual({ 2: '0,0,1', 3: '1,0,1', 4: '2,0,1', 6: '0,1,1', 7: '1,1,1', 8: '2,1,1' });
  });
  it('uses the places on screen, not the order cameras were added', () => {
    const swapped = [tile('a', 1, 1), tile('b', 0, 0)];
    expect(places(refitScene(swapped))).toEqual({ b: '0,0,1', a: '1,0,1' });
  });
});

describe('addTileToScene', () => {
  it('fills a hole without moving anyone', () => {
    const holed = without(grid(2), '2');
    expect(places(addTileToScene(holed, tile('n', 0, 0), true))).toEqual({ ...places(holed), n: '1,0,1' });
  });
  it('full: automatic re-flows in reading order, arranged keeps every place', () => {
    expect(places(addTileToScene(grid(2), tile('n', 0, 0), true))).toEqual({ 1: '0,0,1', 2: '1,0,1', 3: '2,0,1', 4: '0,1,1', n: '1,1,1' });
    expect(places(addTileToScene(grid(2), tile('n', 0, 0), false))).toEqual({ ...places(grid(2)), n: '2,0,1' });
  });
  it('first camera', () => {
    expect(places(addTileToScene([], tile('n', 5, 5), true))).toEqual({ n: '0,0,1' });
  });
});

describe('planTilePlace (others make room)', () => {
  it('enlarging in a full 2x2 grows it to 3x3', () => {
    const plan = planTilePlace(grid(2), '1', { x: 0, y: 0, w: 2, h: 2 });
    expect(places(plan)).toEqual({ 1: '0,0,2', 2: '2,0,1', 3: '0,2,1', 4: '2,1,1' });
  });
  it('gives up when the grid would get too large', () => {
    expect(planTilePlace(grid(2), '1', { x: 0, y: 0, w: 17, h: 17 })).toBeNull();
  });
  it('64 cameras: never overlaps, never loses or resizes one', () => {
    let tiles = grid(8);
    for (let i = 0; i < 25; i++) {
      const id = String(1 + ((i * 37) % 64));
      const size = 1 + (i % 3);
      const plan = planTilePlace(tiles, id, { x: (i * 5) % 7, y: (i * 3) % 7, w: size, h: size });
      if (!plan) continue;
      const next = applyScenePlan(tiles, plan);
      expect(next).toHaveLength(64);
      next.forEach((t) => {
        expect(isAreaFree(next, t.x, t.y, t.w, t.h, t.instanceId)).toBe(true);
        if (t.instanceId !== id) expect(t.w).toBe(tiles.find((o) => o.instanceId === t.instanceId).w);
      });
      tiles = next;
    }
  });
  it('a plan is dropped if a camera was removed meanwhile', () => {
    const left = grid(2).slice(1);
    expect(applyScenePlan(left, grid(2))).toBe(left);
  });
});

describe('stepCellSpacing (Ctrl + mouse wheel)', () => {
  it('steps through none/small/medium/large and stops at the ends', () => {
    expect(stepCellSpacing('medium', 1)).toBe('large');
    expect(stepCellSpacing('large', 1)).toBe('large');
    expect(stepCellSpacing('small', -1)).toBe('none');
    expect(stepCellSpacing('none', -1)).toBe('none');
  });
});

describe('cameras added in sequence (reading order)', () => {
  const add = (tiles, id, w = 1, h = 1) => {
    const spot = findSequentialSpot(tiles, w, h);
    return [...tiles, tile(id, spot.x, spot.y, w, h)];
  };
  it('grid widens 1, 2, 2x2, 3x2, 3x3', () => {
    expect([1, 2, 3, 4, 5, 6, 9, 10].map(sequenceColumns)).toEqual([1, 2, 2, 2, 3, 3, 3, 4]);
  });
  it('arranged layout: 1 | 2, then 3 | 4 below, then a new column', () => {
    let tiles = [];
    ['a', 'b', 'c', 'd', 'e', 'f', 'g'].forEach((id) => { tiles = add(tiles, id); });
    expect(tiles.map((t) => [t.instanceId, t.x, t.y])).toEqual([
      ['a', 0, 0], ['b', 1, 0], ['c', 0, 1], ['d', 1, 1], ['e', 2, 0], ['f', 2, 1], ['g', 0, 2],
    ]);
  });
  it('arranged layout: existing cameras never move', () => {
    const before = [tile('a', 0, 0), tile('p', 1, 0, 1, 3)];
    const after = add(before, 'b');
    expect(after.slice(0, 2)).toEqual(before);
    expect(after[2]).toMatchObject({ x: 0, y: 1 });
  });
  it('automatic layout keeps the order, row by row', () => {
    const packed = packSequentialTiles(['a', 'b', 'c', 'd', 'e'].map((id) => tile(id, 9, 9)));
    expect(packed.map((t) => [t.x, t.y])).toEqual([[0, 0], [1, 0], [2, 0], [0, 1], [1, 1]]);
  });
  it('automatic layout with a tall camera fills the cells beside it in order', () => {
    const packed = packSequentialTiles([tile('a', 0, 0), tile('b', 0, 0), tile('p', 0, 0, 1, 3), tile('c', 0, 0)]);
    expect(packed.map((t) => [t.instanceId, t.x, t.y])).toEqual([['a', 0, 0], ['b', 1, 0], ['p', 2, 0], ['c', 0, 1]]);
  });
});
