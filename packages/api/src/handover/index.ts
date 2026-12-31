/**
 * What index.ts needs of the hand-over: one start that reads API_START_ROLE,
 * and what to do before the exit. Unset, the start is the one from before.
 */

import type { FastifyInstance } from "fastify";
import { bootSchedulerDelayMs } from "../boot-stagger.js";
import { startSendQueue, stopSendQueue } from "../mail/send-queue.js";
import { closeAllClients, dropAllClients, getClientCount } from "../websocket.js";
import { openDoor } from "./door.js";
import { createHandOver, type HandOver } from "./hand-over.js";
import { refuseNewWrites } from "./last-seconds.js";
import { createLiveLease, type LiveLease } from "./live-lease.js";
import { type StartRole, setRole } from "./role.js";
import { runningWork, whenIdle } from "./running-work.js";
import { startSchedulers, stopSchedulers } from "./schedulers.js";
import { databaseChecks, warmUp, warmUpReads, warmUpUserId } from "./warm-up.js";

/** The hard limit of an exit without a role. Below the 30 s the hosts give (docker stop -t 30). */
export const EXIT_LIMIT_MS = 27_000;
/** Of that, for sends and sorting under way. Requests are still answered meanwhile. */
export const EXIT_WORK_LIMIT_MS = 20_000;
/**
 * With a role: time for runs and open requests to end. The container's own
 * limit (docker stop --time) must be longer.
 */
export const EXIT_LIMIT_WITH_ROLE_MS = 120_000;
/** Kept of that for the requests, once the runs have had their time. */
const FOR_REQUESTS_MS = 40_000;

let handOver: HandOver | null = null;
let bootTimer: NodeJS.Timeout | undefined;

export async function startBackgroundWork(options: {
  startRole: StartRole | null;
  brake: boolean;
  app: FastifyInstance;
}): Promise<void> {
  const { startRole, brake, app } = options;
  if (startRole === null) {
    // Undo send (MAIL_V3): user-initiated sends still held when the process
    // stopped get their undo time again and leave then (restart policy,
    // mail/send-queue.ts), whatever the flag says today; the sweep backs up the
    // per-send timers. Not an agent loop: it only sends what a user already
    // sent. Never rejects.
    startSendQueue();
    // Background schedulers start 30–45 s after listen, once the previous
    // instance of a deploy has stopped and released its pool (boot-stagger.ts).
    // Each scheduler keeps its own interval.
    const bootDelayMs = bootSchedulerDelayMs();
    console.log(`[STARTUP] background schedulers start in ${Math.round(bootDelayMs / 1000)}s`);
    bootTimer = setTimeout(() => void startSchedulers({ brake }), bootDelayMs);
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

/** Before the server closes: end what runs, then the open connections, which would hold the close. */
export async function beforeExit(): Promise<void> {
  if (handOver) await handOver.beforeExit(EXIT_LIMIT_WITH_ROLE_MS - FOR_REQUESTS_MS);
  else await endWork();
  await dropAllClients();
}

/**
 * The only process stops: it takes no new write (last-seconds.ts), starts
 * nothing more, and lets sends and sorting end. What is cut off after the limit is what a
 * crash cuts off, and is taken up in the same way: a mail without a lane is
 * sorted by the next sweep, a held mail not yet begun leaves after the next start,
 * and one cut off in the middle is reported, never sent again by itself.
 */
async function endWork(): Promise<void> {
  refuseNewWrites();
  clearTimeout(bootTimer);
  setRole("stopping");
  stopSendQueue();
  stopSchedulers();
  if (await whenIdle(undefined, EXIT_WORK_LIMIT_MS)) return;
  const names = runningWork().map(({ name }) => name);
  console.warn(`[SHUTDOWN] exit cuts off: ${names.join(", ")}`);
}
