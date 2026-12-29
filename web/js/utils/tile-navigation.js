/**
 * The tile the arrow keys go to from an expanded camera, by where the tiles
 * are in the layout. Down goes on at the top of the next column, right at the
 * start of the next row, so every camera can be reached with one pair of keys.
 * @param {{key: string, x: number, y: number}[]} tiles
 * @returns {string|null}
 */
export function nextTileKey(tiles, currentKey, direction) {
  if (tiles.length < 2) return null;
  const isVertical = direction === 'ArrowUp' || direction === 'ArrowDown';
  const step = direction === 'ArrowDown' || direction === 'ArrowRight' ? 1 : -1;
  const ordered = [...tiles].sort((a, b) => (isVertical ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x));
  const at = ordered.findIndex(({ key }) => key === currentKey);
  if (at < 0) return null;
  return ordered[(at + step + ordered.length) % ordered.length].key;
}
