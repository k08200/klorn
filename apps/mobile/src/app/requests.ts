/**
 * One-shot requests from outside a screen (a long-press app-icon action, see
 * platform/quick-actions.ts): the caller asks, the screen takes it once when
 * it shows — or at once when it is already showing. Nothing goes into the URL
 * or the history.
 */
export interface OneShot {
  request(): void;
  /** True once per request; a second call returns false. */
  take(): boolean;
  /** Called on every request; returns the unsubscribe. */
  on(listener: () => void): () => void;
}

export function oneShot(): OneShot {
  let pending = false;
  const listeners = new Set<() => void>();
  return {
    request() {
      pending = true;
      for (const l of listeners) l();
    },
    take() {
      const was = pending;
      pending = false;
      return was;
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Mail opens a new message. */
export const composeRequest = oneShot();
/** The shell opens search. */
export const searchRequest = oneShot();
