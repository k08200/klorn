/**
 * Lets the server start from the compiled form of its files that the production
 * image brings along (Dockerfile.api, stage compile-cache). Loaded by start.sh
 * with --import, before any other file.
 *
 * NODE_COMPILE_CACHE alone would not find it: Node names the folder after its
 * version, the user and the features of the processor, and the image is built
 * on another processor than the one it runs on. The content does not depend on
 * the processor, and V8 checks each file again (version, flags, source) before
 * it uses one. So the folder is linked under the name this machine expects.
 *
 * It must never keep the server from starting: whatever is wrong here, Node
 * compiles the files itself, as without it.
 */

import { mkdtempSync, readdirSync, symlinkSync } from "node:fs";
import { constants, enableCompileCache } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cachedDataVersionTag } from "node:v8";
import { isMainThread } from "node:worker_threads";

function useBuiltCache() {
  const built = fileURLToPath(new URL("../.compile-cache/", import.meta.url));
  const [name, ...more] = readdirSync(built);
  if (!name || more.length > 0) return "not one folder";
  if (!name.startsWith(`${process.version}-${process.arch}-`)) return "made by another Node";
  if (readdirSync(join(built, name)).length === 0) return "empty";
  const tag = cachedDataVersionTag().toString(16).padStart(8, "0");
  const user = process.getuid ? `-${process.getuid()}` : "";
  const here = mkdtempSync(join(tmpdir(), "klorn-compile-cache-"));
  symlinkSync(join(built, name), join(here, `${process.version}-${process.arch}-${tag}${user}`));
  const { status } = enableCompileCache(here);
  return status === constants.compileCacheStatus.ENABLED ? null : "refused by Node";
}

// Worker threads inherit --import; the cache belongs to the process.
if (isMainThread) {
  let problem;
  try {
    problem = useBuiltCache();
  } catch (err) {
    problem = err?.code ?? "error";
  }
  console.log(
    `[start] compiled files from the image: ${problem ? `not used (${problem})` : "used"}`,
  );
}
