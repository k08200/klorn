/**
 * readBusyStrict: the busy time across EVERY calendar source the user has, or
 * "could not read" (unattended-appointments plan, rule 5). Not wired to any
 * caller yet; booking will be its first user.
 *
 * Sources, in order:
 * - every linked calendar account, whatever its state. iCloud, NAVER and device
 *   calendars are not read yet, and Outlook is read only while its flags are on,
 *   so any of them otherwise makes the whole read unreadable; a linked account
 *   waiting for reconnection does too.
 * - the user's Google login (UserToken), when there is one. A login that exists
 *   but can't be used is unreadable, never skipped.
 * - each linked account in the order it was linked: Google through the strict
 *   Google reader, Outlook through the strict Outlook reader.
 * - Klorn's own local events (rows). These alone are not a calendar: with no
 *   external calendar at all the answer is "no-calendars".
 *
 * Nothing here marks, flags or deletes a connection; a failure is only a reason.
 */

import type { CalendarProvider } from "@prisma/client";
import { google } from "googleapis";
import { outlookCalendarEnabled } from "../../config.js";
import { prisma } from "../../db.js";
import { buildLinkedCalendarClient, getAuthedClient } from "../../mail/gmail.js";
import { withToken } from "../calendar-providers/outlook.js";
import { graphRequest } from "../calendar-providers/outlook-graph.js";
import {
  createOutlookCalendarTokenSource,
  type OutlookCalendarTokenSource,
} from "../calendar-providers/outlook-token.js";
import {
  DEFAULT_READ_BUDGET_MS,
  type GoogleBusyApi,
  readGoogleBusyStrict,
} from "./google-busy-strict.js";
import { type OutlookBusyApi, readOutlookBusyStrict } from "./outlook-busy-strict.js";
import {
  type BusyWindow,
  type ExcludedEvent,
  failureReason,
  type ReadCalendar,
  type StrictBusyInterval,
  type StrictBusyResult,
  unreadable,
} from "./types.js";

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 62;
const PRIMARY_SOURCE = "google:primary";
const LOCAL_SOURCE = "local";
const LOCAL_CALENDAR_ID = "local";

export interface StrictLinkedAccount {
  id: string;
  provider: CalendarProvider;
  needsReconnect: boolean;
}

export interface LocalEventRow {
  id: string;
  startTime: Date;
  endTime: Date;
}

export interface StrictBusyDeps {
  /** "none": the user has no Google login; null: there is one but it can't be used. */
  primaryGoogle(userId: string): Promise<GoogleBusyApi | "none" | null>;
  linkedAccounts(userId: string): Promise<StrictLinkedAccount[]>;
  linkedGoogle(userId: string, account: StrictLinkedAccount): Promise<GoogleBusyApi | null>;
  linkedOutlook(userId: string, account: StrictLinkedAccount): Promise<OutlookBusyApi | null>;
  /** Whether Outlook calendars are switched on (read per call, so a flip needs no restart). */
  outlookEnabled(): boolean;
  localEvents(userId: string, window: BusyWindow): Promise<LocalEventRow[]>;
}

export interface StrictBusyOptions {
  exclude?: readonly ExcludedEvent[];
}

