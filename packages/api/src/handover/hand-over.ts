/**
 * The hand-over of the background work from one API process to the next, so an
 * update needs no stop (API_START_ROLE, role.ts).
 *
 * The update script gives the orders, in this order (docs/deploy/no-stop-update.md):
 *   1. new:  start as a standby, warm up (warm-up.ts)
 *   2. old:  stop the background work; it answers once every run has ended
 *   3. new:  take over
 *   4. the front (Caddy) sends requests to the new one
 *   5. old:  close the live connections, then exit
 *
 * Nothing here moves a step by itself. If the old one cannot end its runs in
 * time it says so and stays `stopping`; the script then orders it to start
 * again. If the script dies between 2 and 3, nobody works in the background:
 * the health answer names the role, and a process that is not live reports to
 * Sentry when no process has been live for NOBODY_LIVE_AFTER_MS.
 */

import { startSendQueue, stopSendQueue } from "../mail/send-queue.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { captureError } from "../sentry.js";
import { newWork } from "../work-context.js";
import type { LiveLease } from "./live-lease.js";
import {
  currentRole,
  manageRole,
  mayStartBackgroundWork,
  type Role,
  type StartRole,
  setRole,
} from "./role.js";
import { runningWork, whenIdle } from "./running-work.js";
import { startSchedulers, stopSchedulers } from "./schedulers.js";

export const NOBODY_LIVE_AFTER_MS = 2 * 60_000;
const NOBODY_LIVE_CHECK_MS = 30_000;
/** A process started as "live" waits this long for a dead one's lease to run out. */
const BOOT_CLAIM_WAIT_MS = 3 * 60_000;
const BOOT_CLAIM_EVERY_MS = 5_000;

export type StopAnswer =
  | { stopped: true; role: Role; tookMs: number }
  | {
      stopped: false;
      role: Role;
      reason: "still_running" | "ordered_to_start" | "database";
      running: { name: string; forMs: number }[];
    };

export type TakeOverAnswer =
  | { live: true; role: Role }
  | { live: false; role: Role; reason: "another_is_live" | "database" | "replaced" };

export interface HandOver {
  boot(start: StartRole): Promise<void>;
  stopBackground(timeoutMs: number): Promise<StopAnswer>;
  takeOver(): Promise<TakeOverAnswer>;
  /** Before the exit: no new background work, and the runs under way get time. */
  beforeExit(timeoutMs: number): Promise<void>;
  /** Another process holds the lease (live-lease.ts). */
  lostLease(): void;
}

