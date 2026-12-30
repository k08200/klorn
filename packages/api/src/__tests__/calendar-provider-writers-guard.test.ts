/**
 * C1/C2 expand-phase guard. Prisma gives CalendarEvent.provider and sourceKey
 * defaults (so the previous release keeps working while the migration and the
 * new code overlap), which means the compiler no longer forces every writer to
 * set them. This scan does: every code path that creates or upserts a
 * CalendarEvent, or creates a LinkedCalendarAccount, must state its source, and
 * every module that reads CalendarEvent rows is accounted for, because since
 * C2 one event can be two rows (primary + linked calendar).
 *
 * A reader that is not in a list below fails the last describe: that is the
 * point of it. Decide whether the new reader dedupes (DEDUPED), is unaffected by
 * a duplicate (UNAFFECTED), or returns every row on purpose (EXPORTS_EVERYTHING).
 * Since C7 the lists, counts and capped reads that used to be C2 gaps go through
 * pim/calendar-read.ts, the one read path, and no longer read the table themselves.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { posixRelative } from "./helpers/posix-relative.js";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROWS_MODULE = "pim/calendar-rows.ts";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

const files = sourceFiles(srcDir).map((full) => ({
  path: posixRelative(srcDir, full),
  text: readFileSync(full, "utf8"),
}));

/** The text of each call to `pattern`, up to the next statement-ish boundary. */
function callWindows(text: string, pattern: RegExp): string[] {
  const windows: string[] = [];
  for (const match of text.matchAll(pattern)) {
    windows.push(text.slice(match.index ?? 0, (match.index ?? 0) + 900));
  }
  return windows;
}

