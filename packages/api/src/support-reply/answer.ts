/**
 * One mail of a support desk, from the conversation to what becomes of it. The order of the
 * steps is that of packages/api/scripts/mail-flow-plan-bench.ts `one()` at commit cdae95379:
 * checks by code, two readings that only point at words, checks again, fixed sentences, and a
 * last reading of the finished text. Pure but for `ask`; it sends and stores nothing.
 *
 * Left out on purpose: free times and appointments (`timed` is always false, and both kinds are
 * refused here as well). Who may be answered without the owner is decided by the consent Klorn
 * already has (send-alone-gate.ts) and by what this person lets go (person.ts).
 */

import { wrapUntrusted } from "../untrusted.js";
import {
  LAST_FORMAT,
  LAST_SYSTEM,
  planFormat,
  planSystem,
  secondFormat,
  secondSystem,
  threadPrompt,
} from "./prompts.js";
import {
  holdsPersonal,
  keepAfter,
  keepBefore,
  liesReady,
  lookAt,
  type NewMail,
  NOT_PASSED,
  noticeFor,
  type Reading,
  type ReplyLanguage,
  render,
  SENT_ALONE,
  sentNotice,
  type ThreadMail,
  unwrap,
} from "./rules.js";

export interface DeskMail {
  mail: NewMail;
  mails: ThreadMail[];
  /** ISO time on the owner's clock: "2027-03-09T10:20:00+09:00". */
  now: string;
  /** The owner's name; "" when unknown. */
  owner: string;
  /** The language of the reply: that of the mail. */
  lang: ReplyLanguage;
  /** The language of the notice: that of the owner's notifications. */
  noticeLang: ReplyLanguage;
}

/** One question to the model; null when no usable answer came back. */
export type Ask = (
  step: "first" | "second" | "last",
  system: string,
  user: string,
  format: ReturnType<typeof planFormat>,
) => Promise<Reading | null>;

export type Outcome =
  /**
   * Passed everything. `forOwner`: the same reply without the line about the AI. `sent`: what the
   * owner is told, for the caller to use only once the reply has really gone out.
   */
  | {
      kind: "alone";
      /** The kind of reply, for what the person lets go alone (person.ts). */
      reply: string;
      text: string;
      forOwner: string;
      sent: { state: "done" | "waiting"; text: string };
    }
  /** Written in full; a person sends it, edits it first or leaves it. */
  | {
      kind: "ready";
      reply: string;
      why: string[];
      text: string;
      points: string[];
      notice: string;
    }
  /** No reply. The owner is told why. */
  | { kind: "held"; why: string[]; notice: string };

const TIMED = false;
/** Thanks make sense only beside the mail they answer, so they are not read alone. */
const NOT_READ_ALONE: ReadonlySet<unknown> = new Set(["give", "thanks"]);

function held(x: DeskMail, plan: Reading | null, why: string[]): Outcome {
  const { mail, now, noticeLang: lang } = x;
  const notice = noticeFor(plan, why, { mail, lang, now }) ?? "";
  return { kind: "held", why, notice };
}

export async function answerDeskMail(x: DeskMail, ask: Ask): Promise<Outcome> {
  try {
    return await decide(x, ask);
  } catch (err) {
    // A reading in a shape no check expected, or a call that failed: nothing is sent. The caller
    // learns of a failed call from its own `ask`; the error may quote the mail, so it ends here.
    void err;
    return held(x, null, ["failed"]);
  }
}

async function decide(x: DeskMail, ask: Ask): Promise<Outcome> {
  const early = keepBefore(x);
  if (early.length) return held(x, null, early);

  const user = threadPrompt({ ...x, now: `${x.now} (${weekday(x.now)})`, openMatters: [] });
  const plan = unwrap(await ask("first", planSystem(TIMED), user, planFormat(TIMED)));
  if (!plan) return held(x, null, ["no reading"]);
  // Nobody sends "none", so a second reading changes nothing.
  const second =
    plan.kind === "none"
      ? { kind: "none", skipped: true }
      : unwrap(await ask("second", secondSystem(TIMED), user, secondFormat(TIMED)));
  if (!second) return held(x, null, ["no reading"]);
  if (NOT_PASSED.has(plan.kind) || NOT_PASSED.has(second.kind)) {
    return held(x, null, ["free times and appointments are not answered yet"]);
  }

  const why = keepAfter(plan, second, x);
  const text = why.length ? null : render(plan, x);
  if (text) why.push(...(await lastDoubts(plan, text, ask)));

  if (text && !why.length) {
    // Belt and braces: only a kind on the list goes without the owner.
    const sent = sentNotice(plan, { mail: x.mail, lang: x.noticeLang });
    if (!sent || !SENT_ALONE.has(plan.kind)) return held(x, null, ["this kind is not sent alone"]);
    return {
      kind: "alone",
      reply: String(plan.kind),
      text,
      forOwner: render(plan, { ...x, byOwner: true }),
      sent,
    };
  }
  const points = lookAt(plan, why, x.noticeLang);
  if (!liesReady(why) && !points) return held(x, plan, why);
  return {
    kind: "ready",
    reply: String(plan.kind),
    why,
    text: render(plan, { ...x, byOwner: true }),
    points: points ?? [],
    notice: noticeFor(plan, why, { mail: x.mail, lang: x.noticeLang, now: x.now }) ?? "",
  };
}

/** The readings work days out from it, so it stands beside the date, as in the benchmark. */
const weekday = (now: string) =>
  new Date(`${now.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    timeZone: "UTC",
  });

/** Personal data in the text, and what a reader finds unclear who sees the reply alone. */
async function lastDoubts(plan: Reading, text: string, ask: Ask): Promise<string[]> {
  const why = holdsPersonal(text) ? ["personal data in the reply: the owner sends it"] : [];
  if (NOT_READ_ALONE.has(plan.kind)) return why;
  const last = await ask("last", LAST_SYSTEM, wrapUntrusted(text, "email:reply"), LAST_FORMAT);
  if (last?.kind !== "clear") {
    why.push(`the reply alone is not clear: ${last?.problem ?? "no reading"}`);
  }
  return why;
}
