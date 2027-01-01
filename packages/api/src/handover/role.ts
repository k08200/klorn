/**
 * Which of two running API processes does the background work.
 *
 * An update without a stop runs the old and the new version side by side for a
 * few minutes. Both answer requests, but only one may poll mailboxes, send held
 * mail and run the schedulers. That one is `live`.
 *
 * API_START_ROLE turns this on:
 *   unset      As before this existed: the process is live, nothing here runs.
 *   "live"     The process that serves today. It says so in the database
 *              (live-lease.ts), so that no second one can start.
 *   "standby"  A new version being prepared: it answers requests and starts no
 *              background work until it is told to take over (door.ts).
 * Any other value refuses the start: a typo must not give two live processes.
 *
 * Imports only the stop signal it raises: work-context.ts and the mail queue read it.
 */

import { askToStop, endStopping } from "./stop-signal.js";

export type StartRole = "live" | "standby";
/**
 * - `standby`: has not taken over yet
 * - `live`: does the background work
 * - `stopping`: starts nothing more, waits for the runs under way
 * - `stopped`: they have all ended; another process may take over
 */
export type Role = "standby" | "live" | "stopping" | "stopped";

export function readStartRole(env: NodeJS.ProcessEnv = process.env): StartRole | null {
  const raw = (env.API_START_ROLE ?? "").trim();
  if (raw === "") return null;
  if (raw === "live" || raw === "standby") return raw;
  throw new Error('API_START_ROLE must be "live", "standby" or unset');
}

let managed = false;
let role: Role = "live";
let since = Date.now();

/** From here on the process has a role; before it, it is simply live. */
export function manageRole(first: Role): void {
  managed = true;
  setRole(first);
}

export function setRole(next: Role): void {
  if (next === role) return;
  role = next;
  since = Date.now();
  if (next === "stopping") askToStop();
  else endStopping();
}

/** Null while API_START_ROLE is unset. */
export function currentRole(now = Date.now()): { name: Role; forMs: number } | null {
  return managed ? { name: role, forMs: Math.max(0, now - since) } : null;
}

/** Whether this process may start background work. Always true while unset. */
export function mayStartBackgroundWork(): boolean {
  return role === "live";
}

/** Tests only. */
export function _resetRoleForTests(): void {
  managed = false;
  role = "live";
  endStopping();
  since = Date.now();
}
