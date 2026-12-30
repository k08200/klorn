/**
 * The seconds between the order to stop and the exit, for the only process.
 *
 * Sends and sorting under way may end, and reads are still answered. A write
 * that arrives now is refused before anything of it has begun, so it is either
 * wholly done (it came before the order) or not at all: never taken and then
 * cut off, and never carried out with the answer lost. That is also what the
 * front says about a write while the server is away, so the apps already keep
 * the text and let the user press again. Only this refusal carries the code
 * RESTARTING: a 502 from the front can also mean that the answer was lost.
 *
 * A read that writes (the return from a Google or Microsoft sign-in) is
 * answered like any other. Cut off, its one-time code is spent and no session
 * was handed out: the user signs in again, and nothing is left half done that
 * the next sign-in does not write again.
 */

import type { FastifyInstance } from "fastify";

let leaving = false;

export function refuseNewWrites(): void {
  leaving = true;
}

/** Register after CORS, so that a browser may read the refusal. */
export function registerLastSeconds(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    if (!leaving || ["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
    return reply.code(503).header("Retry-After", "60").send({
      error: "Klorn is restarting. Nothing was sent or changed. Try again in a minute.",
      code: "RESTARTING",
    });
  });
}

/**
 * app.close(), without the wait after it: a request still open at the close is
 * answered, but its connection then stays open for the next one (the front
 * keeps them for a minute and more), and close() waits for that too.
 */
export async function closeServer(app: FastifyInstance): Promise<void> {
  let closed = false;
  const closing = app.close().finally(() => {
    closed = true;
  });
  while (!closed) {
    app.server.closeIdleConnections();
    await Promise.race([closing, new Promise((resolve) => setTimeout(resolve, 100))]);
  }
  await closing;
}

/** Tests only. */
export function _resetLastSecondsForTests(): void {
  leaving = false;
}
