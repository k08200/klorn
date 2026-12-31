/**
 * start.sh as the shell runs it, with a stand-in for npx and node: when it looks
 * at the migrations, when it does not, and how it starts the server.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPTS = resolve(__dirname, "../../scripts");
const COMMIT = "a".repeat(40);
const URL = "postgresql://u:p@h:5432/db";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "klorn-start-"));
  for (const sub of ["bin", "app/scripts", "app/dist"])
    mkdirSync(join(dir, sub), { recursive: true });
  copyFileSync(join(SCRIPTS, "start.sh"), join(dir, "app/scripts/start.sh"));
  copyFileSync(join(SCRIPTS, "compile-cache.mjs"), join(dir, "app/scripts/compile-cache.mjs"));
  const fake = (name: string, body: string) => {
    writeFileSync(join(dir, "bin", name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, "bin", name), 0o755);
  };
  fake("npx", 'echo "npx $*|$DATABASE_URL" >> "$CALLS"; exit "${NPX_EXIT:-0}"');
  fake("node", 'echo "node $*|$DATABASE_URL" >> "$CALLS"');
  fake("sleep", ":");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function start(env: Record<string, string>): { status: number | null; calls: string[] } {
  const calls = join(dir, "calls");
  rmSync(calls, { force: true });
  const { status } = spawnSync("sh", [join(dir, "app/scripts/start.sh")], {
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      CALLS: calls,
      DATABASE_URL: URL,
      ...env,
    },
  });
  const lines = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
  return { status, calls: lines };
}

const LOOKED = `npx prisma migrate deploy|${URL}?connection_limit=1`;
const SERVER = `node dist/index.js|${URL}`;

describe.runIf(process.platform !== "win32")("start.sh and the migrations", () => {
  it("does not look again when they were checked for this very commit", () => {
    const { status, calls } = start({ MIGRATIONS_CHECKED_FOR: COMMIT, GIT_COMMIT_SHA: COMMIT });
    expect(calls).toEqual([SERVER]);
    expect(status).toBe(0);
  });

  it.each([
    ["no value", { GIT_COMMIT_SHA: COMMIT }],
    ["an empty value", { MIGRATIONS_CHECKED_FOR: "", GIT_COMMIT_SHA: COMMIT }],
    ["another commit", { MIGRATIONS_CHECKED_FOR: "b".repeat(40), GIT_COMMIT_SHA: COMMIT }],
    ["a shortened commit", { MIGRATIONS_CHECKED_FOR: COMMIT.slice(0, 8), GIT_COMMIT_SHA: COMMIT }],
    ["an image without a commit", { MIGRATIONS_CHECKED_FOR: COMMIT }],
    ["both empty, as on a self-hosted server", { MIGRATIONS_CHECKED_FOR: "", GIT_COMMIT_SHA: "" }],
    ["neither set", {}],
  ])("migrates as always: %s", (_name, env) => {
    expect(start(env as Record<string, string>).calls).toEqual([LOOKED, SERVER]);
  });

  it("does not start the server when a migration fails and the schema cannot be proved", () => {
    const { status, calls } = start({ GIT_COMMIT_SHA: COMMIT, NPX_EXIT: "1" });
    expect(status).toBe(1);
    expect(calls.filter((call) => call === LOOKED)).toHaveLength(6);
    expect(calls).not.toContain(SERVER);
  });

  it("loads the compiled files only from an image that has them", () => {
    mkdirSync(join(dir, "app/.compile-cache"));
    try {
      const { calls } = start({ MIGRATIONS_CHECKED_FOR: COMMIT, GIT_COMMIT_SHA: COMMIT });
      expect(calls).toEqual([`node --import ./scripts/compile-cache.mjs dist/index.js|${URL}`]);
    } finally {
      rmSync(join(dir, "app/.compile-cache"), { recursive: true });
    }
  });
});

describe.runIf(process.platform !== "win32")("compile-cache.mjs", () => {
  const app = () => join(dir, "app");
  const cache = () => join(app(), ".compile-cache");
  const run = (env: Record<string, string> = {}) => {
    const { NODE_COMPILE_CACHE: _off, ...rest } = process.env;
    return execFileSync(
      process.execPath,
      ["--import", "./scripts/compile-cache.mjs", "dist/index.js"],
      { cwd: app(), env: { ...rest, ...env }, stdio: ["ignore", "pipe", "pipe"] },
    ).toString();
  };
  const build = () => {
    rmSync(cache(), { recursive: true, force: true });
    execFileSync(process.execPath, ["dist/index.js"], {
      cwd: app(),
      env: { ...process.env, NODE_COMPILE_CACHE: cache() },
    });
    const [name] = readdirSync(cache());
    return name as string;
  };
  beforeAll(() => {
    writeFileSync(join(app(), "package.json"), '{"type":"module"}');
    writeFileSync(join(app(), "dist/other.js"), "export const answer = () => 42;\n");
    writeFileSync(
      join(app(), "dist/index.js"),
      'import { answer } from "./other.js";\nconsole.log(`server ${answer()}`);\n',
    );
  });

  it("uses a cache made on a machine with another processor", () => {
    const name = build();
    const other = name.replace(/-[0-9a-f]{8}(?=-|$)/, "-00000000");
    expect(other).not.toBe(name);
    execFileSync("mv", [join(cache(), name), join(cache(), other)]);
    const out = run({ NODE_DEBUG_NATIVE: "COMPILE_CACHE" });
    expect(out).toContain("compiled files from the image: used");
    expect(out).toContain("server 42");
  });

  it.each<[string, (name: string) => void]>([
    [
      "made by another Node",
      (name) =>
        execFileSync("mv", [
          join(cache(), name),
          join(cache(), name.replace(/^v[\d.]+/, "v1.2.3")),
        ]),
    ],
    [
      "empty",
      (name) => {
        rmSync(join(cache(), name), { recursive: true });
        mkdirSync(join(cache(), name));
      },
    ],
    ["not one folder", (name) => rmSync(join(cache(), name), { recursive: true })],
  ])("starts without one that is %s", (reason, spoil) => {
    spoil(build());
    const out = run();
    expect(out).toContain(`not used (${reason})`);
    expect(out).toContain("server 42");
  });

  it("starts when every file of it is damaged", () => {
    const folder = join(cache(), build());
    for (const file of readdirSync(folder)) writeFileSync(join(folder, file), "not a cache");
    expect(run()).toContain("server 42");
  });

  it("starts when it may not be read or no folder can be made", () => {
    build();
    expect(run({ TMPDIR: "/nowhere" })).toContain("server 42");
    if (process.getuid?.() === 0) return;
    chmodSync(cache(), 0o000);
    try {
      expect(run()).toContain("server 42");
    } finally {
      chmodSync(cache(), 0o755);
    }
  });
});
