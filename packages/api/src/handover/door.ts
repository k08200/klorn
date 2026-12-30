/**
 * Where the update script gives its orders (hand-over.ts).
 *
 * A server of its own that listens on 127.0.0.1 inside the container, on a port
 * that nothing publishes and Caddy does not know. Only a program started in the
 * container (`docker exec`) reaches it, so the API gets no new address on the
 * internet or on the line between the machines. It exists only while
 * API_START_ROLE is set.
 *
 *   GET  /role                               who this process is, what still runs
 *   POST /warm-up                            times of the four reads (warm-up.ts)
 *   POST /stop-background?waitSeconds=90     200 once all has ended, else 409
 *   POST /take-over                          200 live, else 409; also the way back
 *   POST /close-connections?overSeconds=10   move the apps to the new process
 *
 * Answers hold names of jobs and times: no user, no address, no content.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { logDbFailure } from "../report-db-failure.js";
import type { HandOver } from "./hand-over.js";
import { currentRole } from "./role.js";
import { runningWork } from "./running-work.js";
import type { WarmUpReport } from "./warm-up.js";

export const DOOR_HOST = "127.0.0.1";
export const DOOR_PORT = 3002;

interface DoorOptions {
  handOver: Pick<HandOver, "stopBackground" | "takeOver">;
  warmUp: () => Promise<WarmUpReport>;
  closeConnections: (overMs: number) => Promise<number>;
  connections: () => number;
}

type Answer = { status: number; body: unknown };

function seconds(url: URL, name: string, fallback: number, max: number): number | null {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  if (!/^\d{1,4}$/.test(raw)) return null;
  const value = Number(raw);
  return value <= max ? value : null;
}

async function answer(req: IncomingMessage, options: DoorOptions): Promise<Answer> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const order = `${req.method} ${url.pathname}`;
  const bad: Answer = { status: 400, body: { error: "not a number of seconds that is allowed" } };
  switch (order) {
    case "GET /role":
      return {
        status: 200,
        body: {
          role: currentRole()?.name,
          forMs: currentRole()?.forMs,
          connections: options.connections(),
          background: runningWork("background"),
          requests: runningWork("request"),
        },
      };
    case "POST /warm-up": {
      const report = await options.warmUp();
      return { status: report.ok ? 200 : 409, body: report };
    }
    case "POST /stop-background": {
      const wait = seconds(url, "waitSeconds", 90, 600);
      if (wait === null) return bad;
      const result = await options.handOver.stopBackground(wait * 1000);
      return { status: result.stopped ? 200 : 409, body: result };
    }
    case "POST /take-over": {
      const result = await options.handOver.takeOver();
      return { status: result.live ? 200 : 409, body: result };
    }
    case "POST /close-connections": {
      const over = seconds(url, "overSeconds", 10, 60);
      if (over === null) return bad;
      // While live, the apps are where they belong.
      if (currentRole()?.name === "live") return { status: 409, body: { error: "still live" } };
      return { status: 200, body: { closed: await options.closeConnections(over * 1000) } };
    }
    default:
      return { status: 404, body: { error: "no such order" } };
  }
}

function send(res: ServerResponse, { status, body }: Answer): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(`${JSON.stringify(body)}\n`);
}

/** Resolves once it listens. A port that is taken fails the start of the process. */
export function openDoor(options: DoorOptions, port = DOOR_PORT): Promise<Server> {
  const server = createServer((req, res) => {
    // Orders carry no body; one that comes is not read.
    req.resume();
    answer(req, options)
      .then((result) => send(res, result))
      .catch((err) => {
        logDbFailure("[HANDOVER] order failed", err, { level: "error" });
        send(res, { status: 500, body: { error: "failed" } });
      });
  });
  // The longest wait an order may ask for, and a little more.
  server.requestTimeout = 0;
  server.unref();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, DOOR_HOST, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}
