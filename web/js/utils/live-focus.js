/**
 * One camera looked at alone. After a grace period the other cameras of this
 * view give up their connections; moving to another camera with the arrow keys
 * is the same session and does not start it again. Exactly one timer exists.
 */

export const FOCUS_GRACE_MS = 5000;

export function createFocus(onChange, graceMs = FOCUS_GRACE_MS) {
  let state = { key: null, othersReleased: false };
  let timer = null;
  const set = (next) => {
    state = next;
    onChange(state);
  };
  const clear = () => {
    clearTimeout(timer);
    timer = null;
  };
  return {
    get state() { return state; },
    enter(key) {
      if (!key || key === state.key) return;
      const isNewSession = state.key === null;
      set({ ...state, key });
      if (!isNewSession) return;
      timer = setTimeout(() => {
        timer = null;
        set({ ...state, othersReleased: true });
      }, graceMs);
    },
    exit() {
      clear();
      if (state.key !== null) set({ key: null, othersReleased: false });
    },
    destroy: clear,
  };
}
