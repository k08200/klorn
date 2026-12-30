import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";

/**
 * What the last check of something at the mail provider said, remembered per
 * process, so that a list a person waits for is not held up by asking again.
 *
 * - Never checked, or asked about something else since: the caller waits.
 * - Checked within `freshMs`: the last answer, nothing is asked.
 * - Older: the last answer at once, and a new check behind it for next time.
 *
 * A process that may not start background work (handover/role.ts) checks while
 * the caller waits instead: it must not leave work running.
 */

interface Entry<T> {
  /** What was asked. Another question about the same key needs its own check. */
  question: string;
  /** When the check began: nothing that happened later is in its answer. */
  askedAt: number;
  answer: T;
}

export interface LastCheckOptions {
  /** Names the work behind an answer (handover/running-work.ts). */
  name: string;
  freshMs: number;
  /** Past this an answer is too old to show, and the caller waits. */
  maxAgeMs: number;
  /** Past this the answer used longest ago is forgotten. */
  maxEntries: number;
}

export interface AskOptions<T> {
  question: string;
  /** An answer from a check that began before this is not used. */
  notBefore?: number;
  /** `behind`: nobody waits for this one. */
  check: (behind: boolean) => Promise<T>;
  /** False for an answer that is none (the provider was not reached): asked again at once. */
  usable?: (answer: T) => boolean;
  /** Runs with the answer of a check nobody waited for. */
  afterBehind?: (answer: T) => Promise<void>;
  onError: (err: unknown) => void;
}

export class LastChecks<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly running = new Map<string, { question: string; at: number; work: Promise<T> }>();

  constructor(private readonly options: LastCheckOptions) {}

  async ask(key: string, ask: AskOptions<T>): Promise<T> {
    const { question, notBefore = 0, usable = () => true } = ask;
    const now = Date.now();
    const last = this.entries.get(key);
    if (
      last?.question === question &&
      last.askedAt >= notBefore &&
      now - last.askedAt < this.options.maxAgeMs &&
      usable(last.answer)
    ) {
      // Used now: moves behind the ones used longer ago.
      this.entries.delete(key);
      this.entries.set(key, last);
      if (now - last.askedAt < this.options.freshMs) return last.answer;
      if (mayStartBackgroundWork()) {
        if (!this.running.has(key)) this.checkBehind(key, ask);
        return last.answer;
      }
    }
    const under = this.running.get(key);
    if (under?.question === question && under.at >= notBefore) return under.work;
    return this.start(key, ask);
  }

  /** Checks now, whatever is remembered, and remembers the answer. */
  start(
    key: string,
    { question, check }: Pick<AskOptions<T>, "question" | "check">,
    behind = false,
  ): Promise<T> {
    const at = Date.now();
    const work = check(behind).then((answer) => {
      // Of two checks the one that began last knows more. One forgotten while it
      // ran (forget) is not remembered.
      const last = this.entries.get(key);
      if (this.running.get(key)?.work === work || (last && last.askedAt < at)) {
        this.entries.delete(key);
        this.entries.set(key, { question, askedAt: at, answer });
        this.trim();
      }
      return answer;
    });
    const entry = { question, at, work };
    this.running.set(key, entry);
    const done = () => {
      if (this.running.get(key) === entry) this.running.delete(key);
    };
    work.then(done, done);
    return work;
  }

  /** Drops every answer whose key starts with `prefix`, and what a running check brings. */
  forget(prefix: string): void {
    for (const held of [this.entries, this.running]) {
      for (const key of [...held.keys()]) if (key.startsWith(prefix)) held.delete(key);
    }
  }

  private checkBehind(key: string, ask: AskOptions<T>): void {
    const work = this.start(key, ask, true).then((answer) => ask.afterBehind?.(answer));
    void track(this.options.name, work).catch(ask.onError);
  }

  private trim(): void {
    while (this.entries.size > this.options.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) return;
      this.entries.delete(oldest);
    }
  }
}
