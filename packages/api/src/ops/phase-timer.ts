import { performance } from "node:perf_hooks";
import type { FastifyReply } from "fastify";

/**
 * Per-phase wall-clock timing of one request, for finding where a slow route
 * spends its time (EMAIL_LIST_TIMING on GET /api/email). Disabled, every call
 * is a no-op: no header, no log line.
 *
 * Enabled, `finish` sets a `Server-Timing` header (visible in the browser's
 * network panel) and logs one `[<label>] total=… a=… b=…` line in ms. The line
 * carries phase names and durations only: no user id, no request content.
 */
export interface PhaseTimer {
  mark(phase: string): void;
  finish(reply: FastifyReply): void;
}

const NOOP: PhaseTimer = { mark: () => {}, finish: () => {} };

/** Phase names are code identifiers; anything else is dropped from the output. */
const PHASE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

export function phaseTimer(
  label: string,
  enabled: boolean,
  now: () => number = () => performance.now(),
  log: (line: string) => void = (line) => console.log(line),
): PhaseTimer {
  if (!enabled) return NOOP;
  const start = now();
  let last = start;
  const phases: Array<[string, number]> = [];
  return {
    mark(phase) {
      const at = now();
      if (PHASE_NAME.test(phase)) phases.push([phase, at - last]);
      last = at;
    },
    finish(reply) {
      const total = now() - start;
      const all: Array<[string, number]> = [...phases, ["total", total]];
      reply.header(
        "Server-Timing",
        all.map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`).join(", "),
      );
      log(`[${label}] ${all.map(([name, ms]) => `${name}=${Math.round(ms)}`).join(" ")}`);
    },
  };
}
