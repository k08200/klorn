/**
 * Boot-level guard: every module the API entry point imports must link under
 * Node's real ESM loader. vitest cannot see this on its own — its module
 * interop hands back the namespace when a package has no default export, so
 * `import webPush from "web-push"` passed every suite on web-push 4 (ESM-only,
 * no default) while `node dist/index.js` died at boot. This runs
 * scripts/esm-import-smoke.mjs in a separate Node process (tsx compiles the
 * sources; Node links them), with no database URL and no port: it only loads
 * modules, it never starts the server. CI also runs the same script against
 * the built dist/ in the Build job.
 */

import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
type ChildFailure = {
  stdout?: string;
  stderr?: string;
  message?: string;
  code?: unknown;
  killed?: boolean;
  signal?: string | null;
};
const API_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// Only a hang guard: the check is the loader's verdict, not its speed.
// Compiling and linking the whole graph in a fresh process takes a few seconds
// alone, about a minute on an 8-core Windows machine already at 100%, and past
// 110 s there while the full suite's other forks compete for the same cores.
const SMOKE_TIMEOUT_MS = 240_000;

function windowsBaseEnv(): Record<string, string> {
  if (process.platform !== "win32") return {};
  const keep = ["SystemRoot", "TEMP", "TMP"] as const;
  return Object.fromEntries(
    keep.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
  );
}

describe("API module graph under Node's ESM loader", () => {
  it(
    "loads every module index imports without a missing-export SyntaxError",
    async () => {
      const result = await run(
        process.execPath,
        ["--import", "tsx", "scripts/esm-import-smoke.mjs", "src"],
        {
          cwd: API_ROOT,
          // Bare environment: loading must not depend on DATABASE_URL or any
          // secret, and nothing here may reach a real service. NODE_ENV=test
          // lets modules that refuse keyless secrets outside dev/test load.
          // On Windows a process also needs SystemRoot, and TEMP/TMP for a
          // temp dir (tsx caches there; without them os.tmpdir() is
          // "undefined/temp" under the cwd).
          env: {
            PATH: process.env.PATH ?? "",
            HOME: process.env.HOME ?? "",
            NODE_ENV: "test",
            ...windowsBaseEnv(),
          },
          timeout: SMOKE_TIMEOUT_MS,
        },
      ).catch((err: ChildFailure) => ({
        stdout: err.stdout ?? "",
        // A non-zero exit, a timeout (killed, signal) or a spawn error: say
        // which, alongside the script's own stderr (the module and the error).
        stderr: [
          err.stderr,
          err.message,
          err.killed ? `killed by ${err.signal ?? "timeout"}` : "",
          err.code === undefined ? "" : `exit code ${String(err.code)}`,
        ]
          .filter(Boolean)
          .join("\n"),
      }));

      expect(result.stdout, result.stderr).toMatch(/^esm-import-smoke: loaded \d+ modules/m);
    },
    SMOKE_TIMEOUT_MS + 10_000,
  );
});
