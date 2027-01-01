import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BOOT_DELAY_MAX_MS, BOOT_DELAY_MIN_MS, bootSchedulerDelayMs } from "../boot-stagger.js";
import { SCHEDULERS } from "../handover/schedulers.js";

const API = resolve(__dirname, "../..");
const INDEX = readFileSync(resolve(API, "src/index.ts"), "utf8");
const HANDOVER = readFileSync(resolve(API, "src/handover/index.ts"), "utf8");
const START_SH = readFileSync(resolve(API, "scripts/start.sh"), "utf8");

describe("boot scheduler delay", () => {
  it("stays within its bounds, whatever the random source returns", () => {
    for (const r of [0, 0.25, 0.5, 0.999, 1, -3, 7, Number.NaN]) {
      const ms = bootSchedulerDelayMs(() => r);
      expect(ms).toBeGreaterThanOrEqual(BOOT_DELAY_MIN_MS);
      expect(ms).toBeLessThanOrEqual(BOOT_DELAY_MAX_MS);
      expect(Number.isInteger(ms)).toBe(true);
    }
    expect(bootSchedulerDelayMs(() => 0)).toBe(BOOT_DELAY_MIN_MS);
    expect(bootSchedulerDelayMs(() => 1)).toBe(BOOT_DELAY_MAX_MS);
  });

  it("starts after the old instance stops (~5 s) and keeps the reminder's first check within 60 s", () => {
    expect(BOOT_DELAY_MIN_MS).toBeGreaterThanOrEqual(15_000);
    // The reminder scheduler checks once at start, so its first check is the delay.
    expect(BOOT_DELAY_MAX_MS).toBeLessThanOrEqual(60_000);
    expect(readFileSync(resolve(API, "src/pim/reminder-scheduler.ts"), "utf8")).toContain(
      "// Run immediately on start",
    );
  });

  it("delays only the scheduler starts: one timer around them, the send queue still at once", () => {
    const start = HANDOVER.slice(HANDOVER.indexOf("if (startRole === null)"));
    const timer = start.indexOf("setTimeout(() => void startSchedulers({ brake }), bootDelayMs);");
    expect(timer).toBeGreaterThan(0);
    // User-sent mail held at restart is not a background loop: its queue starts at once.
    expect(start.indexOf("startSendQueue();")).toBeGreaterThan(0);
    expect(start.indexOf("startSendQueue();")).toBeLessThan(timer);
    for (const name of ["background-agent", "reminder", "automation", "imap", "outlook"]) {
      expect(SCHEDULERS.map((s) => s.name)).toContain(name);
    }
    // The data-wipe fence refresh is a safety control on every fenced write: it
    // starts at listen, never in the boot timer.
    expect(INDEX).toContain("startDataWipeRefresh();");
    expect(INDEX.indexOf("startDataWipeRefresh();")).toBeLessThan(
      INDEX.indexOf("await startBackgroundWork("),
    );
  });
});

describe("start.sh migrate connection limit", () => {
  it("gives the migrate steps one connection and hands the server its own URL back", () => {
    expect(START_SH).toContain('SERVER_DATABASE_URL="$DATABASE_URL"');
    expect(START_SH).toMatch(
      /DATABASE_URL="\$SERVER_DATABASE_URL"\s+export DATABASE_URL\n(?:(?!DATABASE_URL)[\s\S])*exec node dist\/index\.js\s*$/,
    );
    expect(START_SH.indexOf("connection_limit=1")).toBeLessThan(
      START_SH.indexOf("npx prisma migrate deploy"),
    );
  });

  it.runIf(process.platform !== "win32")("rewrites the URL as the shell runs it", () => {
    const block = START_SH.slice(
      START_SH.indexOf('SERVER_DATABASE_URL="$DATABASE_URL"'),
      START_SH.indexOf("deploy_with_retry() {"),
    );
    const run = (url: string) =>
      execFileSync("sh", ["-c", `${block}\necho "$DATABASE_URL|$SERVER_DATABASE_URL"`], {
        env: { ...process.env, DATABASE_URL: url },
      })
        .toString()
        .trim();
    expect(run("postgresql://u:p@h:5432/db")).toBe(
      "postgresql://u:p@h:5432/db?connection_limit=1|postgresql://u:p@h:5432/db",
    );
    expect(run("postgresql://u:p@h:5432/db?sslmode=require")).toBe(
      "postgresql://u:p@h:5432/db?sslmode=require&connection_limit=1|postgresql://u:p@h:5432/db?sslmode=require",
    );
    expect(run("postgresql://u:p@h:5432/db?connection_limit=3")).toBe(
      "postgresql://u:p@h:5432/db?connection_limit=3|postgresql://u:p@h:5432/db?connection_limit=3",
    );
  });
});
