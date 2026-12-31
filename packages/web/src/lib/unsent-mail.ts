/**
 * Mails that could not be sent and stay on Home (GET /api/email/unsent, switch
 * FAILED_SEND_KEPT_ENABLED). Klorn never sends one again by itself: the person
 * opens it, or discards it. Once either is done the server's copy goes. If that
 * request fails, the id is remembered as done: its line does not come back, and
 * the next opening asks again. Ids only: mail text is never written to browser
 * storage.
 */

import type { UnsentMail } from "@klorn/contract";
import type { ReplyDraft } from "../app/email/[id]/types";
import type { ComposeDraft } from "../components/mail/compose-draft-store";
import type { ForwardDraft } from "../components/mail/forward-draft-store";
import { apiFetch } from "./api";
import { apiErrorStatus } from "./entitlement";

const KEY = "klorn.unsentDone.";

let done: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export const doneUnsent = (): ReadonlySet<string> => done;

export function subscribeUnsent(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function owed(userId: string): string[] {
  try {
    const ids: unknown = JSON.parse(window.localStorage.getItem(KEY + userId) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function remember(userId: string, ids: readonly string[]): void {
  try {
    if (ids.length > 0) window.localStorage.setItem(KEY + userId, JSON.stringify(ids));
    else window.localStorage.removeItem(KEY + userId);
  } catch {
    // Storage is blocked: this window still knows.
  }
}

async function dropOnServer(userId: string, id: string): Promise<void> {
  try {
    await apiFetch(`/api/email/unsent/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    // 404: it is gone already. Anything else is asked again at the next opening.
    if (apiErrorStatus(err) !== 404) return;
  }
  remember(
    userId,
    owed(userId).filter((other) => other !== id),
  );
}

/** Sent again, discarded, or back in its window: its line goes at once, then the server's copy. */
export function settleUnsent(userId: string | undefined, id: string | undefined): void {
  if (!userId || !id) return;
  remember(userId, [...new Set([...owed(userId), id])]);
  done = new Set([...done, id]);
  for (const listener of listeners) listener();
  void dropOnServer(userId, id);
}

/**
 * The words of these stand in a window of this page: after a refused send they
 * are back in it, and Home does not name the mail a second time. Not remembered:
 * once the page is gone so are the words, and the line comes back.
 */
export function wordsAreHere(id: string | undefined): void {
  if (!id) return;
  done = new Set([...done, id]);
  for (const listener of listeners) listener();
}

/** Answers written on Home (send-card.tsx) that were refused, by the mail they answer. */
const refused = new Map<string, string>();

export function tieRefused(sendId: string, id: string | undefined): void {
  if (id) refused.set(sendId, id);
}

export function isRefused(sendId: string): boolean {
  return refused.has(sendId);
}

export function takeRefused(sendId: string): string | undefined {
  const id = refused.get(sendId);
  refused.delete(sendId);
  return id;
}

/** At the opening: what was done before stays off the list, and is asked for once more. */
export function settleOwed(userId: string): void {
  const ids = owed(userId);
  if (ids.length === 0) return;
  done = new Set([...done, ...ids]);
  for (const listener of listeners) listener();
  for (const id of ids) void dropOnServer(userId, id);
}

export type UnsentWindow =
  | { kind: "compose"; draft: ComposeDraft }
  | { kind: "reply"; emailId: string; draft: ReplyDraft }
  | { kind: "forward"; emailId: string; draft: ForwardDraft };

/**
 * The window it was written in, with everything back in it but the files. What
 * that window cannot show (copies, an answer whose mail is gone) goes to the new
 * mail's window instead: what is sent is always what stands there.
 */
export function unsentWindow(mail: UnsentMail): UnsentWindow {
  const filesLost = mail.files.map((file) => file.name);
  const emailId = mail.reason === "EMAIL_NOT_FOUND" ? null : mail.answersEmailId;
  if (emailId && mail.kind === "forward" && mail.bcc.length === 0) {
    const { to, cc, note, id: unsentId } = mail;
    return {
      kind: "forward",
      emailId,
      draft: { to, cc: cc.join(", "), note: note ?? "", leftOut: [], unsentId },
    };
  }
  const copies = mail.cc.length + mail.bcc.length > 0;
  if (emailId && mail.kind !== "forward" && !copies) {
    const { to, subject, body, id: unsentId } = mail;
    return {
      kind: "reply",
      emailId,
      draft: { to, subject, body, candidateProfile: null, unsentId, filesLost },
    };
  }
  return {
    kind: "compose",
    draft: {
      from: mail.fromInboxId ?? "primary",
      to: mail.to,
      subject: mail.subject,
      body: mail.body,
      files: [],
      cc: mail.cc.join(", "),
      bcc: mail.bcc.join(", "),
      answers: mail.kind === "forward" ? undefined : (emailId ?? undefined),
      unsentId: mail.id,
      filesLost,
    },
  };
}
