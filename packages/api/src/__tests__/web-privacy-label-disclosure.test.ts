/**
 * The privacy policy has to survive turning lane labels on.
 *
 * Until 2026-12-08 the policy said mailbox actions "touch your mailbox only
 * with your approval" and listed labels among them, and described
 * `gmail.modify` as used "on commands you initiate or approve". Label mode
 * (mail/gmail-labels.ts) writes a lane label onto incoming mail with no
 * per-message approval and no user command, so the day
 * `GMAIL_LABEL_MODE_ENABLED` is turned on, both sentences become false on a
 * published page.
 *
 * This is the third time a blanket approval claim has outrun the code: the
 * same shape was corrected for automatic replies twice (2026-10-15, then
 * again on 2026-11-30 for the receipts claim). So it gets a guard.
 *
 * Two things are checked, and the second is the one that rots silently: the
 * lane names printed in the policy must be the lane names the code actually
 * writes. Rename a lane in LANE_LABELS and the policy starts describing
 * labels that no mailbox will ever receive.
 *
 * Source-text assertions, matching web-app-canonical.test.ts: the web package
 * has no unit-test runner here, and this page pulls next/link and the `@/`
 * alias, which this suite does not resolve.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LANE_LABELS } from "../mail/gmail-labels.js";

const POLICY = readFileSync(join(__dirname, "../../../web/src/app/privacy/page.tsx"), "utf8");

/** JSX wraps and splits text, so compare on a single whitespace-collapsed line. */
const flat = POLICY.replace(/\s+/g, " ");

describe("privacy policy — automatic lane labels", () => {
  it("does not claim every mailbox action waits for approval", () => {
    // The exact dead sentence, and the shape of it, so a reflow does not hide
    // a reintroduction.
    expect(flat).not.toContain("replies, labels, archiving");
    expect(flat).not.toMatch(/labels[^.]{0,80}only with your approval/);
  });

  it("says labels are written automatically, in both places that describe actions", () => {
    // "What Klorn Does" — the summary a reader actually reads.
    expect(flat).toMatch(/writes its own label onto incoming mail automatically/);
    // The gmail.modify scope entry — what a Google reviewer reads.
    expect(flat).toMatch(/writes its own lane label[\s\S]{0,400}?without asking each time/);
  });

  it("states the two limits the code actually enforces", () => {
    // gmail-labels.ts applies one lane and removes the other four in the same
    // call, and never touches INBOX. Both are load-bearing promises.
    expect(flat).toMatch(/[Ee]xactly one of them is applied per message/);
    expect(flat).toMatch(/never moves mail out of your inbox|inbox is never touched/);
  });

  it("prints the lane names the code actually writes", () => {
    for (const name of Object.values(LANE_LABELS)) {
      expect(flat, `${name} is written by the code but missing from the policy`).toContain(name);
    }
  });

  it("names no lane label the code does not write", () => {
    const printed = [...flat.matchAll(/Klorn\/[A-Za-z]+/g)].map((m) => m[0]);
    const real = new Set<string>(Object.values(LANE_LABELS));
    for (const name of new Set(printed)) {
      expect(real.has(name), `the policy names ${name}, which the code never writes`).toBe(true);
    }
  });

  it("was re-dated when the policy changed", () => {
    // A policy edit that leaves the date alone tells readers nothing changed.
    // Asserted as an ordering, not a fixed string: a later edit may legitimately
    // move the date forward, and pinning it would fail that correct change.
    const match = POLICY.match(/const updatedAt = "([^"]+)"/);
    expect(match, "privacy/page.tsx no longer declares updatedAt").not.toBeNull();
    const declared = new Date(`${match?.[1]} UTC`);
    expect(Number.isNaN(declared.getTime()), `updatedAt "${match?.[1]}" is not a date`).toBe(false);
    expect(declared.getTime()).toBeGreaterThanOrEqual(Date.UTC(2026, 11, 8));
  });
});
