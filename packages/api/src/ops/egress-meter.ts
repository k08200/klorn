/**
 * Egress meter: one log line per hour with the bytes this instance's network
 * interfaces sent and received in that hour.
 *
 * Render bills a Hobby workspace for outbound bandwidth above 5 GB a month, and
 * its dashboard shows one total. The total does not say whether it moved with
 * the bytes the API sends (query text, Google and LLM requests) or with the
 * bytes it receives (query results, fetched mail), which decides which fix pays.
 * This meter reads both counters from /proc/net/dev (Linux; loopback excluded),
 * so an hour's line can be set against the dashboard and against a deploy.
 *
 * Counts only, never addresses or payloads. OFF by default: set
 * EGRESS_METER_ENABLED=true. A host without /proc/net/dev logs nothing.
 */

import { readFile } from "node:fs/promises";
import { newWork } from "../work-context.js";

export interface InterfaceCounters {
  rxBytes: number;
  txBytes: number;
}

const HOUR_MS = 60 * 60 * 1000;

export function egressMeterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.EGRESS_METER_ENABLED === "true";
}

/**
 * Sums the receive and transmit byte counters of every interface but loopback.
 * Returns null when the text has no interface lines.
 */
export function parseProcNetDev(text: string): InterfaceCounters | null {
  let rxBytes = 0;
  let txBytes = 0;
  let seen = false;
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    if (!name || name === "lo" || name.includes("|")) continue;
    const fields = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    // Receive: bytes packets errs drop fifo frame compressed multicast; then transmit.
    if (fields.length < 16 || !Number.isFinite(fields[0]) || !Number.isFinite(fields[8])) continue;
    rxBytes += fields[0];
    txBytes += fields[8];
    seen = true;
  }
  return seen ? { rxBytes, txBytes } : null;
}

/** The hour's line: megabytes (10^6 bytes) sent and received since `previous`. */
export function egressLine(previous: InterfaceCounters, current: InterfaceCounters): string {
  // A counter that went backwards (interface reset) restarts the window.
  const tx = Math.max(0, current.txBytes - previous.txBytes);
  const rx = Math.max(0, current.rxBytes - previous.rxBytes);
  return `[EGRESS] last hour: sent=${(tx / 1e6).toFixed(1)} MB received=${(rx / 1e6).toFixed(1)} MB`;
}

async function readCounters(): Promise<InterfaceCounters | null> {
  try {
    return parseProcNetDev(await readFile("/proc/net/dev", "utf8"));
  } catch {
    return null;
  }
}

/** Starts the hourly line when the flag is on and the counters are readable. */
export async function startEgressMeter(): Promise<void> {
  if (!egressMeterEnabled()) return;
  let previous = await readCounters();
  if (!previous) return;
  const tick = async (): Promise<void> => {
    const current = await readCounters();
    if (!current || !previous) return;
    console.log(egressLine(previous, current));
    previous = current;
  };
  const timer = setInterval(newWork(tick), HOUR_MS);
  timer.unref();
}
