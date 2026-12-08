/**
 * Trace sampling: only work that starts a trace of its own is sampled.
 *
 * The SDK's default Prisma integration opens a span for every query. Inside a
 * request that span is a child and rides on the request's transaction. In the
 * scheduler (no request, no parent span) each query opened a trace of its own,
 * so at 10% sampling roughly one background query in ten left the API as a
 * separate ~5 KB transaction. A local run of 20 background queries against
 * Postgres with the production options at a 1.0 rate captured 44 transactions
 * and 114 KB of envelopes. That is outbound traffic Render bills.
 *
 * These tests run the real SDK with the production options and assert on the
 * envelopes it would send.
 */
import * as Sentry from "@sentry/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildSentryInitOptions } from "../sentry.js";
import {
  SENTRY_FLUSH_MS as FLUSH_MS,
  initCapturingSentry,
  type SentryCapture,
  TEST_SENTRY_DSN,
} from "./helpers/sentry-capture.js";

type SamplerContext = Parameters<NonNullable<Sentry.NodeOptions["tracesSampler"]>>[0];

function samplerContext(name: string, parentSampled?: boolean): SamplerContext {
  return {
    name,
    attributes: {},
    parentSampled,
    // The SDK's own contract: the parent's decision when there is one, else the fallback.
    inheritOrSampleWith: (fallback: number) =>
      parentSampled === undefined ? fallback : parentSampled ? 1 : 0,
  };
}

function productionSampler(): NonNullable<Sentry.NodeOptions["tracesSampler"]> {
  const sampler = buildSentryInitOptions(TEST_SENTRY_DSN, "production").tracesSampler;
  if (!sampler) throw new Error("production options carry no tracesSampler");
  return sampler;
}

describe("trace sampler (production options)", () => {
  it("never samples a Prisma span that starts a trace of its own", () => {
    const sample = productionSampler();
    expect(sample(samplerContext("prisma:client:operation"))).toBe(0);
    expect(sample(samplerContext("prisma:client:load_engine"))).toBe(0);
    expect(sample(samplerContext("prisma:client:detect_platform"))).toBe(0);
  });

  it("samples a request at the production rate, as tracesSampleRate did", () => {
    const sample = productionSampler();
    expect(sample(samplerContext("GET /api/emails"))).toBe(0.1);
  });

  it("keeps an incoming trace's own decision", () => {
    const sample = productionSampler();
    expect(sample(samplerContext("GET /api/emails", true))).toBe(1);
    expect(sample(samplerContext("GET /api/emails", false))).toBe(0);
  });

  it("samples every request outside production, as before", () => {
    const options = buildSentryInitOptions(TEST_SENTRY_DSN, "development");
    const sample = options.tracesSampler;
    if (!sample) throw new Error("development options carry no tracesSampler");
    expect(sample(samplerContext("GET /api/emails"))).toBe(1);
    expect(sample(samplerContext("prisma:client:operation"))).toBe(0);
    // One way to set the rate: a tracesSampleRate next to a sampler is ignored and misleads.
    expect(options.tracesSampleRate).toBeUndefined();
  });
});

describe("trace sampling (real SDK, captured envelopes)", () => {
  let capture: SentryCapture;

  beforeAll(() => {
    capture = initCapturingSentry(buildSentryInitOptions(TEST_SENTRY_DSN, "test"));
  });

  beforeEach(() => {
    capture.reset();
  });

  afterAll(async () => {
    await Sentry.close(FLUSH_MS);
  });

  it("sends no transaction for a background Prisma query", async () => {
    Sentry.startSpan({ name: "prisma:client:operation" }, () => {
      Sentry.startSpan({ name: "prisma:engine:query" }, () => undefined);
    });
    await Sentry.flush(FLUSH_MS);

    expect(capture.sent()).not.toContain("prisma:client:operation");
    expect(capture.sent()).not.toContain('"type":"transaction"');
  });

  it("still sends a request's transaction with its Prisma spans inside", async () => {
    Sentry.startSpan({ name: "GET /api/emails", op: "http.server", forceTransaction: true }, () => {
      Sentry.startSpan({ name: "prisma:client:operation" }, () => undefined);
    });
    await Sentry.flush(FLUSH_MS);

    const payload = capture.sent();
    expect(payload).toContain('"type":"transaction"');
    expect(payload).toContain("GET /api/emails");
    expect(payload).toContain("prisma:client:operation");
  });
});
