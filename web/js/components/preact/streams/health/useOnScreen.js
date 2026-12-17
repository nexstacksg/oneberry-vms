import { useEffect, useState } from 'preact/hooks';

// How far outside the viewport an element still counts as on screen, so a
// card catches up just before it scrolls in
const MARGIN = '300px';

// One observer for every element: hundreds of cards share it
let observer = null;
const listeners = new Map();

function getObserver() {
  if (!observer) {
    observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => listeners.get(entry.target)?.(entry.isIntersecting));
    }, { rootMargin: MARGIN });
  }
  return observer;
}

/**
 * Whether the element in ref is on screen (within MARGIN). True until the
 * first report, and always true where IntersectionObserver is missing.
 */
export function useOnScreen(ref) {
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return undefined;
    listeners.set(element, setOnScreen);
    getObserver().observe(element);
    return () => {
      listeners.delete(element);
      observer?.unobserve(element);
    };
  }, []);
  return onScreen;
}
