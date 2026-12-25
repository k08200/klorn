/**
 * Mails the server is holding for the user's send delay (MAIL_V3 undo send).
 * POST /send, /compose, /:id/reply and /:id/forward then answer 202 with
 * HeldSendResponse: accepted, not sent. This follows each one to its real end,
 * so the app says "sent" only once the server says SENT.
 *
 * Kept outside React: the confirm sheet may close and the user may move to
 * another tab while a mail is held. The sheet watches its own mail; one that
 * no sheet watches is shown by app/HeldSendBar.tsx.
 */
import type {
  CancelHeldSendResponse,
  HeldSendResponse,
  HeldSendStatusResponse,
} from "@klorn/contract";
import { useSyncExternalStore } from "react";
import { isApiError } from "../../api/client";
import type { SendMailResponse } from "../../api/wire";
import { getServices } from "../../app/services";
import type { OutgoingMail } from "./compose";

export type HeldEnd =
  | { kind: "sent"; result: SendMailResponse }
  | { kind: "failed" }
  /** Nobody can say whether it went out: the user checks Sent. */
  | { kind: "unknown" }
  | { kind: "cancelled" };

export interface HeldMail {
  id: string;
  mail: OutgoingMail;
  /** When the hold ends, on this phone's clock (the server's may differ). */
  until: number;
  /** held: can be taken back. leaving: the server is sending it. failed / unknown: ended, waits to be read. */
  phase: "held" | "leaving" | "failed" | "unknown";
  cancelling: boolean;
  /** What the last try to take it back ran into. */
  problem: "tooLate" | "cancelFailed" | null;
}

export interface HeldOwner {
  /** It has left. */
  onSent: (mail: OutgoingMail) => void;
  /** It did not leave, or nobody can say: the text must not be lost. */
  onBack: (mail: OutgoingMail) => void;
  /** Open it again with no sheet watching: true when the owner did it itself (else Mail does). */
  reopen?: (mail: OutgoingMail) => boolean;
}

interface Entry {
  view: HeldMail;
  owner: HeldOwner;
  watcher: ((end: HeldEnd) => void) | null;
}

export interface HeldApi {
  status(id: string): Promise<HeldSendStatusResponse>;
  cancel(id: string): Promise<CancelHeldSendResponse>;
}

/** Waits between asks once the hold is over: most sends end in a second or two; 41 s in all. */
export const RESULT_WAITS_MS: readonly number[] = [1000, 1000, 2000, 3000, 4000, 10_000, 20_000];
/**
 * While the server's last answer was "held" or "sending" (a large mail can wait
 * for another) the mail may still go: giving up then would offer it for a second send.
 */
export const STILL_GOING_WAIT_MS = 20_000;
export const STILL_GOING_MAX_MS = 10 * 60_000;

