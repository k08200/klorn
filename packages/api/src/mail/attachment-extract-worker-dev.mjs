// Runs attachment-extract-worker.ts from source (the tsx dev server, vitest).
// A worker thread does not inherit its parent's TypeScript loader, so it
// registers tsx itself. Production never loads this file: it runs the compiled
// attachment-extract-worker.js next to attachment-extract-isolated.js.
//
// The worker runs with an empty env. tsx fixes its cache directory from
// os.tmpdir() when it loads, and on Windows that needs TEMP, so the parent's
// temp directory goes into this worker's own env before tsx is imported.
import { workerData } from "node:worker_threads";

if (workerData.tmpdir) {
  process.env.TEMP = workerData.tmpdir;
  process.env.TMP = workerData.tmpdir;
  process.env.TMPDIR = workerData.tmpdir;
}
const { register } = await import("tsx/esm/api");
register();
await import(workerData.entry);
