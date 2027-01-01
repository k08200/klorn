/**
 * A call broken off by a stop is no failure: it makes no error report and takes
 * nothing from what may be reported in that minute. The real SDK, with the
 * options of production; a model that never answers.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as Sentry from "@sentry/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.SENTRY_DSN = "https://public@o0.ingest.sentry.io/0";
  for (const key of ["ANTHROPIC_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY"]) {
    delete process.env[key];
  }
});

vi.mock("../db.js", () => ({ prisma: {}, db: {} }));
vi.mock("../billing/cost-guard.js", () => ({
  checkGlobalCostGate: vi.fn(async () => ({ allowed: true })),
  recordGlobalCostUsage: vi.fn(async () => ({ overCap: false })),
  checkCostGate: vi.fn(async () => ({ allowed: true })),
  recordCostUsage: vi.fn(async () => ({ overCap: false })),
}));
vi.mock("../billing/llm-usage.js", () => ({
  recordLlmUsage: vi.fn(async () => {}),
  estimatePrebillCents: vi.fn(() => 1),
  trueUpCostLedgers: vi.fn(async () => {}),
}));

import { _resetRoleForTests, setRole } from "../handover/role.js";
import { BackgroundStoppedError, isBackgroundStopped, stoppable } from "../handover/stop-signal.js";
import { captureLlmFailure } from "../llm/report-llm-failure.js";
import { reportSentError } from "../mail/sent-errors.js";
import { captureDbFailure } from "../report-db-failure.js";
import {
  buildSentryInitOptions,
  captureError,
  initSentry,
  MAX_REPORTS_PER_MINUTE,
} from "../sentry.js";
import {
  initCapturingSentry,
  SENTRY_FLUSH_MS,
  type SentryCapture,
  TEST_SENTRY_DSN,
} from "./helpers/sentry-capture.js";

const CONTEXT = { tags: { scope: "test" } };
let capture: SentryCapture;
let calls = 0;
const silent = createServer(() => {
  calls += 1;
});
const reports = () => capture.sent().split('"type":"event"').length - 1;

async function expectWholeCeilingLeft() {
  await Sentry.flush(SENTRY_FLUSH_MS);
  expect(reports()).toBe(0);
  for (let i = 0; i < MAX_REPORTS_PER_MINUTE; i++) captureError(new Error(`failure ${i}`));
  await Sentry.flush(SENTRY_FLUSH_MS);
  expect(reports()).toBe(MAX_REPORTS_PER_MINUTE);
}

beforeAll(async () => {
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  process.env.OPENAI_COMPAT_BASE_URL = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/v1`;
  initSentry();
});
beforeEach(async () => {
  _resetRoleForTests();
  await Sentry.close(SENTRY_FLUSH_MS);
  // A new ceiling for each test.
  capture = initCapturingSentry(buildSentryInitOptions(TEST_SENTRY_DSN, "production"));
});
afterAll(async () => {
  _resetRoleForTests();
  silent.closeAllConnections();
  silent.close();
  await Sentry.close(SENTRY_FLUSH_MS);
});

describe("a broken-off call and the error reports", () => {
  it("an open model call makes no report and uses up none", async () => {
    const { createCompletion } = await import("../llm/openai.js");
    const call = stoppable(() =>
      createCompletion({ model: "stand-in", messages: [{ role: "user", content: "hi" }] }),
    );
    const failed = call.then(
      () => undefined,
      (err: unknown) => {
        captureLlmFailure("[TEST] call failed", err, CONTEXT);
        return err;
      },
    );
    await vi.waitFor(() => expect(calls).toBeGreaterThan(0), 10_000);
    setRole("stopping");
    expect(isBackgroundStopped(await failed)).toBe(true);
    await expectWholeCeilingLeft();
  }, 30_000);

  it("nor does any of the ways a failure is reported", async () => {
    const { runFactsShadow } = await import("../judge/v3/shadow.js");
    const stopped = new BackgroundStoppedError();
    const everyReadStops = new Proxy({} as never, {
      get: () => () => {
        throw stopped;
      },
    });
    for (let i = 0; i < MAX_REPORTS_PER_MINUTE * 2; i++) {
      captureError(stopped);
      captureDbFailure("[TEST] db", stopped, CONTEXT);
      captureLlmFailure("[TEST] model", stopped, CONTEXT);
      reportSentError("test", stopped, "u-1");
      await runFactsShadow("u-1", { emailId: "e-1" } as never, null, everyReadStops);
    }
    process.emit("unhandledRejection", stopped, Promise.resolve());
    await expectWholeCeilingLeft();
  }, 30_000);
});
