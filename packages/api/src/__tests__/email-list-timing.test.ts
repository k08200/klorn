import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emailListTimingOpenTo } from "../config.js";
import { phaseTimer } from "../ops/phase-timer.js";

const ROUTE = readFileSync(resolve(__dirname, "../routes/email.ts"), "utf8");

function fakeReply() {
  const headers: Record<string, string> = {};
  return {
    headers,
    reply: { header: (k: string, v: string) => (headers[k] = v) } as never,
  };
}

describe("phaseTimer", () => {
  it("is a no-op when disabled: no header, no log", () => {
    const lines: string[] = [];
    const { headers, reply } = fakeReply();
    const t = phaseTimer(
      "x",
      false,
      () => 0,
      (l) => lines.push(l),
    );
    t.mark("page");
    t.finish(reply);
    expect(headers).toEqual({});
    expect(lines).toEqual([]);
  });

  it("times each phase from the previous mark and adds a total", () => {
    let clock = 100;
    const lines: string[] = [];
    const { headers, reply } = fakeReply();
    const t = phaseTimer(
      "email-list-timing",
      true,
      () => clock,
      (l) => lines.push(l),
    );
    clock = 130;
    t.mark("source");
    clock = 430;
    t.mark("page");
    clock = 450;
    t.finish(reply);
    expect(headers["Server-Timing"]).toBe("source;dur=30.0, page;dur=300.0, total;dur=350.0");
    expect(lines).toEqual(["[email-list-timing] source=30 page=300 total=350"]);
  });

  it("drops a phase name that is not a plain identifier", () => {
    let clock = 0;
    const { headers, reply } = fakeReply();
    const t = phaseTimer(
      "x",
      true,
      () => clock,
      () => {},
    );
    clock = 5;
    t.mark("bad name; dur=1, user@example.com");
    t.finish(reply);
    expect(headers["Server-Timing"]).toBe("total;dur=5.0");
  });
});

describe("EMAIL_LIST_TIMING", () => {
  const saved = {
    flag: process.env.EMAIL_LIST_TIMING,
    cohort: process.env.ROLLOUT_COHORT_USER_IDS,
  };
  afterEach(() => {
    process.env.EMAIL_LIST_TIMING = saved.flag;
    process.env.ROLLOUT_COHORT_USER_IDS = saved.cohort;
    if (saved.flag === undefined) delete process.env.EMAIL_LIST_TIMING;
    if (saved.cohort === undefined) delete process.env.ROLLOUT_COHORT_USER_IDS;
  });

  it("is off by default and on only for the cohort, never for everyone", () => {
    process.env.ROLLOUT_COHORT_USER_IDS = "u-cohort";
    delete process.env.EMAIL_LIST_TIMING;
    expect(emailListTimingOpenTo("u-cohort")).toBe(false);
    process.env.EMAIL_LIST_TIMING = "cohort";
    expect(emailListTimingOpenTo("u-cohort")).toBe(true);
    expect(emailListTimingOpenTo("u-other")).toBe(false);
    for (const all of ["true", "on", "1", "yes"]) {
      process.env.EMAIL_LIST_TIMING = all;
      expect(emailListTimingOpenTo("u-cohort"), all).toBe(false);
      expect(emailListTimingOpenTo("u-other"), all).toBe(false);
    }
  });

  it("the list route builds its timer from the cohort gate and finishes it on both returns", () => {
    expect(ROUTE).toContain('phaseTimer("email-list-timing", emailListTimingOpenTo(uid))');
    expect(ROUTE.match(/timing\.finish\(reply\);/g)?.length).toBe(2);
    expect(ROUTE).toMatch(/timing\.finish\(reply\);\s+return \{\s+emails: mapped,/);
    expect(ROUTE).toMatch(/timing\.finish\(reply\);\s+return \{\s+emails: mapped\.map/);
  });
});

describe("GET /api/email list reads (B1, B2)", () => {
  it("never reads the full bodies for a list page: every row fetch omits them", () => {
    expect(ROUTE).toContain("const EMAIL_LIST_OMIT = { body: true, htmlBody: true } as const;");
    const handler = ROUTE.slice(
      ROUTE.indexOf("const listPage = async ()"),
      ROUTE.indexOf("const [[emails, total], unreadCount] = pageResult;"),
    );
    const fetches = handler.match(/prisma\.emailMessage\.findMany\(\{[\s\S]*?\}\)/g) ?? [];
    // The plain list reads which mails; every page takes its rows from listedMails.
    expect(fetches.length).toBe(1);
    expect(fetches[0]).toContain("select: { id: true, updatedAt: true }");
    expect(handler.match(/listedMails\.read(At)?\(/g)?.length).toBe(4);
    const load = ROUTE.match(/const listedMails = [\s\S]*?\n\}\);/)?.[0] ?? "";
    expect(load).toContain(
      "findMany({ where: { userId, id: { in: ids } }, omit: EMAIL_LIST_OMIT })",
    );
  });

  it("runs only the read-only enrichments together; the writing backfill runs after them", () => {
    const group =
      ROUTE.match(/await Promise\.all\(\[\s*listLaneInfoByEmail[\s\S]*?\]\);/)?.[0] ?? "";
    for (const read of [
      "listLaneInfoByEmail(",
      "summarizeEmailAttachmentsByEmail(",
      "listCandidateProfilesByEmail(",
      "listCandidateIntakesByEmail(",
      "getTrustScoresBulk(",
    ]) {
      expect(group, read).toContain(read);
    }
    expect(group).not.toContain("syncCandidateIntakeForEmail");
    expect(ROUTE.indexOf("syncCandidateIntakeForEmail({ userId: uid, emailId })")).toBeGreaterThan(
      ROUTE.indexOf(group),
    );
  });
});
