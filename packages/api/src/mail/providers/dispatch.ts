/**
 * Provider dispatch for mail actions (Phase 1 of
 * docs/providers/multi-provider-plan.md).
 *
 * `mailActionsFor` answers "which action surface does this message's mailbox
 * have?" from a linked-inbox id: the primary inbox (null id) is always the
 * Google OAuth account, a linked row dispatches on its `provider` column, and
 * a missing row deliberately resolves to GOOGLE — the caller then follows its
 * normal not-connected path, which is the right behavior for a stale id.
 * (This subsumes the Phase 0b `isNonGoogleLinkedInbox` helper.)
 *
 * Callers that already hold the provider (e.g. from a joined row) skip the
 * lookup with `mailActionsForProvider`.
 */

import { imapActionsEnabled, imapMoveActionsEnabled, imapSendEnabled } from "../../config.js";
import { prisma } from "../../db.js";
import { IMAP_PRESET_KEYS, type ImapPresetKey } from "../imap-preset-keys.js";
import { enabledImapProviderKeys } from "../imap-providers.js";
import type { InboxProviderName } from "../inbox-credentials.js";
import { googleMailActions } from "./google.js";
import { imapMailActions } from "./imap.js";
import { imapMoveActions, type MoveSurface } from "./imap-moves.js";
import { imapSendActions } from "./imap-send.js";
import { outlookMailActions } from "./outlook.js";
import type { MailProviderActions } from "./types.js";
import { unsupportedMailActions } from "./unsupported.js";

/** One value per app-password preset, keyed by its provider. */
function presetRecord<T>(make: (key: ImapPresetKey) => T): Record<ImapPresetKey, T> {
  return Object.fromEntries(IMAP_PRESET_KEYS.map((key) => [key, make(key)])) as Record<
    ImapPresetKey,
    T
  >;
}

const ACTIONS_BY_PROVIDER: Readonly<Record<InboxProviderName, MailProviderActions>> = {
  GOOGLE: googleMailActions,
  NAVER: unsupportedMailActions("NAVER"),
  ICLOUD: unsupportedMailActions("ICLOUD"),
  // Phase 3C: real Graph-backed actions. Reachable only for OUTLOOK rows,
  // which can only exist once OUTLOOK_INBOX_ENABLED let a user link one.
  OUTLOOK: outlookMailActions,
  IMAP: unsupportedMailActions("IMAP"),
  // The Klorn address (step E1a): the database is the source of truth, and its
  // actions arrive with E2. Until then every action answers unsupported.
  KLORN: unsupportedMailActions("KLORN"),
  // The app-password presets (provider phase 2): unsupported unless an IMAP action
  // flag composes them below, exactly like NAVER and ICLOUD.
  ...presetRecord((key) => unsupportedMailActions(key)),
};

// The three opt-in action sets, each behind its own OFF flag and independent of the
// others:
//   - step B1, IMAP_ACTIONS_ENABLED: read/unread/star over IMAP flags;
//   - step B2, IMAP_MOVE_ACTIONS_ENABLED: archive, trash and their undo over MOVE;
//   - step B3, IMAP_SEND_ENABLED: send, drafts and reply headers over SMTP/IMAP.
// NAVER, ICLOUD and the app-password presets can have all three. Generic IMAP (step B4) can have the first two
// and only while GENERIC_IMAP_ENABLED is on as well (enabledImapProviderKeys()): it
// has NO send part, because a user-supplied SMTP endpoint is out of scope, so
// IMAP_SEND_ENABLED never changes a generic mailbox. Every combination is built
// once, on first use, so each call returns the same object and, with every flag
// off, the unchanged unsupported one.
const IMAP_PROVIDER_KEYS = ["NAVER", "ICLOUD", "IMAP", ...IMAP_PRESET_KEYS] as const;
type ImapKey = (typeof IMAP_PROVIDER_KEYS)[number];
// imap-send.ts does not export its surface type (another change edits that file).
type SendSurface = ReturnType<typeof imapSendActions>;

interface ImapFlagSet {
  actions: boolean;
  moves: boolean;
  send: boolean;
}

interface ImapParts {
  flags: MailProviderActions;
  moves: MoveSurface;
  /** Absent for a provider that has no SMTP endpoint (generic IMAP). */
  send?: SendSurface;
}

const IMAP_PARTS: Record<ImapKey, ImapParts> = {
  NAVER: {
    flags: imapMailActions("NAVER"),
    moves: imapMoveActions("NAVER"),
    send: imapSendActions("NAVER"),
  },
  ICLOUD: {
    flags: imapMailActions("ICLOUD"),
    moves: imapMoveActions("ICLOUD"),
    send: imapSendActions("ICLOUD"),
  },
  IMAP: { flags: imapMailActions("IMAP"), moves: imapMoveActions("IMAP") },
  ...presetRecord((key) => ({
    flags: imapMailActions(key),
    moves: imapMoveActions(key),
    send: imapSendActions(key),
  })),
};

const COMPOSED = new Map<string, MailProviderActions>();

