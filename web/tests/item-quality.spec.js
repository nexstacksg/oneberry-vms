import { autoHighMinHeight, normalizeItemQuality, resolveItemQuality } from '../js/components/preact/useItemQuality.js';

const base = { itemQuality: 'auto', hasLowQuality: true, isOnlyItem: false, isFullscreen: false, tileHeight: 0 };

describe('resolveItemQuality (Nx adaptive scaling)', () => {
  it('uses the main stream for a camera without a sub stream, whatever the setting', () => {
    expect(resolveItemQuality({ ...base, hasLowQuality: false, itemQuality: 'low', tileHeight: 50 })).toBe('high');
  });
  it('respects a fixed High or Low setting', () => {
    expect(resolveItemQuality({ ...base, itemQuality: 'high', tileHeight: 50 })).toBe('high');
    expect(resolveItemQuality({ ...base, itemQuality: 'low', tileHeight: 900, isFullscreen: true })).toBe('low');
  });
  it('auto: high for the only item and for fullscreen', () => {
    expect(resolveItemQuality({ ...base, isOnlyItem: true, tileHeight: 100 })).toBe('high');
    expect(resolveItemQuality({ ...base, isFullscreen: true, tileHeight: 100 })).toBe('high');
  });
  it('auto: high above about 172px tall, low below', () => {
    expect(resolveItemQuality({ ...base, tileHeight: 360 })).toBe('high');
    expect(resolveItemQuality({ ...base, tileHeight: 140 })).toBe('low');
  });
  it('auto: does not flip back and forth right at the threshold', () => {
    expect(resolveItemQuality({ ...base, tileHeight: 175, previous: 'low' })).toBe('low');
    expect(resolveItemQuality({ ...base, tileHeight: 175, previous: 'high' })).toBe('high');
    expect(resolveItemQuality({ ...base, tileHeight: 185, previous: 'low' })).toBe('high');
    expect(resolveItemQuality({ ...base, tileHeight: 160, previous: 'high' })).toBe('low');
  });
  // Tile heights of square grids at 1080p and 4K, from the measured walls
  it.each([
    [1, 916, 'high'], [2, 448, 'high'], [4, 448, 'high'],
    [5, 298, 'low'], [9, 298, 'low'], [9, 658, 'high'],
    [10, 224, 'low'], [16, 224, 'low'], [16, 494, 'low'],
    [17, 494, 'low'], [36, 330, 'low'], [64, 247, 'low'], [64, 2000, 'low'],
  ])('auto: %i cameras of %i px play %s', (visibleTileCount, tileHeight, quality) => {
    const wall = { ...base, visibleTileCount, tileHeight };
    expect(resolveItemQuality(wall)).toBe(quality);
    // Whatever it played before the wall grew
    if (visibleTileCount > 16) expect(resolveItemQuality({ ...wall, previous: 'high' })).toBe('low');
  });
  it('auto: a dense wall never asks for main before it is measured', () => {
    expect(resolveItemQuality({ ...base, visibleTileCount: 64, previous: 'high' })).toBe('low');
  });
  it('auto: one fullscreen camera of a dense wall plays main', () => {
    expect(resolveItemQuality({ ...base, visibleTileCount: 64, tileHeight: 100, isFullscreen: true })).toBe('high');
  });
  it('a dense wall keeps the operator\'s High', () => {
    expect(resolveItemQuality({ ...base, visibleTileCount: 64, itemQuality: 'high', tileHeight: 50 })).toBe('high');
  });
  it('auto: a busy workstation plays sub streams from five cameras on', () => {
    expect(autoHighMinHeight(4, true)).toBe(172);
    expect(autoHighMinHeight(5, true)).toBe(Infinity);
    expect(resolveItemQuality({ ...base, visibleTileCount: 6, tileHeight: 700, isConstrained: true })).toBe('low');
  });
  it('auto: before the tile is measured, keeps what it had (low at first)', () => {
    expect(resolveItemQuality({ ...base, tileHeight: 0 })).toBe('low');
    expect(resolveItemQuality({ ...base, tileHeight: 0, previous: 'high' })).toBe('high');
  });
  it('treats unknown settings as auto', () => {
    expect(normalizeItemQuality('medium')).toBe('auto');
    expect(normalizeItemQuality(undefined)).toBe('auto');
  });
});
