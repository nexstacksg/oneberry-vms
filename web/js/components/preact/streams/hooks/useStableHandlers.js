import { useMemo, useRef } from 'preact/hooks';

/**
 * Functions that keep the same identity across renders but always call the
 * latest version passed in, so memoised rows are not redrawn just because the
 * parent made new handlers. The set of names must not change between renders.
 */
export function useStableHandlers(handlers) {
  const latest = useRef(handlers);
  latest.current = handlers;
  return useMemo(() => Object.fromEntries(
    Object.keys(handlers).map(name => [name, (...args) => latest.current[name](...args)])
  ), []);
}
