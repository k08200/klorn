import type { SharedContent } from "../platform/share-intake";
import type { OutgoingMail } from "../screens/mail/compose";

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

/** A one-shot request that carries what the screen should open with. */
export interface ValueShot<T> {
  request(value: T): void;
  /** The pending value once per request; null after it is taken. */
  take(): T | null;
  on(listener: () => void): () => void;
}

export function valueShot<T>(): ValueShot<T> {
  let pending: T | null = null;
  const listeners = new Set<() => void>();
  return {
    request(value) {
      pending = value;
      for (const l of listeners) l();
    },
    take() {
      const was = pending;
      pending = null;
      return was;
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Mail opens a new message filled with what another app shared. */
export const shareRequest = valueShot<SharedContent>();

/** Mail reopens a message that was taken back before it left (app/HeldSendBar.tsx). */
export const returnedMail = valueShot<OutgoingMail>();

/** The keyboard shortcut list (app/Shortcuts.tsx) opens — from Settings too. */
export const shortcutsHelpRequest = oneShot();

/** A mail shortcut (⌘↓, ⌘↑, ⌘⌫, ⌘L, Esc) for Mail to act on when it shows. */
export type MailKey = "next" | "prev" | "done" | "lane" | "close";
const mailKeyListeners = new Set<(key: MailKey) => void>();
export const mailShortcuts = {
  emit(key: MailKey): boolean {
    for (const l of mailKeyListeners) l(key);
    return mailKeyListeners.size > 0;
  },
  on(listener: (key: MailKey) => void): () => void {
    mailKeyListeners.add(listener);
    return () => mailKeyListeners.delete(listener);
  },
};
