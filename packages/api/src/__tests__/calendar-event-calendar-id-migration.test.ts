/**
 * Calendar redesign Wave 2: CalendarEvent.calendarId records which calendar of
 * its source account a row lives in, so a CALENDAR_V2 edit or delete asks that
 * calendar first instead of probing. The SQL is the contract for production
 * rows, so its text is pinned: one additive, nullable column (expand-only),
 * nothing else. The CI Migrations job proves it matches schema.prisma.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, "..", "..", "prisma");
const MIGRATION = "20261216010000_calendar_event_calendar_id";

const sql = readFileSync(join(prismaDir, "migrations", MIGRATION, "migration.sql"), "utf8");
const statements = sql
  .split(/\r?\n/)
  .filter((line) => !line.trim().startsWith("--"))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();
const schema = readFileSync(join(prismaDir, "schema.prisma"), "utf8").replace(/\r\n/g, "\n");

describe("CalendarEvent.calendarId migration", () => {
  it("only adds one nullable text column: no default, no backfill, nothing destructive", () => {
    expect(statements).toBe(
      `SET LOCAL lock_timeout = '5s'; ALTER TABLE "CalendarEvent" ADD COLUMN "calendarId" TEXT;`,
    );
  });

  it("the schema declares it optional on CalendarEvent", () => {
    const model = schema.slice(schema.indexOf("model CalendarEvent {"));
    expect(model.slice(0, model.indexOf("\n}"))).toMatch(/\n\s+calendarId\s+String\?\n/);
  });
});
