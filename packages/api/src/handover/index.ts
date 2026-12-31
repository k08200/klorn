/**
 * What index.ts needs of the hand-over: one start that reads API_START_ROLE,
 * and what to do before the exit. Unset, the start is the one from before.
 */

import type { FastifyInstance } from "fastify";
import { bootSchedulerDelayMs } from "../boot-stagger.js";
import { startSendQueue } from "../mail/send-queue.js";
import { closeAllClients, getClientCount } from "../websocket.js";
import { openDoor } from "./door.js";
import { createHandOver, type HandOver } from "./hand-over.js";
import { createLiveLease, type LiveLease } from "./live-lease.js";
import type { StartRole } from "./role.js";
import { startSchedulers } from "./schedulers.js";
import { databaseChecks, warmUp, warmUpReads, warmUpUserId } from "./warm-up.js";

/** The hard limit of an exit from before the hand-over. */
export const EXIT_LIMIT_MS = 10_000;
/**
 * With a role: time for runs and open requests to end. The container's own
 * limit (docker stop --time) must be longer.
 */
export const EXIT_LIMIT_WITH_ROLE_MS = 120_000;
/** Kept of that for the requests, once the runs have had their time. */
const FOR_REQUESTS_MS = 40_000;

let handOver: HandOver | null = null;

export async function startBackgroundWork(options: {
  startRole: StartRole | null;
  brake: boolean;
  app: FastifyInstance;
}): Promise<void> {
  const { startRole, brake, app } = options;
  if (startRole === null) {
    // Undo send (MAIL_V3): user-initiated sends still held when the process
    // stopped leave now (restart policy, mail/send-queue.ts), whatever the flag
    // says today; then the sweep backs up the per-send timers. Not an agent
    // loop: it only sends what a user already sent. Never rejects.
    startSendQueue();
    // Background schedulers start 30–45 s after listen, once the previous
    // instance of a deploy has stopped and released its pool (boot-stagger.ts).
    // Each scheduler keeps its own interval.
    const bootDelayMs = bootSchedulerDelayMs();
    console.log(`[STARTUP] background schedulers start in ${Math.round(bootDelayMs / 1000)}s`);
    setTimeout(() => void startSchedulers({ brake }), bootDelayMs);
    return;
  }
  let lease: LiveLease | null = null;
  const made = createHandOver({
    brake,
    lease: () => {
      lease ??= createLiveLease({ onLost: () => made.lostLease() });
      return lease;
    },
  });
  handOver = made;
  await openDoor({
    handOver: made,
    warmUp: () => warmUp(warmUpReads(app, warmUpUserId()), databaseChecks(warmUpUserId())),
    closeConnections: closeAllClients,
    connections: () => getClientCount(),
  });
  void made.boot(startRole);
}

/** How long the exit may take in all. */
export function exitLimitMs(): number {
  return handOver ? EXIT_LIMIT_WITH_ROLE_MS : EXIT_LIMIT_MS;
}

/** Before the server closes. Without a role there is nothing to wait for, as before. */
export async function beforeExit(): Promise<void> {
  if (!handOver) return;
  await handOver.beforeExit(EXIT_LIMIT_WITH_ROLE_MS - FOR_REQUESTS_MS);
  // Open connections would hold the close until the hard limit.
  await closeAllClients(0);
}
