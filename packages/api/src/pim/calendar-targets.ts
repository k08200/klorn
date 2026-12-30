/**
 * Which calendar an event is written to (calendar redesign Phase 0,
 * docs/design/redesign-2026-12/calendar.md §11, decision Q4).
 *
 * Klorn writes through the primary Google login only: a linked calendar account
 * holds a read-only grant (calendar.readonly, Calendars.Read, a CalDAV app
 * password used for reads), so its calendars are listed but never written. A
 * `CalendarRef` names an account ("primary" or a LinkedCalendarAccount id) and
 * one of its calendars; a write is allowed only to a calendar the primary
 * account's own calendar list marks as writable (owner or writer role), checked
 * live at write time — never to another user's account, never to a calendar id
 * the account merely knows of.
 *
 * The default for an event from a mail is "the inbox account's calendar": the
 * primary account's writable calendar whose id is that inbox's address (a work
 * calendar shared to the login with write access), else the primary calendar
 * with `fallback: true` so the client can say so.
 */

import type { CalendarAccountCalendars, CalendarRef, WritableCalendar } from "@klorn/contract";
import { prisma } from "../db.js";
import { classifyFailure } from "../public-failure.js";
import { logDbFailure } from "../report-db-failure.js";
import {
  calendarActionsForProvider,
  connectPrimaryCalendar,
  listLinkedCalendarAccounts,
} from "./calendar-providers/dispatch.js";
import {
  type CalendarSession,
  isCalendarUnsupported,
  type ProviderCalendar,
} from "./calendar-providers/types.js";

export const PRIMARY_ACCOUNT = "primary";
export const PRIMARY_CALENDAR_ID = "primary";

export function primaryRef(): CalendarRef {
  return { account: PRIMARY_ACCOUNT, calendarId: PRIMARY_CALENDAR_ID };
}

/** The longest provider calendar id taken from a request (Google's are far shorter). */
const MAX_CALENDAR_ID_LENGTH = 512;
const MAX_ACCOUNT_ID_LENGTH = 128;

/**
 * A `calendarRef` from a request body, shape-checked only. undefined when the
 * body has none; null when it has one that is malformed (the route answers 400).
 */
export function parseCalendarRef(value: unknown): CalendarRef | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const { account, calendarId } = value as { account?: unknown; calendarId?: unknown };
  if (typeof account !== "string" || typeof calendarId !== "string") return null;
  const a = account.trim();
  const c = calendarId.trim();
  if (!a || !c || a.length > MAX_ACCOUNT_ID_LENGTH || c.length > MAX_CALENDAR_ID_LENGTH) {
    return null;
  }
  // Control characters are never part of a calendar id.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to refuse them
  if (/[\u0000-\u001f\u007f]/.test(a + c)) return null;
  return { account: a, calendarId: c };
}

export function sameRef(a: CalendarRef, b: CalendarRef): boolean {
  return a.account === b.account && a.calendarId === b.calendarId;
}

function toWire(account: string, calendar: ProviderCalendar): WritableCalendar {
  return {
    ref: { account, calendarId: calendar.primary ? PRIMARY_CALENDAR_ID : calendar.id },
    name: calendar.name,
    color: calendar.color,
    foregroundColor: calendar.foregroundColor,
    primary: calendar.primary,
    timeZone: calendar.timeZone,
    writable: calendar.writable,
  };
}

/**
 * Every account of the user with the calendars Klorn can write to, coloured.
 * Linked accounts are read-only: listed with `readOnlyReason: "read_only"` and,
 * only when `includeReadOnly`, their calendars (each `writable: false`) — one
 * provider call per account, so the default answer costs one call in total.
 */
export async function listCalendarAccounts(
  userId: string,
  options: { includeReadOnly: boolean },
): Promise<CalendarAccountCalendars[]> {
  const accounts: CalendarAccountCalendars[] = [];

  const session = await connectPrimaryCalendar(userId);
  if (!session) {
    accounts.push(primaryEntry(null, "not_connected", []));
  } else {
    try {
      const calendars = (await session.listCalendars?.()) ?? [];
      const own = calendars.find((c) => c.primary);
      accounts.push(
        primaryEntry(
          own?.id ?? null,
          null,
          calendars.filter((c) => c.writable).map((c) => toWire(PRIMARY_ACCOUNT, c)),
        ),
      );
    } catch (err) {
      logDbFailure("[CALENDAR] calendar list failed", err, { ids: { userId } });
      accounts.push(primaryEntry(null, "unavailable", []));
    }
  }

  for (const linked of await listLinkedCalendarAccounts(userId)) {
    const entry: CalendarAccountCalendars = {
      account: linked.id,
      provider: linked.provider,
      email: linked.provider === "DEVICE" ? null : linked.email,
      readOnlyReason: "read_only",
      calendars: [],
    };
    if (options.includeReadOnly && !linked.needsReconnect) {
      entry.calendars = await readOnlyCalendarsOf(userId, linked);
    }
    accounts.push(entry);
  }
  return accounts;
}