/** The surface for one provider under one combination of the three flags (at least one is on). */
function composeImapActions(provider: ImapKey, on: ImapFlagSet): MailProviderActions {
  const cacheKey = `${provider}:${Number(on.actions)}${Number(on.moves)}${Number(on.send)}`;
  const cached = COMPOSED.get(cacheKey);
  if (cached) return cached;
  const parts = IMAP_PARTS[provider];
  // Each part overrides only its own actions, over a base that is either the B1
  // set (which is the unsupported stubs plus read/star) or the stubs alone.
  const composed: MailProviderActions = {
    ...(on.actions ? parts.flags : unsupportedMailActions(provider)),
    ...(on.moves ? parts.moves : {}),
    ...(on.send && parts.send ? parts.send : {}),
  };
  COMPOSED.set(cacheKey, composed);
  return composed;
}

function isImapKey(provider: InboxProviderName): provider is ImapKey {
  return (IMAP_PROVIDER_KEYS as readonly string[]).includes(provider);
}

function imapActionsFor(provider: InboxProviderName): MailProviderActions | undefined {
  if (!isImapKey(provider)) return undefined;
  // ICLOUD stays dark until ICLOUD_INBOX_ENABLED (the CASA surface freeze) and
  // generic IMAP until GENERIC_IMAP_ENABLED (its SSRF design awaits review): their
  // poll never selects their rows and their routes 404 while those flags are off,
  // and no action flag may open a door the freeze keeps shut.
  const enabledProviders: readonly string[] = enabledImapProviderKeys();
  if (!enabledProviders.includes(provider)) return undefined;
  const on = {
    actions: imapActionsEnabled(),
    moves: imapMoveActionsEnabled(),
    // A provider without a send part has nothing for this flag to turn on.
    send: imapSendEnabled() && IMAP_PARTS[provider].send !== undefined,
  };
  if (!on.actions && !on.moves && !on.send) return undefined;
  return composeImapActions(provider, on);
}

export function mailActionsForProvider(provider: InboxProviderName): MailProviderActions {
  // The flags are read per call (request time), so flipping any needs no
  // restart; with all off this returns the same unsupported object as before B1.
  return imapActionsFor(provider) ?? ACTIONS_BY_PROVIDER[provider];
}

export async function mailActionsFor(
  userId: string,
  linkedInboxAccountId: string | null | undefined,
): Promise<MailProviderActions> {
  if (!linkedInboxAccountId) return googleMailActions;
  const row = await prisma.linkedInboxAccount.findFirst({
    where: { id: linkedInboxAccountId, userId },
    select: { provider: true },
  });
  return mailActionsForProvider((row?.provider as InboxProviderName) ?? "GOOGLE");
}

/** Providers whose own surface sends (the primary Google account, Outlook through Graph). */
const NATIVE_SENDERS: ReadonlySet<string> = new Set(["GOOGLE", "OUTLOOK"]);

/**
 * Whether mail can leave Klorn from this account right now, without making a
 * call: the same answer mailActionsFor's `sendEmail` gives (an IMAP account only
 * while IMAP_SEND_ENABLED composes its SMTP send; generic IMAP and the Klorn
 * mailbox never). For a confirm screen that must not promise a send that would
 * come back unsupported (unsubscribe preview, PR5).
 */
export async function canSendFrom(
  userId: string,
  linkedInboxAccountId: string | null | undefined,
): Promise<boolean> {
  if (!linkedInboxAccountId) return primaryConnected(userId);
  const row = await prisma.linkedInboxAccount.findFirst({
    where: { id: linkedInboxAccountId, userId },
    select: { provider: true },
  });
  return providerCanSend((row?.provider as InboxProviderName | undefined) ?? "GOOGLE");
}

/** canSendFrom for a linked account whose provider the caller already holds. */
export function providerCanSend(provider: InboxProviderName): boolean {
  if (!isImapKey(provider)) return NATIVE_SENDERS.has(provider);
  return (
    (enabledImapProviderKeys() as readonly string[]).includes(provider) &&
    imapSendEnabled() &&
    IMAP_PARTS[provider].send !== undefined
  );
}

/**
 * Whether Google was ever connected and not removed. A person who signed up
 * without it has a primary address but no mailbox behind it. A connection that
 * ran out keeps its row: that account is there and needs reconnecting.
 */
async function primaryConnected(userId: string): Promise<boolean> {
  const token = await prisma.userToken.findFirst({
    where: { userId, provider: "google" },
    select: { id: true },
  });
  return token !== null;
}

/** The refusal for a send from an account canSendFrom says no to. */
export function cannotSendAnswer(linkedInboxAccountId: string | null | undefined): {
  error: string;
  code?: "SENDER_NOT_CONNECTED";
} {
  return linkedInboxAccountId
    ? { error: SEND_UNSUPPORTED_MESSAGE }
    : { error: SENDER_NOT_CONNECTED_MESSAGE, code: "SENDER_NOT_CONNECTED" };
}

const SENDER_NOT_CONNECTED_MESSAGE =
  "Google is not connected, so mail cannot leave from this account. Nothing was sent. Choose another account, or connect Google in Settings.";

export const SEND_UNSUPPORTED_MESSAGE =
  "This mailbox's provider does not support sending mail from Klorn yet.";
