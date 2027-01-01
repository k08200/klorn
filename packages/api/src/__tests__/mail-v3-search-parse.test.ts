/**
 * The list search operators (MAIL_V3, mail.md §12 A4) reuse the assistant's
 * mail query parser. With `listOperators` it also reads `account:`,
 * `has:attachment` and `lane:`; without it those stay ignored-and-reported, so
 * the assistant's `list_emails` reads every query exactly as before.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { mailQueryConditionsSql, parseMailQuery } from "../mail/mail-local-search.js";

const NOW = new Date("2026-12-15T00:00:00.000Z");

describe("parseMailQuery — list operators", () => {
  it("reads account:, has:attachment and lane: (case-insensitive lanes, deduped)", () => {
    const parsed = parseMailQuery(
      'account:Work has:attachment lane:PUSH lane:push lane:info from:bill "q4 deck"',
      NOW,
      { listOperators: true },
    );
    expect(parsed.accounts).toEqual(["Work"]);
    expect(parsed.hasAttachment).toBe(true);
    expect(parsed.lanes).toEqual(["PUSH", "INFO"]);
    expect(parsed.from).toEqual(["bill"]);
    expect(parsed.text).toEqual(["q4 deck"]);
    expect(parsed.ignored).toEqual([]);
  });

  it("a retired or unknown lane is reported, never folded into a live one", () => {
    const parsed = parseMailQuery("lane:auto lane:call lane:vip has:drive", NOW, {
      listOperators: true,
    });
    expect(parsed.lanes).toEqual([]);
    expect(parsed.hasAttachment).toBeUndefined();
    expect(parsed.ignored).toEqual(["lane:auto", "lane:call", "lane:vip", "has:drive"]);
  });

  it("reads the four states only for whom they are open, and a lane keeps its own words", () => {
    const q = 'state:"내 일" lane:끝 상태:기다림 state:done lane:queue state:push';
    const open = parseMailQuery(q, NOW, { listOperators: true, states: true });
    expect(open.states).toEqual(["mine", "done", "waiting"]);
    expect(open.lanes).toEqual(["QUEUE"]);
    expect(open.ignored).toEqual(["state:push"]);
    const closed = parseMailQuery(q, NOW, { listOperators: true });
    expect(closed.states).toEqual([]);
    expect(closed.ignored).toHaveLength(5);
  });

  it("without the option the three are ignored exactly as before (the assistant's path)", () => {
    const parsed = parseMailQuery("account:work has:attachment lane:push invoice", NOW);
    expect(parsed.accounts).toEqual([]);
    expect(parsed.lanes).toEqual([]);
    expect(parsed.hasAttachment).toBeUndefined();
    expect(parsed.ignored).toEqual(["account:work", "has:attachment", "lane:push"]);
    expect(parsed.text).toEqual(["invoice"]);
  });

  it("keeps the common operators: is:unread, newer_than:, before:", () => {
    const parsed = parseMailQuery("is:unread newer_than:2d before:2026/12/01", NOW, {
      listOperators: true,
    });
    expect(parsed.unread).toBe(true);
    expect(parsed.after?.toISOString()).toBe("2026-12-13T00:00:00.000Z");
    expect(parsed.before?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("mailQueryConditionsSql", () => {
  it("binds every value as a parameter, LIKE characters escaped", () => {
    const parsed = parseMailQuery("from:first_last@x.com 100%", NOW, { listOperators: true });
    const sql = mailQueryConditionsSql(parsed);
    const text = sql.map((s) => s.sql).join(" AND ");
    expect(text).not.toContain("first_last");
    const values = sql.flatMap((s) => s.values);
    expect(values).toContain("%first\\_last@x.com%");
    expect(values).toContain("%100\\%%");
  });

  it("has:attachment is an EXISTS on the mail's own attachments; nothing → no conditions", () => {
    expect(mailQueryConditionsSql(parseMailQuery("", NOW, { listOperators: true }))).toEqual([]);
    const sql = mailQueryConditionsSql(
      parseMailQuery("has:attachment", NOW, { listOperators: true }),
    );
    expect(sql).toHaveLength(1);
    expect(sql[0].sql).toContain(
      'EXISTS (SELECT 1 FROM "EmailAttachment" x WHERE x."emailId" = e."id")',
    );
  });
});
