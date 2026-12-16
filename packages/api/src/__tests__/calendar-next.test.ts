/**
 * Up next (GET /api/calendar/next): the next two timed events, and the join
 * link a native shell may open — https, no credentials, a known meeting host.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readNextEvents, safeJoinLink } from "../pim/calendar-next.js";

type Row = Record<string, unknown>;
const rows: Row[] = [];
const findMany = vi.fn(async (_args: unknown) => rows);
vi.mock("../db.js", () => {
  const prisma = {
    calendarEvent: { findMany: (args: unknown) => findMany(args) },
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: "Asia/Seoul" })) },
  };
  return { prisma, db: prisma };
});

describe("safeJoinLink", () => {
  it.each([
    ["https://meet.google.com/abc-defg-hij", "meet"],
    ["https://us02web.zoom.us/j/123?pwd=x", "zoom"],
    ["https://zoom.us/j/1", "zoom"],
    ["https://teams.microsoft.com/l/meetup-join/19%3a", "teams"],
    ["https://teams.live.com/meet/1", "teams"],
    ["https://acme.webex.com/meet/x", "webex"],
  ])("accepts %s", (url, provider) => {
    expect(safeJoinLink(url)?.provider).toBe(provider);
  });

  it.each([
    "http://meet.google.com/abc",
    "javascript:alert(1)",
    "https://evil.example/meet.google.com",
    "https://evilzoom.us/j/1",
    "https://meet.google.com.evil.example/abc",
    "https://user:pw@meet.google.com/abc",
    "https://meet.google.com:8443/abc",
    "file:///etc/passwd",
    "klorn://join",
    "",
    null,
    42,
  ])("refuses %s", (value) => {
    expect(safeJoinLink(value)).toBeNull();
  });
});

describe("readNextEvents", () => {
  beforeEach(() => {
    rows.length = 0;
    findMany.mockClear();
  });

  const NOW = new Date("2026-12-15T01:00:00Z");
  const base = { provider: "GOOGLE", externalId: null, sourceAccountId: null, description: null };

  it("answers at most two timed events, with a validated join link and inProgress", async () => {
    rows.push(
      {
        ...base,
        id: "a",
        externalId: "ga",
        title: "Running",
        location: null,
        meetingLink: "https://meet.google.com/aaa-bbbb-ccc",
        startTime: new Date("2026-12-15T00:30:00Z"),
        endTime: new Date("2026-12-15T01:30:00Z"),
      },
      {
        ...base,
        id: "b",
        externalId: "gb",
        title: "Next",
        location: "Zoom https://us02web.zoom.us/j/999",
        meetingLink: "https://phish.example/join",
        startTime: new Date("2026-12-15T02:00:00Z"),
        endTime: new Date("2026-12-15T03:00:00Z"),
      },
      {
        ...base,
        id: "c",
        externalId: "gc",
        title: "Later",
        location: null,
        meetingLink: null,
        startTime: new Date("2026-12-15T04:00:00Z"),
        endTime: new Date("2026-12-15T05:00:00Z"),
      },
    );
    const res = await readNextEvents("user-1", NOW);
    expect(res.now).toBe(NOW.toISOString());
    expect(res.timeZone).toBe("Asia/Seoul");
    expect(res.events.map((e) => e.id)).toEqual(["a", "b"]);
    expect(res.events[0]).toMatchObject({
      inProgress: true,
      joinUrl: "https://meet.google.com/aaa-bbbb-ccc",
      joinProvider: "meet",
    });
    // The stored link is on an unknown host: the description/location link stands in.
    expect(res.events[1]).toMatchObject({
      inProgress: false,
      joinUrl: "https://us02web.zoom.us/j/999",
      joinProvider: "zoom",
    });
    // Timed events only, the user's own rows, not yet ended.
    const where = (findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ userId: "user-1", allDay: false, endTime: { gt: NOW } });
  });

  it("answers no join link at all rather than an unknown host", async () => {
    rows.push({
      ...base,
      id: "x",
      title: "Call",
      location: null,
      meetingLink: "https://example.com/room",
      startTime: new Date("2026-12-15T02:00:00Z"),
      endTime: new Date("2026-12-15T03:00:00Z"),
    });
    const res = await readNextEvents("user-1", NOW);
    expect(res.events[0]).toMatchObject({ joinUrl: null, joinProvider: null });
  });
});