function primaryEntry(
  email: string | null,
  readOnlyReason: CalendarAccountCalendars["readOnlyReason"],
  calendars: WritableCalendar[],
): CalendarAccountCalendars {
  return { account: PRIMARY_ACCOUNT, provider: "GOOGLE", email, readOnlyReason, calendars };
}

async function readOnlyCalendarsOf(
  userId: string,
  linked: Awaited<ReturnType<typeof listLinkedCalendarAccounts>>[number],
): Promise<WritableCalendar[]> {
  try {
    const session = await calendarActionsForProvider(linked.provider).connect({
      userId,
      linkedAccountId: linked.id,
      linked,
    });
    if (!session || isCalendarUnsupported(session) || !session.listCalendars) return [];
    const calendars = await session.listCalendars();
    // Whatever the provider says, a linked grant writes nothing from Klorn.
    return calendars.map((c) => toWire(linked.id, { ...c, writable: false }));
  } catch (err) {
    logDbFailure("[CALENDAR] linked calendar list failed", err, { ids: { userId } });
    return [];
  }
}

export type WriteTargetRefusal = {
  ok: false;
  status: 403 | 409 | 502;
  code:
    | "CALENDAR_NOT_YOURS"
    | "CALENDAR_READ_ONLY"
    | "CALENDAR_NOT_WRITABLE"
    | "CALENDAR_NOT_CONNECTED"
    | "CALENDAR_UNAVAILABLE";
  error: string;
};

export type WriteTarget =
  | { ok: true; ref: CalendarRef; fallback: boolean; session: CalendarSession | null }
  | WriteTargetRefusal;

const REFUSAL_TEXT: Record<WriteTargetRefusal["code"], string> = {
  CALENDAR_NOT_YOURS: "That calendar is not one of yours.",
  CALENDAR_READ_ONLY: "That calendar is read-only in Klorn.",
  CALENDAR_NOT_WRITABLE: "You cannot add events to that calendar.",
  CALENDAR_NOT_CONNECTED: "Google Calendar is not connected.",
  CALENDAR_UNAVAILABLE: "Could not reach your calendar right now. Please try again.",
};

function refuse(status: WriteTargetRefusal["status"], code: WriteTargetRefusal["code"]) {
  return { ok: false as const, status, code, error: REFUSAL_TEXT[code] };
}

/**
 * The calendar a request may write to. An explicit ref must name the primary
 * account (a linked account is the user's but read-only; anyone else's is
 * refused alike, without saying whether it exists) and a calendar its list marks
 * writable. With no ref, the source mail's inbox account decides (see the header).
 */
export async function resolveWriteTarget(
  userId: string,
  requested: CalendarRef | undefined,
  inboxAccountId: string | null,
): Promise<WriteTarget> {
  if (requested && requested.account !== PRIMARY_ACCOUNT) {
    // The dispatcher's listing is the user's own accounts, of every provider.
    const own = (await listLinkedCalendarAccounts(userId)).some((a) => a.id === requested.account);
    return own ? refuse(403, "CALENDAR_READ_ONLY") : refuse(403, "CALENDAR_NOT_YOURS");
  }

  const session = await connectPrimaryCalendar(userId);
  if (requested) {
    if (requested.calendarId === PRIMARY_CALENDAR_ID) {
      return { ok: true, ref: primaryRef(), fallback: false, session };
    }
    if (!session) return refuse(409, "CALENDAR_NOT_CONNECTED");
    let calendars: ProviderCalendar[];
    try {
      calendars = (await session.listCalendars?.()) ?? [];
    } catch (err) {
      logDbFailure("[CALENDAR] calendar list failed", err, { ids: { userId } });
      return refuse(502, "CALENDAR_UNAVAILABLE");
    }
    const match = calendars.find((c) => c.id === requested.calendarId);
    if (!match?.writable) return refuse(403, "CALENDAR_NOT_WRITABLE");
    return {
      ok: true,
      ref: match.primary ? primaryRef() : { account: PRIMARY_ACCOUNT, calendarId: match.id },
      fallback: false,
      session,
    };
  }

  const def = await defaultRefForInbox(userId, session, inboxAccountId);
  return { ok: true, ...def, session };
}

