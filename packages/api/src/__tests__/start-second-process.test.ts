import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * scripts/start.sh with a made-up node, npx and sleep: which commands run, and
 * whether the server starts. `look` is what the look into the database ends with.
 */
const SCRIPT = join(__dirname, "../../scripts/start.sh");
const hasShell = spawnSync("sh", ["-c", "exit 0"]).status === 0;

let bin = "";
beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "start-sh-"));
  const say = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  say("npx", 'echo "migrate" >> "$RAN"');
  say("sleep", "exit 0");
  say(
    "node",
    'if [ "$1" = -e ]; then echo look >> "$RAN"; exit "$LOOK"; fi; echo server >> "$RAN"',
  );
});
afterEach(() => rmSync(bin, { recursive: true, force: true }));

function start(role: string | undefined, look: number) {
  const ran = join(bin, "ran.txt").replaceAll("\\", "/");
  writeFileSync(ran, "");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    RAN: ran,
    LOOK: String(look),
    DATABASE_URL: "postgresql://nobody@localhost/none",
  };
  delete env.API_START_ROLE;
  if (role) env.API_START_ROLE = role;
  const { status, stdout } = spawnSync("sh", [SCRIPT.replaceAll("\\", "/")], {
    env,
    encoding: "utf8",
  });
  return { status, stdout, ran: readFileSync(ran, "utf8").trim().split("\n") };
}

describe.skipIf(!hasShell)("the start of a second process", () => {
  it("refuses an empty database before any migration", () => {
    const { status, stdout, ran } = start("standby", 3);
    expect(status).toBe(1);
    expect(stdout).toContain("REFUSED: a second process was started on an empty database");
    expect(ran).toEqual(["look"]);
  });

  it("asks a silent database again, then refuses", () => {
    const { status, ran } = start("standby", 1);
    expect(status).toBe(1);
    expect(ran).toEqual(Array(6).fill("look"));
  });

  it("goes on where there are users", () => {
    expect(start("standby", 0)).toMatchObject({ status: 0, ran: ["look", "migrate", "server"] });
  });

  it.each([undefined, "live"])("looks at nothing for the only process (role %s)", (role) => {
    expect(start(role, 3)).toMatchObject({ status: 0, ran: ["migrate", "server"] });
  });
});