export async function readBusyStrict(
  userId: string,
  window: BusyWindow,
  options: StrictBusyOptions = {},
  deps: StrictBusyDeps = defaultDeps,
): Promise<StrictBusyResult> {
  if (!validWindow(window)) return unreadable("window", "bad-window");
  const exclude = options.exclude ?? [];
  // One deadline for the whole read, across every account.
  const deadline = Date.now() + DEFAULT_READ_BUDGET_MS;

  let accounts: StrictLinkedAccount[];
  try {
    accounts = await deps.linkedAccounts(userId);
  } catch (err) {
    return unreadable("linked", failureReason(err));
  }
  const blocked = firstUnreadableAccount(accounts, deps.outlookEnabled());
  if (blocked) return blocked;

  let primary: GoogleBusyApi | "none" | null;
  try {
    primary = await deps.primaryGoogle(userId);
  } catch (err) {
    return unreadable(PRIMARY_SOURCE, failureReason(err));
  }
  if (primary === null) return unreadable(PRIMARY_SOURCE, "not-connected");
  if (primary === "none" && accounts.length === 0) return unreadable("calendars", "no-calendars");

  const busy: StrictBusyInterval[] = [];
  const read: ReadCalendar[] = [];
  const readers: Array<() => Promise<StrictBusyResult>> = [
    ...(primary === "none"
      ? []
      : [() => readOneGoogle(PRIMARY_SOURCE, async () => primary, window, exclude, deadline)]),
    ...accounts.map(
      (account) => () => readLinked(deps, userId, account, window, exclude, deadline),
    ),
  ];
  for (const readOne of readers) {
    const result = await readOne();
    if (!result.ok) return result;
    busy.push(...result.busy);
    read.push(...result.read);
  }

  const local = await readLocal(deps, userId, window, exclude);
  if (!local.ok) return local;
  busy.push(...local.busy);
  read.push(...local.read);

  return { ok: true, busy: [...busy].sort((a, b) => a.start.getTime() - b.start.getTime()), read };
}

function validWindow({ timeMin, timeMax }: BusyWindow): boolean {
  const min = timeMin.getTime();
  const max = timeMax.getTime();
  if (Number.isNaN(min) || Number.isNaN(max) || min >= max) return false;
  return max - min <= MAX_WINDOW_DAYS * DAY_MS;
}

/** CalDAV and device calendars aren't read yet, nor Outlook while it is off; an account awaiting reconnection can't be. */
function firstUnreadableAccount(
  accounts: readonly StrictLinkedAccount[],
  outlookEnabled: boolean,
): StrictBusyResult | null {
  for (const account of accounts) {
    const source = linkedSource(account);
    const readable =
      account.provider === "GOOGLE" || (account.provider === "OUTLOOK" && outlookEnabled);
    if (!readable) return unreadable(source, "unsupported");
    if (account.needsReconnect) return unreadable(source, "needs-reconnect");
  }
  return null;
}

function linkedSource(account: StrictLinkedAccount): string {
  return `${account.provider.toLowerCase()}:${account.id}`;
}

/** One linked account through its provider's strict reader (only Google and Outlook get this far). */
function readLinked(
  deps: StrictBusyDeps,
  userId: string,
  account: StrictLinkedAccount,
  window: BusyWindow,
  exclude: readonly ExcludedEvent[],
  deadline: number,
): Promise<StrictBusyResult> {
  const source = linkedSource(account);
  if (account.provider === "OUTLOOK") {
    return readOneOutlook(
      source,
      () => deps.linkedOutlook(userId, account),
      window,
      exclude,
      deadline,
    );
  }
  return readOneGoogle(source, () => deps.linkedGoogle(userId, account), window, exclude, deadline);
}

async function readOneOutlook(
  source: string,
  connect: () => Promise<OutlookBusyApi | null>,
  window: BusyWindow,
  exclude: readonly ExcludedEvent[],
  deadline: number,
): Promise<StrictBusyResult> {
  let api: OutlookBusyApi | null;
  try {
    api = await connect();
  } catch (err) {
    return unreadable(source, failureReason(err));
  }
  if (!api) return unreadable(source, "not-connected");
  return readOutlookBusyStrict(api, source, window, exclude, deadline);
}

async function readOneGoogle(
  source: string,
  connect: () => Promise<GoogleBusyApi | null>,
  window: BusyWindow,
  exclude: readonly ExcludedEvent[],
  deadline: number,
): Promise<StrictBusyResult> {
  let api: GoogleBusyApi | null;
  try {
    api = await connect();
  } catch (err) {
    return unreadable(source, failureReason(err));
  }
  if (!api) return unreadable(source, "not-connected");
  return readGoogleBusyStrict(api, source, window, exclude, deadline);
}