/**
 * The calendar "the inbox account's calendar" means for an event from a mail of
 * that inbox: the primary calendar for the primary inbox; for a linked inbox, the
 * primary account's writable calendar whose id is the inbox's address, else the
 * primary calendar with `fallback: true`. Never throws.
 */
export async function defaultRefForInbox(
  userId: string,
  session: CalendarSession | null,
  inboxAccountId: string | null,
): Promise<{ ref: CalendarRef; fallback: boolean }> {
  if (inboxAccountId === null || inboxAccountId === PRIMARY_ACCOUNT) {
    return { ref: primaryRef(), fallback: false };
  }
  try {
    const inbox = await prisma.linkedInboxAccount.findFirst({
      where: { id: inboxAccountId, userId },
      select: { email: true },
    });
    if (!inbox || !session?.listCalendars) return { ref: primaryRef(), fallback: true };
    const address = inbox.email.trim().toLowerCase();
    const calendars = await session.listCalendars();
    const match = calendars.find((c) => c.writable && c.id.toLowerCase() === address);
    if (!match) return { ref: primaryRef(), fallback: true };
    return {
      ref: match.primary ? primaryRef() : { account: PRIMARY_ACCOUNT, calendarId: match.id },
      fallback: false,
    };
  } catch (err) {
    logDbFailure("[CALENDAR] default calendar lookup failed", err, { ids: { userId } });
    return { ref: primaryRef(), fallback: true };
  }
}

/**
 * The inbox account of one of the user's own mails ("primary" or the
 * LinkedInboxAccount id), or undefined when the mail is not theirs.
 */
export async function inboxAccountOfEmail(
  userId: string,
  emailRef: string,
): Promise<{ emailId: string; inboxAccount: string } | undefined> {
  const email = await prisma.emailMessage.findFirst({
    where: { userId, OR: [{ id: emailRef }, { gmailId: emailRef }] },
    select: { id: true, linkedInboxAccountId: true },
  });
  if (!email) return undefined;
  return { emailId: email.id, inboxAccount: email.linkedInboxAccountId ?? PRIMARY_ACCOUNT };
}

/**
 * The calendar a synced Google event lives in, for an edit or a delete: the
 * hinted one first, then primary, then the account's other writable calendars.
 * Phase 0 stores no calendar id on CalendarEvent (no schema change), so an event
 * written to a secondary calendar is found by asking. null when no writable
 * calendar has it (the caller then keeps the older primary-only behaviour).
 */
export async function locateEventCalendar(
  session: CalendarSession,
  eventId: string,
  hint?: string,
): Promise<string | null> {
  if (!session.hasEvent) return PRIMARY_CALENDAR_ID;
  const tried = new Set<string>();
  const ask = async (calendarId: string) => {
    if (tried.has(calendarId)) return false;
    tried.add(calendarId);
    return session.hasEvent?.(calendarId, eventId) ?? false;
  };
  if (hint && (await ask(hint))) return hint;
  if (await ask(PRIMARY_CALENDAR_ID)) return PRIMARY_CALENDAR_ID;
  const calendars = await otherCalendars(session);
  for (const c of calendars.filter((x) => x.writable && !x.primary).slice(0, MAX_PROBED)) {
    if (await ask(c.id)) return c.id;
  }
  return null;
}

/**
 * The account's calendars, or none when the grant may not list them (it holds
 * calendar.events without calendar.readonly). A quota refusal, a 5xx and a
 * timeout still throw: then nobody knows where the event is.
 */
async function otherCalendars(session: CalendarSession): Promise<readonly ProviderCalendar[]> {
  try {
    return (await session.listCalendars?.()) ?? [];
  } catch (err) {
    if (classifyFailure(err) === "PROVIDER_SCOPE_MISSING") return [];
    throw err;
  }
}

/** Secondary calendars probed for an event before giving up. */
const MAX_PROBED = 10;