export function isHeld(answer: unknown): answer is HeldSendResponse {
  const a = answer as Partial<HeldSendResponse> | null;
  return a?.held === true && typeof a.outboxId === "string";
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export class HeldSends {
  private entries: Entry[] = [];
  private view: readonly HeldMail[] = [];
  private listeners = new Set<() => void>();
  private wakers = new Set<() => void>();
  private endListeners = new Set<(mail: OutgoingMail, end: HeldEnd, owner: HeldOwner) => void>();

  constructor(
    private readonly api: () => HeldApi,
    private readonly wait: (ms: number) => Promise<void> = sleep,
    private readonly now: () => number = Date.now,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The mails no sheet is watching. */
  unwatched = (): readonly HeldMail[] => this.view;

  get(id: string): HeldMail | null {
    return this.find(id)?.view ?? null;
  }

  /** An end no sheet was there to show. */
  onEnd(listener: (mail: OutgoingMail, end: HeldEnd, owner: HeldOwner) => void): () => void {
    this.endListeners.add(listener);
    return () => this.endListeners.delete(listener);
  }

  hold(
    answer: HeldSendResponse,
    mail: OutgoingMail,
    owner: HeldOwner,
    watcher: ((end: HeldEnd) => void) | null,
  ): void {
    const view: HeldMail = {
      id: answer.outboxId,
      mail,
      until: this.now() + Math.max(0, answer.delaySeconds) * 1000,
      phase: "held",
      cancelling: false,
      problem: null,
    };
    this.entries.push({ view, owner, watcher });
    this.emit();
    void this.follow(answer.outboxId);
  }

  /** A sheet shows this mail (the bar does not), until the returned call: then the bar takes over. */
  watch(id: string, watcher: (end: HeldEnd) => void): () => void {
    this.setWatcher(id, watcher);
    return () => this.setWatcher(id, null);
  }

  private setWatcher(id: string, watcher: Entry["watcher"]): void {
    const entry = this.find(id);
    if (!entry) return;
    entry.watcher = watcher;
    this.emit();
  }

  async cancel(id: string): Promise<void> {
    const entry = this.find(id);
    if (!entry || entry.view.phase !== "held" || entry.view.cancelling) return;
    this.set(id, { cancelling: true, problem: null });
    try {
      await this.api().cancel(id);
      this.end(id, { kind: "cancelled" });
    } catch (err) {
      // 409: it is leaving, or an earlier cancel whose answer was lost took it back.
      // follow() reads which. Anything else: it is still held, and can be tried again.
      const late = isApiError(err) && err.status === 409;
      this.set(id, {
        cancelling: false,
        problem: late ? "tooLate" : "cancelFailed",
        ...(late ? { phase: "leaving" as const, until: this.now() } : {}),
      });
    }
  }

  /** Close a line that waits to be read; its owner, for opening the mail again. */
  dismiss(id: string): HeldOwner | undefined {
    const owner = this.find(id)?.owner;
    this.entries = this.entries.filter((e) => e.view.id !== id);
    this.emit();
    return owner;
  }

  /** Sign-out: the mails still leave (the server has them), their text does not stay here. */
  clear(): void {
    this.entries = [];
    this.emit();
  }

  private find(id: string): Entry | undefined {
    return this.entries.find((e) => e.view.id === id);
  }

  private set(id: string, change: Partial<HeldMail>): void {
    const entry = this.find(id);
    if (!entry) return;
    entry.view = { ...entry.view, ...change };
    this.emit();
  }

  private emit(): void {
    this.view = this.entries.filter((e) => !e.watcher).map((e) => e.view);
    for (const l of this.listeners) l();
  }

  private async follow(id: string): Promise<void> {
    for (;;) {
      const view = this.get(id);
      if (!view) return;
      const left = view.until - this.now();
      if (left <= 0) break;
      // In short steps: a cancel that came too late ends the wait early.
      await this.wait(Math.min(left, 500));
    }
    this.set(id, { phase: "leaving" });
    let started = this.now();
    let asked = 0;
    let going = false;
    for (;;) {
      const ms = RESULT_WAITS_MS[asked] ?? STILL_GOING_WAIT_MS;
      if (await this.pause(ms)) {
        // Back from the background: ask at once, and give the network time again.
        started = this.now();
        asked = 0;
      } else {
        asked += 1;
      }
      if (!this.find(id)) return;
      try {
        const { status, errorCode, result } = await this.api().status(id);
        if (status === "SENT") {
          return this.end(id, { kind: "sent", result: (result ?? {}) as SendMailResponse });
        }
        if (status === "CANCELLED") return this.end(id, { kind: "cancelled" });
        if (status === "FAILED") {
          return this.end(id, { kind: errorCode === "OUTCOME_UNKNOWN" ? "unknown" : "failed" });
        }
        going = true;
      } catch (err) {
        if (isApiError(err) && err.status === 404) return this.end(id, { kind: "unknown" });
        // Offline or a server hiccup: ask again.
      }
      const over = going
        ? this.now() - started >= STILL_GOING_MAX_MS
        : asked >= RESULT_WAITS_MS.length;
      if (over) return this.end(id, { kind: "unknown" });
    }
  }

  /** The app is back on screen: its timers may have stood still, so ask now. */
  wake = (): void => {
    const waiting = [...this.wakers];
    this.wakers.clear();
    for (const wakeUp of waiting) wakeUp();
  };

  /** True when wake() ended it early. */
  private async pause(ms: number): Promise<boolean> {
    let wakeUp = () => {};
    const woken = new Promise<true>((done) => {
      wakeUp = () => done(true);
    });
    this.wakers.add(wakeUp);
    const early = await Promise.race([woken, this.wait(ms).then(() => false)]);
    this.wakers.delete(wakeUp);
    return early;
  }

  private end(id: string, end: HeldEnd): void {
    const entry = this.find(id);
    if (!entry) return;
    const { view, owner, watcher } = entry;
    if (end.kind !== "sent") owner.onBack(view.mail);
    if (!watcher && (end.kind === "failed" || end.kind === "unknown")) {
      // Stays on the bar until it is read: the text of a mail that did not leave is only here.
      this.set(id, { phase: end.kind, problem: null, cancelling: false });
      return;
    }
    this.dismiss(id);
    if (end.kind === "sent") owner.onSent(view.mail);
    if (watcher) watcher(end);
    else for (const l of this.endListeners) l(view.mail, end, owner);
  }
}

export const heldSends = new HeldSends(() => getServices().ep.compose.held);

export function useUnwatchedHeldSends(): readonly HeldMail[] {
  return useSyncExternalStore(heldSends.subscribe, heldSends.unwatched, heldSends.unwatched);
}

export function useHeldSend(id: string | null): HeldMail | null {
  const read = () => (id ? heldSends.get(id) : null);
  return useSyncExternalStore(heldSends.subscribe, read, read);
}