const EVENT_WRITE = /\bcalendarEvent\s*\.\s*(create|createMany|upsert)\s*\(/g;
const ACCOUNT_WRITE = /\.linkedCalendarAccount\.(create|createMany|upsert)\(/g;
const STATES_SOURCE = /provider:|\b\w*[eE]ventSource\w*\(/;

describe("every CalendarEvent writer states its provider", () => {
  const writers = files.filter((f) => callWindows(f.text, EVENT_WRITE).length > 0);

  it("finds the known writers (so this guard cannot pass by scanning nothing)", () => {
    expect(writers.map((f) => f.path).sort()).toEqual([
      "agentcore/tool-executor.ts",
      "auth.ts",
      "pim/calendar-rows.ts",
      "routes/calendar.ts",
    ]);
  });

  it.each(
    writers.map((f) => [f.path, f]),
  )("%s sets provider on every create/upsert", (_p, file) => {
    const { text } = file as (typeof files)[number];
    for (const window of callWindows(text, EVENT_WRITE)) {
      expect(window).toMatch(STATES_SOURCE);
    }
  });

  it("the Google sync upsert exists in exactly one place", () => {
    const upserters = files.filter((f) => /\bcalendarEvent\s*\.\s*upsert\s*\(/.test(f.text));
    expect(upserters.map((f) => f.path)).toEqual([ROWS_MODULE]);
  });

  it("the linked-calendar upsert exists in exactly one place too", () => {
    const linkedWriters = files.filter((f) => /upsertLinkedEventRow\(/.test(f.text));
    expect(linkedWriters.map((f) => f.path).sort()).toEqual([ROWS_MODULE, "pim/calendar-sync.ts"]);
  });

  it.each([
    "automation-scheduler.ts",
    "routes/auth.ts",
    "routes/calendar.ts",
  ])("%s syncs the primary calendar through syncPrimaryCalendarWindow", (path) => {
    const file = files.find((f) => f.path === path);
    expect(file?.text).toContain("syncPrimaryCalendarWindow(");
  });

  it("the batch insert of linked rows is reached only by the device snapshot (C6)", () => {
    const callers = files.filter((f) => /createLinkedEventRows\(/.test(f.text));
    expect(callers.map((f) => f.path).sort()).toEqual([
      "pim/calendar-rows.ts",
      "pim/device-calendar/device-ingest.ts",
    ]);
  });

  it("the shared sync module is what reaches the row upserts", () => {
    const sync = files.find((f) => f.path === "pim/calendar-sync.ts");
    expect(sync?.text).toContain("upsertGoogleEventRow(");
    expect(sync?.text).toContain("upsertLinkedEventRow(");
  });

  it("no code outside the rows module builds a linked row's identity by hand", () => {
    // DriveFile has a `sourceKey` of its own (D2), guarded by
    // drive-file-guard.test.ts. Exactly the drive files that name that field are
    // exempt, and none of them touches a calendar row.
    const DRIVE_SOURCE_KEY_FILES = [
      "drive/drive-read.ts",
      "drive/drive-rows.ts",
      // D5c: names the account whose rows it counts (connectedAccountRows).
      "drive/google-drive-picker.ts",
      // D5d: names the account whose rows it refreshes (connectedAccountFiles).
      "drive/google-drive-refresh.ts",
      "drive/klorn-drive-read.ts",
      "drive/klorn-upload.ts",
      "drive/providers/types.ts",
      // D4: the summary's source row and the connector it dispatches to.
      "drive/summary-run.ts",
      "drive/summary-source.ts",
      "routes/drive.ts",
    ];
    const naming = files.filter((f) => /\bsourceKey\s*:/.test(f.text)).map((f) => f.path);
    const handBuilt = naming.filter(
      (path) => path !== ROWS_MODULE && !DRIVE_SOURCE_KEY_FILES.includes(path),
    );
    expect(handBuilt).toEqual([]);
    for (const path of DRIVE_SOURCE_KEY_FILES) {
      // No stale entry, and the exemption cannot hide a calendar write.
      expect(naming).toContain(path);
      expect(files.find((f) => f.path === path)?.text).not.toMatch(/\bcalendarEvent\b/);
    }
  });
});

describe("every LinkedCalendarAccount writer states its provider", () => {
  // The Google link-calendar upsert left the OAuth callback (routes/auth.ts) for
  // the session-bound completion (routes/google-link-finish.ts).
  it("routes/google-link-finish.ts link-calendar upsert names provider GOOGLE in both the key and the create", () => {
    const auth = files.find((f) => f.path === "routes/google-link-finish.ts");
    const windows = callWindows(auth?.text ?? "", ACCOUNT_WRITE);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toContain("userId_provider_email");
    expect(windows[0]).toMatch(/create:\s*\{[^}]*provider:\s*"GOOGLE"/);
  });

  it("routes/outlook-calendar-link.ts link-calendar upsert names provider OUTLOOK in both the key and the create (C4)", () => {
    const outlook = files.find((f) => f.path === "routes/outlook-calendar-link.ts");
    const windows = callWindows(outlook?.text ?? "", ACCOUNT_WRITE);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatch(/userId_provider_email:\s*\{[^}]*provider:\s*"OUTLOOK"/);
    expect(windows[0]).toMatch(/create:\s*\{[^}]*provider:\s*"OUTLOOK"/);
  });

  it("routes/caldav-calendar.ts link upsert names the registry's provider in both the key and the create (C3)", () => {
    const caldav = files.find((f) => f.path === "routes/caldav-calendar.ts");
    const windows = callWindows(caldav?.text ?? "", ACCOUNT_WRITE);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatch(/userId_provider_email:\s*\{[^}]*provider:\s*config\.provider/);
    expect(windows[0]).toMatch(/create:\s*\{[^}]*provider:\s*config\.provider/);
    // The provider comes from the pinned registry, never from the request body.
    expect(caldav?.text).toContain("const config = CALDAV_PROVIDERS[provider];");
  });

  it("pim/device-calendar/device-ingest.ts source upsert names provider DEVICE in both the key and the create (C6)", () => {
    const ingest = files.find((f) => f.path === "pim/device-calendar/device-ingest.ts");
    const windows = callWindows(ingest?.text ?? "", ACCOUNT_WRITE);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatch(/userId_provider_email:\s*\{[^}]*provider:\s*"DEVICE"/);
    expect(windows[0]).toMatch(/create:\s*\{[^}]*provider:\s*"DEVICE"/);
  });

  it("no other module creates a LinkedCalendarAccount", () => {
    const writers = files.filter((f) => callWindows(f.text, ACCOUNT_WRITE).length > 0);
    expect(writers.map((f) => f.path).sort()).toEqual([
      "pim/device-calendar/device-ingest.ts",
      "routes/caldav-calendar.ts",
      "routes/google-link-finish.ts",
      "routes/outlook-calendar-link.ts",
    ]);
  });
});

describe("Google-only LinkedCalendarAccount readers filter on provider", () => {
  const READ = /\.linkedCalendarAccount\.(findMany|findFirst|findUnique|count)\(/g;
  // The key-rotation sweep reads every provider on purpose: it re-encrypts all
  // secrets, whatever the provider. So does the dispatcher: it reads a row's
  // provider to choose the implementation.
  // The source label reads an account's email by id, for a row that already
  // names it: provider-agnostic on purpose, it only labels. The co-attendance
  // store reads every linked account's address so none of the user's own
  // addresses is ever counted as a contact (a DEVICE row's `device:` key is not
  // an address and is dropped).
  const ALL_PROVIDER_READERS = [
    "scripts/reencrypt-tokens.ts",
    "pim/calendar-providers/dispatch.ts",
    "pim/calendar-source-label.ts",
    "pim/coattendance/coattendance-store.ts",
    // The strict busy read lists every provider's accounts so that one it cannot
    // read fails the whole read; only GOOGLE rows ever reach a Google client.
    "pim/busy-strict/read-busy-strict.ts",
  ];

  it("finds the known readers (so this guard cannot pass by scanning nothing)", () => {
    const readers = files.filter((f) => callWindows(f.text, READ).length > 0);
    expect(readers.map((f) => f.path).sort()).toEqual([
      // Reads GOOGLE rows' tokens to revoke them at Google, and counts GOOGLE
      // rows of an address for the shared-grant check.
      "auth/google-grant-revoke.ts",
      // The co-attendance reader's gate: does the user have any non-GOOGLE
      // calendar the store does not count (doc §3(2), condition 5).
      "judge/v3/relationship-coattendance.ts",
      "pim/busy-strict/read-busy-strict.ts",
      "pim/calendar-providers/dispatch.ts",
      "pim/calendar-providers/outlook-token.ts", // re-reads one OUTLOOK row after a refresh race
      "pim/calendar-source-label.ts",
      "pim/coattendance/coattendance-sources.ts", // GOOGLE rows' co-attendance markers
      "pim/coattendance/coattendance-store.ts",
      "pim/device-calendar/device-ingest.ts",
      "pim/device-calendar/device-sources.ts",
      "pim/linked-calendar-unlink.ts",
      "routes/auth.ts",
      "routes/caldav-calendar.ts",
      "routes/outlook-calendar-link.ts",
      "scripts/reencrypt-tokens.ts",
    ]);
  });

  it("every other reader names a provider, so a CalDAV or Outlook row never reaches Google code", () => {
    const offenders = files
      .filter((f) => !ALL_PROVIDER_READERS.includes(f.path))
      .flatMap((f) => callWindows(f.text, READ).map((window) => ({ path: f.path, window })))
      .filter(({ window }) => !/provider:/.test(window.slice(0, 300)))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });
});

describe("CalendarEvent readers: one event can be two rows (C2)", () => {
  const READ =
    /\bcalendarEvent\s*\.\s*(findMany|findFirst|findUnique|count|aggregate|groupBy|findFirstOrThrow|findUniqueOrThrow)\s*\(/g;
  const readerPaths = files
    .filter((f) => callWindows(f.text, READ).length > 0)
    .map((f) => f.path)
    .sort();

  // Lists or counts events for a person or a notification: they dedupe by
  // (provider, externalId) through pim/calendar-dedupe.ts, directly or (the C7
  // read path) for every reader that used to be a known gap.
  const DEDUPED = [
    "agentcore/agent-context.ts",
    "agentcore/proactive-actions.ts",
    "mail/meeting-context.ts",
    "pim/calendar-read.ts",
    // A year's days and counts: five columns, not the rows the read path selects.
    "pim/calendar-busy-days.ts",
    // Up next (calendar redesign Phase 0): its own read for the meeting link
    // the shared read path does not select, deduped like the others.
    "pim/calendar-next.ts",
    "pim/focus-digest.ts",
    "pim/inbox-summary.ts",
    "routes/calendar.ts",
  ];
  // Only ask "is this time busy?", fetch one row by id, or delete an account's
  // own rows: a duplicate row changes nothing, and a linked calendar's event
  // SHOULD block the slot. attention-calendar-visibility.ts asks only which of a
  // list of event ids are visible (C4: the kill switch for mirrored attention items).
  const UNAFFECTED = [
    "mail/second-look-read.ts", // is there any event at that hour: yes or no
    "background.ts", // the meeting push's target: the user's primary row for one Google event id
    "agentcore/receipt-undo.ts", // a receipt undo: the user's primary row for the one event Klorn created
    "agentcore/tool-executor.ts",
    "notify/channel-delivery-log.ts", // a desktop receipt's owner check: one row by id, its id only
    "pim/attention-calendar-visibility.ts",
    "notify/notification-prefs.ts",
    "pim/calendar-cancellation.ts", // removes the rows Google named as cancelled, scoped to one source
    "pim/calendar-window-reconcile.ts", // C3: removes one CalDAV account's rows a complete window listing lacks
    "pim/device-calendar/device-ingest.ts", // C6: reconciles one device calendar's own rows with its snapshot
    "pim/linked-calendar-unlink.ts",
    "pim/meeting-prep-pack.ts",
    "pim/meeting-stored-fallback.ts", // the start ring's fallback: primary Google rows only (no linked copy)
    "pim/team-availability.ts",
    "org/org-availability.ts", // a co-member's busy times under their free/busy grant
    "pim/busy-strict/read-busy-strict.ts", // strict busy read: Klorn's LOCAL rows only, busy or not
    "routes/chat-conversations.ts", // a chat question's event context: one row by id
    "routes/calendar-rsvp.ts", // answering an invitation: one primary row by id
  ];
  // Returns every row on purpose.
  const EXPORTS_EVERYTHING = [
    "routes/core.ts", // GDPR export (GET /api/user/me/export): every row is exported
  ];

  it("finds the readers (so this guard cannot pass by scanning nothing)", () => {
    expect(readerPaths.length).toBeGreaterThan(8);
  });

  it("every reader is either deduped, unaffected by a duplicate, or exports everything on purpose", () => {
    const accounted = new Set([...DEDUPED, ...UNAFFECTED, ...EXPORTS_EVERYTHING]);
    expect(readerPaths.filter((path) => !accounted.has(path))).toEqual([]);
  });

  it("the lists above name no module that has stopped reading events", () => {
    const stale = [...DEDUPED, ...UNAFFECTED, ...EXPORTS_EVERYTHING].filter(
      (path) => !readerPaths.includes(path),
    );
    expect(stale).toEqual([]);
  });

  // Exempt from the kill switch on purpose: the GDPR export returns every row the
  // system holds, unlink deletes an account's own rows, the cancelled-event
  // removal (its own module, C2b) deletes the rows of the one source whose scan
  // named them, and the CalDAV window reconcile (C3) deletes the rows of the one
  // account whose complete listing no longer has them (behind its own flag). The
  // device snapshot (C6) reads only its own source's rows, to reconcile them with
  // the snapshot the device just sent (its route is dark while its flag is off).
  const EXEMPT_FROM_KILL_SWITCH = [
    "routes/core.ts",
    "pim/calendar-cancellation.ts",
    "pim/calendar-window-reconcile.ts",
    "pim/device-calendar/device-ingest.ts",
    "pim/linked-calendar-unlink.ts",
  ];

  describe("kill switch: with LINKED_CALENDAR_SYNC_ENABLED off, every reader excludes linked rows", () => {
    const scoped = readerPaths.filter((path) => !EXEMPT_FROM_KILL_SWITCH.includes(path));

    it.each(
      scoped,
    )("%s scopes every list, count and first-row query with calendarSourceScope()", (path) => {
      const file = files.find((f) => f.path === path);
      const listReads = callWindows(
        file?.text ?? "",
        /\bcalendarEvent\s*\.\s*(findMany|findFirst|count|aggregate|groupBy|findFirstOrThrow)\s*\(/g,
      );
      for (const window of listReads) {
        // The scope helper, or a literal primary-only filter (stricter: it also
        // holds while the flag is on).
        expect(window.slice(0, 500)).toMatch(/calendarSourceScope\(\)|sourceAccountId:\s*null/);
      }
    });

    it.each(scoped)("%s checks isCalendarRowVisible() on every row it fetches by id", (path) => {
      const file = files.find((f) => f.path === path);
      const byId = callWindows(
        file?.text ?? "",
        /\bcalendarEvent\s*\.\s*(findUnique|findUniqueOrThrow)\s*\(/g,
      );
      if (byId.length > 0) expect(file?.text).toContain("isCalendarRowVisible(");
    });
  });

  it.each(DEDUPED)("%s dedupes through dedupeCalendarEvents", (path) => {
    const file = files.find((f) => f.path === path);
    expect(file?.text).toContain("dedupeCalendarEvents(");
  });

  describe("C7: the C2 gaps read through the one read path", () => {
    const VIA_READ_PATH = [
      "learning/interaction-graph.ts",
      "pim/briefing-gather.ts",
      "pim/briefing-structure.ts",
      "routes/ops.ts",
    ];

    it.each(VIA_READ_PATH)("%s no longer reads the table itself", (path) => {
      const file = files.find((f) => f.path === path);
      expect(file?.text).toMatch(/\b(readCalendarRows|countCalendarRows)\(/);
      expect(file?.text).not.toMatch(/\bcalendarEvent\s*\.\s*\w+\s*\(/);
    });

    it("the weekly review count in proactive-actions and the evening review's tomorrow meeting use it too", () => {
      const file = files.find((f) => f.path === "agentcore/proactive-actions.ts");
      expect(file?.text).toContain("countCalendarRows(");
      // What still reads the table directly there dedupes (back-to-back) or is
      // covered by the notification dedupe (upcoming meetings).
      expect(file?.text).not.toMatch(/calendarEvent\s*\.\s*count\(/);
      const evening = files.find((f) => f.path === "agentcore/evening-review.ts");
      expect(evening?.text).toContain("readCalendarRows(");
      expect(evening?.text).not.toMatch(/\bcalendarEvent\s*\.\s*\w+\s*\(/);
    });

    it("list_events and the conflict check read through it, behind the flag", () => {
      const file = files.find((f) => f.path === "pim/calendar.ts");
      expect(file?.text).toContain("unifiedCalendarReadEnabled()");
      expect(file?.text).toMatch(/readUpcomingEvents\(|readCalendarRows\(/);
      expect(file?.text).not.toMatch(/\bcalendarEvent\s*\.\s*\w+\s*\(/);
    });
  });

  // Calendar text is external content (an invite's author writes the title). The
  // audit of every module that reads rows or events, for whether the text can reach
  // an LLM: the ones that can wrap it (tested per reader), the ones that cannot
  // must not start importing the LLM without this list being revisited.
  describe("C7: calendar text reaches an LLM only wrapped", () => {
    const LLM_FACING: Array<[string, RegExp]> = [
      ["agentcore/agent-context.ts", /wrapUntrusted\(e\.title/],
      ["agentcore/tool-executor.ts", /wrapUntrusted\(dupCheck\.title/],
      ["mail/meeting-context.ts", /wrapUntrusted\(e\.title/],
      ["pim/briefing-gather.ts", /wrapEventsForPrompt\(/],
      ["pim/calendar-read-format.ts", /wrapUntrusted\(row\.title/],
    ];
    // Modules that read calendar rows and never touch an LLM, directly or by a
    // dynamic import.
    const NOT_LLM_FACING = [
      "agentcore/proactive-actions.ts", // notifications the user reads
      "pim/briefing-structure.ts", // the rule-based day shape
      "pim/focus-digest.ts",
      "pim/inbox-summary.ts",
      "pim/meeting-prep-pack.ts",
      "pim/team-availability.ts",
      "org/org-availability.ts",
      "learning/interaction-graph.ts",
    ];
    // Modules that reach LLM-adjacent code, with the exact specifiers they use and why
    // no calendar row text can ride along.
    const LLM_ADJACENT: Array<[string, string[], string]> = [
      [
        "routes/calendar.ts",
        // event-parse: dynamic import in POST /parse-event. cost-cap-refusal:
        // maps a cap-refused call's error to its 429 body — no prompt.
        // report-llm-failure: logs a failed parse as facts — no prompt.
        ["../event-parse.js", "../llm/cost-cap-refusal.js", "../llm/report-llm-failure.js"],
        "event-parse sends the user's own spoken or typed utterance to the model, never a row",
      ],
      [
        "routes/ops.ts",
        ["../llm/model-fallback.js"],
        "snapshotUserProviderCooldowns reads in-memory provider cooldowns, no prompt",
      ],
    ];

    /** Every static or dynamic import specifier that reaches the LLM client or its helpers. */
    function llmSpecifiers(text: string): string[] {
      const found = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)["']([^"']+)["']/g)].map(
        (match) => match[1] ?? "",
      );
      return found.filter(
        (spec) => /(^|\/)llm\//.test(spec) || /(^|\/)event-parse(\.js)?$/.test(spec),
      );
    }

    it.each(
      LLM_FACING,
    )("%s wraps the calendar text it puts in front of a model", (path, pattern) => {
      expect(files.find((f) => f.path === path)?.text).toMatch(pattern);
    });

    it.each(
      NOT_LLM_FACING,
    )("%s imports nothing from the LLM, statically or dynamically", (path) => {
      const text = files.find((f) => f.path === path)?.text ?? "";
      expect(text.length).toBeGreaterThan(0);
      expect(llmSpecifiers(text)).toEqual([]);
      expect(text).not.toMatch(/createCompletion/);
    });

    it.each(LLM_ADJACENT)("%s reaches the LLM only through %j (%s)", (path, specifiers) => {
      const text = files.find((f) => f.path === path)?.text ?? "";
      expect(llmSpecifiers(text).sort()).toEqual([...specifiers].sort());
      expect(text).not.toMatch(/createCompletion/);
    });

    it("the detector sees a dynamic import and a llm-json import (so the lists above cannot go stale silently)", () => {
      expect(llmSpecifiers('const x = await import("../llm/llm-json.js");')).toEqual([
        "../llm/llm-json.js",
      ]);
      expect(llmSpecifiers('import { a } from "../llm/model-fallback.js";')).toEqual([
        "../llm/model-fallback.js",
      ]);
      expect(llmSpecifiers('import("../event-parse.js")')).toEqual(["../event-parse.js"]);
      expect(llmSpecifiers('import { z } from "../pim/calendar-read.js";')).toEqual([]);
    });
  });

  it("the dropped C1 unique is referenced nowhere; the per-source unique only by the rows module", () => {
    expect(files.filter((f) => f.text.includes("userId_provider_externalId"))).toEqual([]);
    const keyed = files.filter((f) => f.text.includes("userId_provider_sourceKey_externalId"));
    expect(keyed.map((f) => f.path)).toEqual([ROWS_MODULE]);
  });
});
