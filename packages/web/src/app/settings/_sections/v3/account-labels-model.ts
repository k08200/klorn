/**
 * Account labels (mail.md J5, README §2.1): the user's own short name for each
 * connected mailbox ("Work", "Naver"), shown wherever the account appears.
 * Asked once at first run and edited in Settings → Accounts. Pure, so the api
 * vitest suite pins it (web-settings-v3.test.ts).
 *
 * Wire: `GET /api/email/inboxes` carries `label`; `PATCH /api/email/inboxes/label`
 * `{ inbox: "primary" | <linked id>, label: string | null }` saves one (MAIL_V3).
 */

import type { InboxLabelRequest, InboxOption, InboxProvider } from "@klorn/contract";

/** Server limit (packages/api INBOX_LABEL_MAX_CHARS). */
export const ACCOUNT_LABEL_MAX = 24;

export interface AccountLabelRow {
  /** The PATCH `inbox` value: "primary" or the linked inbox id. */
  inbox: string;
  email: string | null;
  provider: InboxProvider;
  /** The saved label, or null when the address is shown. */
  label: string | null;
  /** What the account is called with no label of its own (input placeholder). */
  fallback: string;
}

const PROVIDER_NAMES: Record<InboxProvider, string> = {
  GOOGLE: "Gmail",
  OUTLOOK: "Outlook",
  NAVER: "Naver",
  ICLOUD: "iCloud",
  IMAP: "IMAP",
  KLORN: "Klorn",
  DAUM: "Daum",
  KAKAO: "Kakao",
  YAHOO: "Yahoo",
  AOL: "AOL",
  FASTMAIL: "Fastmail",
  ZOHO: "Zoho",
  ZOHOPRO: "Zoho",
};

/**
 * The name an unlabelled account goes by (README §2.1: skipping leaves the
 * Gmail local part, or the provider's name): Gmail → the part before the @,
 * every other provider → its own name.
 */
export function fallbackAccountName(provider: InboxProvider, email: string | null): string {
  if (provider === "GOOGLE") {
    const local = email?.split("@")[0]?.trim();
    if (local) return local.slice(0, ACCOUNT_LABEL_MAX);
  }
  return PROVIDER_NAMES[provider] ?? provider;
}

/**
 * One row per connected mailbox, primary first, as the server lists them. The
 * primary address of a person who never connected Google (`canSend: false`) is
 * their sign-in, not a mailbox: nothing to name.
 */
export function accountLabelRows(inboxes: readonly InboxOption[]): AccountLabelRow[] {
  return inboxes
    .filter((inbox) => (inbox.kind === "primary" ? inbox.canSend !== false : inbox.id))
    .map((inbox) => ({
      inbox: inbox.kind === "primary" || !inbox.id ? "primary" : inbox.id,
      email: inbox.email,
      provider: inbox.provider,
      label: inbox.label ?? null,
      fallback: fallbackAccountName(inbox.provider, inbox.email),
    }));
}

export type LabelCheck = { ok: true; label: string | null } | { ok: false; reason: "tooLong" };

// Control characters (C0, DEL, C1): the server refuses them, and so do we.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * What a typed label saves as: trimmed, control characters dropped, "" →
 * null (clears it). Longer than the server allows is refused, not cut, so the
 * user sees why. Length counts characters, not UTF-16 units ("회사" is 2).
 */
export function checkAccountLabel(raw: string): LabelCheck {
  const label = raw.replace(CONTROL, "").trim();
  if (!label) return { ok: true, label: null };
  if ([...label].length > ACCOUNT_LABEL_MAX) return { ok: false, reason: "tooLong" };
  return { ok: true, label };
}

/**
 * The PATCH bodies a set of drafts needs: only accounts whose draft differs
 * from the saved label. A draft that fails `checkAccountLabel` is left out
 * (the form shows its error instead). Drafts are keyed by `inbox`; an account
 * without a draft is untouched.
 */
export function labelChanges(
  rows: readonly AccountLabelRow[],
  drafts: Readonly<Record<string, string>>,
): InboxLabelRequest[] {
  const changes: InboxLabelRequest[] = [];
  for (const row of rows) {
    const draft = drafts[row.inbox];
    if (draft === undefined) continue;
    const checked = checkAccountLabel(draft);
    if (!checked.ok) continue;
    if (checked.label === row.label) continue;
    changes.push({ inbox: row.inbox, label: checked.label });
  }
  return changes;
}

/** The PATCH answered 404: the server is older than labels or MAIL_V3 is off. */
export function labelsUnavailable(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("API 404");
}
