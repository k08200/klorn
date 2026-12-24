/**
 * Memory log: one line every ten minutes with this process's own memory use.
 *
 * Render's free plan shows no memory graph, so the logs are the only place the
 * figure can be read, and moving hosts needs it measured with the schedulers
 * running. Four sizes in MB and the uptime, nothing about any user:
 *
 * - rss: resident memory, what a host's limit is compared with
 * - peakRss: the highest rss since this process started
 * - heapUsed, external: the JS heap and the buffers held outside it
 */

import { newWork } from "../work-context.js";

const INTERVAL_MS = 10 * 60 * 1000;
const MB = 1024 * 1024;

export function memoryLine(
  usage: Pick<NodeJS.MemoryUsage, "rss" | "heapUsed" | "external">,
  /** As process.resourceUsage() reports it: in kilobytes. */
  maxRssKb: number,
  uptimeSeconds: number,
): string {
  const mb = (bytes: number) => Math.round(bytes / MB);
  return (
    `[memory] rss=${mb(usage.rss)}MB peakRss=${mb(maxRssKb * 1024)}MB ` +
    `heapUsed=${mb(usage.heapUsed)}MB external=${mb(usage.external)}MB ` +
    `uptime=${Math.round(uptimeSeconds / 60)}min`
  );
}

/** Logs now and then every ten minutes. Never keeps the process alive. */
export function startMemoryLog(): void {
  const log = () =>
    console.log(
      memoryLine(process.memoryUsage(), process.resourceUsage().maxRSS, process.uptime()),
    );
  log();
  setInterval(newWork(log), INTERVAL_MS).unref();
}