const roleNow = (): Role => currentRole()?.name ?? "live";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createHandOver(options: { lease: () => LiveLease; brake: boolean }): HandOver {
  const { brake } = options;
  /** Raised by every order, so a wait can tell that a later order replaced it. */
  let order = 0;
  let leaving = false;

  function startLiveWork(): void {
    setRole("live");
    // Undo times still run: only mail whose time is over leaves now.
    startSendQueue({ keepUndoTimes: true });
    void startSchedulers({ brake });
  }

  function stopLiveWork(): void {
    setRole("stopping");
    stopSendQueue();
    stopSchedulers();
  }

  /** One lease call at a time, so a claim never lands between a release and its answer. */
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(call: () => Promise<T>): Promise<T> {
    const next = last.then(call, call);
    last = next.catch(() => {});
    return next;
  }

  /** One try, for order `mine`. A later order wins over it. */
  async function claimAndStart(mine: number): Promise<TakeOverAnswer> {
    if (roleNow() === "live") return { live: true, role: "live" };
    const no = (reason: "another_is_live" | "database" | "replaced"): TakeOverAnswer => ({
      live: false,
      role: roleNow(),
      reason,
    });
    return inTurn(async () => {
      if (mine !== order) return no("replaced");
      try {
        if (!(await options.lease().claim())) return no("another_is_live");
        if (mine !== order) {
          await options.lease().release();
          return no("replaced");
        }
      } catch (err) {
        logDbFailure("[HANDOVER] take-over failed: no answer from the database", err, {
          level: "error",
        });
        return no("database");
      }
      startLiveWork();
      console.log("[HANDOVER] this process is live: background work started");
      return { live: true, role: "live" };
    });
  }

  async function boot(start: StartRole): Promise<void> {
    manageRole("standby");
    watchForNobodyLive(options.lease);
    if (start === "standby") {
      if (!(await wasLiveBeforeRestart())) {
        console.log("[HANDOVER] standby: requests are answered, no background work");
        return;
      }
      console.log("[HANDOVER] this process was live before its restart and goes on");
    }
    const until = Date.now() + BOOT_CLAIM_WAIT_MS;
    order += 1;
    const mine = order;
    while (mine === order) {
      if ((await claimAndStart(mine)).live || mine !== order) return;
      if (Date.now() >= until) break;
      await sleep(BOOT_CLAIM_EVERY_MS);
    }
    if (mine !== order) return;
    console.error("[HANDOVER] another process is live: this one stays a standby");
    captureError(new Error("API started as live while another process is live"), {
      tags: { scope: "handover.boot" },
    });
  }

  async function wasLiveBeforeRestart(): Promise<boolean> {
    try {
      return await options.lease().wasOurs();
    } catch (err) {
      logDbFailure("[HANDOVER] could not read who was live", err, { level: "error" });
      captureDbFailure("[HANDOVER] could not read who was live", err, {
        tags: { scope: "handover.boot" },
      });
      return false;
    }
  }

  return {
    boot,

    async takeOver() {
      if (leaving) return { live: false, role: roleNow(), reason: "replaced" };
      order += 1;
      return claimAndStart(order);
    },

    async stopBackground(timeoutMs) {
      const startedAt = Date.now();
      order += 1;
      const mine = order;
      if (roleNow() === "stopped" || roleNow() === "standby") {
        return { stopped: true, role: roleNow(), tookMs: 0 };
      }
      stopLiveWork();
      const idle = await whenIdle("background", timeoutMs);
      const failed = (reason: "still_running" | "ordered_to_start" | "database"): StopAnswer => ({
        stopped: false,
        role: roleNow(),
        reason,
        running: runningWork("background"),
      });
      if (mine !== order) return failed("ordered_to_start");
      if (!idle) return failed("still_running");
      try {
        const released = await inTurn(async () => {
          if (mine !== order) return false;
          await options.lease().release();
          return mine === order;
        });
        if (!released) return failed("ordered_to_start");
      } catch (err) {
        logDbFailure("[HANDOVER] live lease not released", err, { level: "error" });
        return failed("database");
      }
      setRole("stopped");
      const tookMs = Date.now() - startedAt;
      console.log(`[HANDOVER] background work stopped after ${tookMs} ms`);
      return { stopped: true, role: "stopped", tookMs };
    },

    async beforeExit(timeoutMs) {
      leaving = true;
      order += 1;
      const wasLive = roleNow() === "live" || roleNow() === "stopping";
      if (roleNow() === "live") stopLiveWork();
      if (!(await whenIdle(undefined, timeoutMs))) {
        const names = runningWork().map(({ name }) => name);
        console.warn(`[HANDOVER] exit cuts off: ${names.join(", ")}`);
      }
      if (wasLive) await inTurn(() => options.lease().leaveSoon());
    },

    lostLease() {
      if (leaving || roleNow() !== "live") return;
      order += 1;
      stopLiveWork();
      setRole("stopped");
      console.error("[HANDOVER] another process is live: background work stopped here");
      captureError(new Error("live lease lost to another process"), {
        tags: { scope: "handover.lease" },
      });
    },
  };
}

/** Reports once when no process at all has been live for a while. */
function watchForNobodyLive(lease: () => LiveLease): void {
  let missingSince: number | null = null;
  let reported = false;
  const check = async () => {
    if (mayStartBackgroundWork()) {
      missingSince = null;
      reported = false;
      return;
    }
    try {
      if (await lease().heldBySomeone()) {
        missingSince = null;
        reported = false;
        return;
      }
    } catch (err) {
      logDbFailure("[HANDOVER] could not read who is live", err);
      return;
    }
    missingSince ??= Date.now();
    if (reported || Date.now() - missingSince < NOBODY_LIVE_AFTER_MS) return;
    reported = true;
    console.error("[HANDOVER] no process is live: no mail is checked and no held mail leaves");
    captureError(new Error("no API process is live"), { tags: { scope: "handover.nobody" } });
  };
  setInterval(newWork(check), NOBODY_LIVE_CHECK_MS).unref();
}