async function readLocal(
  deps: StrictBusyDeps,
  userId: string,
  window: BusyWindow,
  exclude: readonly ExcludedEvent[],
): Promise<StrictBusyResult> {
  let rows: LocalEventRow[];
  try {
    rows = await deps.localEvents(userId, window);
  } catch (err) {
    return unreadable(LOCAL_SOURCE, failureReason(err));
  }
  const excluded = new Set(
    exclude.filter((entry) => entry.source === LOCAL_SOURCE).map((entry) => entry.eventId),
  );
  const busy = rows
    .filter((row) => !excluded.has(row.id))
    .map((row) => ({ start: row.startTime, end: row.endTime, source: LOCAL_SOURCE }));
  return {
    ok: true,
    busy,
    read: [{ source: LOCAL_SOURCE, calendarId: LOCAL_CALENDAR_ID, via: "rows" }],
  };
}

type GoogleAuth = InstanceType<typeof google.auth.OAuth2>;

/** The real Calendar v3 client, narrowed to what the strict reader calls. */
function googleBusyApi(auth: GoogleAuth): GoogleBusyApi {
  const api = google.calendar({ version: "v3", auth });
  return {
    calendarList: { list: (params, options) => api.calendarList.list(params, options) },
    freebusy: { query: (params, options) => api.freebusy.query(params, options) },
    events: { list: (params, options) => api.events.list(params, options) },
  };
}

/** Graph GETs with the account's token (one renewal on a 401), times answered in UTC. */
function outlookBusyApi(tokens: OutlookCalendarTokenSource): OutlookBusyApi {
  return {
    get: (url, timeoutMs) =>
      withToken(tokens, (token) =>
        graphRequest<unknown>(token, url, { method: "GET", timeZone: "UTC", timeoutMs }),
      ),
  };
}

const defaultDeps: StrictBusyDeps = {
  async primaryGoogle(userId) {
    const login = await prisma.userToken.findFirst({
      where: { userId, provider: "google" },
      select: { id: true },
    });
    if (!login) return "none";
    // markUnusable: false: a read never blanks the login or notifies the user.
    const auth = await getAuthedClient(userId, { markUnusable: false });
    return auth ? googleBusyApi(auth) : null;
  },
  linkedAccounts(userId) {
    return prisma.linkedCalendarAccount.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { id: true, provider: true, needsReconnect: true },
    });
  },
  async linkedGoogle(userId, account) {
    const row = await prisma.linkedCalendarAccount.findFirst({
      where: { id: account.id, userId, provider: "GOOGLE" },
      select: { id: true, email: true, accessToken: true, refreshToken: true, expiresAt: true },
    });
    if (!row) return null;
    const linked = buildLinkedCalendarClient(userId, row, { markUnusable: false });
    return linked ? googleBusyApi(linked.client) : null;
  },
  async linkedOutlook(userId, account) {
    const row = await prisma.linkedCalendarAccount.findFirst({
      where: { id: account.id, userId, provider: "OUTLOOK" },
    });
    if (!row) return null;
    // markUnusable: false: unusable tokens are a reason here, never a reconnect flag.
    const tokens = createOutlookCalendarTokenSource(userId, row, { markUnusable: false });
    return tokens ? outlookBusyApi(tokens) : null;
  },
  outlookEnabled: outlookCalendarEnabled,
  localEvents(userId, window) {
    // All-day local rows count as busy: rows record no free/busy, and the safe
    // side of an unknown is busy.
    return prisma.calendarEvent.findMany({
      where: {
        userId,
        provider: "LOCAL",
        sourceAccountId: null,
        startTime: { lt: window.timeMax },
        endTime: { gt: window.timeMin },
      },
      select: { id: true, startTime: true, endTime: true },
    });
  },
};
