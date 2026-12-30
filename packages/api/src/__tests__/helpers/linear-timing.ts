import { expect } from "vitest";

/**
 * Timing guard for the attachment scanners: a generous absolute budget at 1 MB
 * (the old regexes needed seconds at 40 KB and minutes at 1 MB) plus a doubling
 * check. Runs are timed in CPU time, not wall time: on a loaded machine (CI
 * running test files in parallel, a busy laptop) wall time also counts the time
 * this process waited for a core, which pushed a linear 2 MB hwpx scan past the
 * ratio check in CI (251 ms against the 250 ms floor). Small and large runs
 * alternate, each timed as the fastest of five, so both see similar machine
 * state. When five rounds miss the doubling check, up to ten more are taken: a
 * noisy stretch ends (a linear 2 MB hwpx scan read 270 ms in CI, just past the
 * floor), while a scan that really grows faster than its input stays over.
 */
export const MB = 1_000_000;
/** Generous for CI: the old regexes needed seconds at 40 KB and minutes at 1 MB. */
const BUDGET_MS = 1000;
/** Below this both runs are too fast for their ratio to mean anything. */
const RATIO_FLOOR_MS = 250;
const MAX_DOUBLING_RATIO = 3;
const ATTEMPTS = 5;
/** Rounds in all before a missed doubling check counts as a failure. */
const MAX_ATTEMPTS = 15;
const MICROS_PER_MS = 1000;

/**
 * How runs read CPU time. Off Windows: process.cpuUsage, which counts all
 * threads of the process, GC and JIT helpers included (the run's own cost).
 * vitest.config.ts pins the forks pool so each test file has its own process; a
 * threads pool would bill other files' work here.
 *
 * On Windows two things skew that process-wide counter (measured on an 8-core
 * Windows 11 machine):
 *
 * - It counts in clock ticks (15.625 ms), so a 60-100 ms run reads as 4 to 16
 *   ticks and the fastest of five catches an undercount of the small size:
 *   neutralizeMailHtml's large/small ratio ranged 1.1-4.3 across trials. A
 *   sample there repeats the run until it spans MIN_RATIO_SAMPLE_MS, with one
 *   reading at each end, and reports the mean (1.8-2.8).
 * - It bills the background GC threads, whose work grew faster than the input:
 *   decodeHtmlEntities on "&#x110000;" read 3.5-4.6 process-wide but 2.1-2.5
 *   on the calling thread. While the full suite saturates the cores those
 *   threads also burn CPU waiting on each other: the kakao windowing run read
 *   453-1078 ms process-wide but 360-548 ms on the calling thread, over a
 *   600 ms budget that the regression it guards (a zone conversion per
 *   message) overshoots by more than ten times on the calling thread alone.
 *   So on Windows both the budgets and the doubling check read the calling
 *   thread (process.threadCpuUsage, Node 22.x+). Every run timed here is
 *   synchronous, so all of its work is on that thread.
 */
const ON_WINDOWS = process.platform === "win32";
const MIN_RATIO_SAMPLE_MS = ON_WINDOWS ? 300 : 0;

type CpuReading = () => NodeJS.CpuUsage;
const threadCpuUsage = (process as { threadCpuUsage?: CpuReading }).threadCpuUsage;
const readCpu: CpuReading =
  ON_WINDOWS && threadCpuUsage ? () => threadCpuUsage.call(process) : () => process.cpuUsage();

const elapsedMs = (start: NodeJS.CpuUsage, now: NodeJS.CpuUsage) =>
  (now.user - start.user + now.system - start.system) / MICROS_PER_MS;

/** CPU ms `run` took, read as above. */
function cpuMs(run: () => unknown): number {
  const start = readCpu();
  run();
  return elapsedMs(start, readCpu());
}

/**
 * CPU ms per run for expectLinear, whose runs are pure scans of a prepared
 * input. fastestCpuMs callers may count work on every call and get one run a
 * sample.
 */
function meanCpuMs(run: () => unknown): number {
  const start = readCpu();
  let runs = 0;
  let usedMs: number;
  do {
    run();
    runs++;
    usedMs = elapsedMs(start, readCpu());
  } while (usedMs < MIN_RATIO_SAMPLE_MS);
  return usedMs / runs;
}

export function fastestCpuMs(run: () => unknown, attempts = ATTEMPTS): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < attempts; i++) best = Math.min(best, cpuMs(run));
  return best;
}

/** `unit` repeated to about `bytes` characters, with an optional prefix/suffix. */
export function repeatTo(bytes: number, unit: string, prefix = "", suffix = ""): string {
  return prefix + unit.repeat(Math.ceil(bytes / unit.length)) + suffix;
}

export function expectLinear(
  build: (bytes: number) => string,
  run: (input: string) => unknown,
): void {
  const small = build(MB);
  const large = build(2 * MB);
  const runSmall = () => run(small);
  const runLarge = () => run(large);
  let smallMs = Number.POSITIVE_INFINITY;
  let largeMs = Number.POSITIVE_INFINITY;
  const limit = () => Math.max(smallMs * MAX_DOUBLING_RATIO, RATIO_FLOOR_MS);
  // Taking turns, so neither size gets a quieter stretch of the machine. A size
  // over the 1 MB budget needs no more rounds: it fails either way.
  for (
    let i = 0;
    i < ATTEMPTS || (i < MAX_ATTEMPTS && smallMs < BUDGET_MS && largeMs >= limit());
    i++
  ) {
    smallMs = Math.min(smallMs, meanCpuMs(runSmall));
    largeMs = Math.min(largeMs, meanCpuMs(runLarge));
  }
  expect(smallMs).toBeLessThan(BUDGET_MS);
  expect(largeMs).toBeLessThan(limit());
}
