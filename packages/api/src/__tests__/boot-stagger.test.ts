import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { firstRoundDelayMs } from "../boot-stagger.js";
import { SCHEDULERS } from "../handover/schedulers.js";

const API = resolve(__dirname, "../..");
const INDEX = readFileSync(resolve(API, "src/index.ts"), "utf8");
const HANDOVER = readFileSync(resolve(API, "src/handover/index.ts"), "utf8");
const START_SH = readFileSync(resolve(API, "scripts/start.sh"), "utf8");

describe("the first background round", () => {
  it("waits 60 s, or what the setting says within 0 to 90 s", () => {
    for (const unset of [undefined, "", "  ", "soon"])
      expect(firstRoundDelayMs(unset)).toBe(60_000);
    expect(firstRoundDelayMs("20")).toBe(20_000);
    expect(firstRoundDelayMs("0")).toBe(0);
    expect(firstRoundDelayMs("-5")).toBe(0);
    expect(firstRoundDelayMs("3600")).toBe(90_000);
  });

  it("does not hold back what somebody waits for", () => {
    const at = (name: string) =>
      SCHEDULERS.find((s) => s.name === name)?.startAfterMs?.(60_000) ?? 60_000;
    expect(at("reminder")).toBe(0);
    // It looks after those who have Klorn open until then.
    expect(at("automation")).toBe(0);
    // 30 s of their own follow: their first check comes with the first round.
    expect(at("imap")).toBe(30_000);
    expect(at("outlook")).toBe(30_000);
    expect(at("background-agent")).toBe(60_000);
    expect(readFileSync(resolve(API, "src/pim/reminder-scheduler.ts"), "utf8")).toContain(
      "// Run immediately on start",
    );
    // Held sends, with and without a role.
    const start = HANDOVER.slice(HANDOVER.indexOf("if (startRole === null)"));
    expect(start.indexOf("startSendQueue();")).toBeGreaterThan(0);
    expect(start.indexOf("startSendQueue();")).toBeLessThan(start.indexOf("startSchedulers("));
    // The data-wipe fence refresh is a safety control on every fenced write.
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
