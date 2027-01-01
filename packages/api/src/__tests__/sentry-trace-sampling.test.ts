/**
 * Only errors are reported: no performance traces, and never more than a
 * ceiling in one minute.
 *
 * These tests run the real SDK with the options of production and look at the
 * envelopes it would send.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as Sentry from "@sentry/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSentryInitOptions, MAX_REPORTS_PER_MINUTE, traceRate } from "../sentry.js";
import { newWork } from "../work-context.js";
import {
  SENTRY_FLUSH_MS as FLUSH_MS,
  initCapturingSentry,
  type SentryCapture,
  TEST_SENTRY_DSN,
} from "./helpers/sentry-capture.js";

/** `<trace id>-<span id>-1`: a caller that says its trace is to be kept. */
const SAMPLED_TRACE_HEADER = "0123456789abcdef0123456789abcdef-0123456789abcdef-1";

const ADDRESS = "person@example.com";

const reports = (capture: SentryCapture) => capture.sent().split('"type":"event"').length - 1;

describe("trace rate", () => {
  it("is 0 unless the setting is a share of 1", () => {
    for (const value of [undefined, "", " ", "0", "-1", "2", "ten"]) {
      expect(traceRate({ SENTRY_TRACE_RATE: value })).toBe(0);
    }
    expect(traceRate({ SENTRY_TRACE_RATE: "0.1" })).toBe(0.1);
  });

  it("leaves every trace option out without a rate", () => {
    const options = buildSentryInitOptions(TEST_SENTRY_DSN, "production");
    expect(options).not.toHaveProperty("tracesSampleRate");
    expect(options).not.toHaveProperty("tracesSampler");
    expect(buildSentryInitOptions(TEST_SENTRY_DSN, "production", 0.1).tracesSampleRate).toBe(0.1);
  });
});

describe("what production sends (real SDK, captured envelopes)", () => {
  let capture: SentryCapture;

  beforeAll(() => {
    capture = initCapturingSentry(buildSentryInitOptions(TEST_SENTRY_DSN, "production"));
  });

  beforeEach(() => {
    capture.reset();
  });

  afterAll(async () => {
    vi.useRealTimers();
    await Sentry.close(FLUSH_MS);
  });

  it("no trace of a request nor of the background work it starts, whatever the caller asks", async () => {
    let passes = 0;
    const background = Promise.withResolvers<void>();
    const server = createServer((_request, response) => {
      const timer = setInterval(
        newWork(() => {
          for (let i = 0; i < 20; i++) {
            Sentry.startSpan({ name: "prisma:client:operation" }, () => undefined);
          }
          if (++passes < 5) return;
          clearInterval(timer);
          background.resolve();
        }),
        1,
      );
      response.end("started");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await fetch(`http://127.0.0.1:${port}/`, { headers: { "sentry-trace": SAMPLED_TRACE_HEADER } });
    await background.promise;
    await new Promise((resolve) => server.close(resolve));
    await Sentry.flush(FLUSH_MS);

    // Where a release is known, the SDK also sends its small count of requests.
    expect(capture.sent()).not.toMatch(/"type":"(?:transaction|span|event)"/);
    expect(capture.sent()).not.toContain("prisma:");
  });

  it("wraps neither the database nor the requests", () => {
    const client = Sentry.getClient();
    for (const name of ["Postgres", "Redis", "GraphQL", "Mongo", "Knex"]) {
      expect(client?.getIntegrationByName(name)).toBeUndefined();
    }
    expect(client?.getIntegrationByName("Prisma")).toEqual({ name: "Prisma" });
  });

  it("an error, and after many in one minute no more until the next", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i < MAX_REPORTS_PER_MINUTE + 20; i++) {
      Sentry.captureException(new Error(`failure ${i} of ${ADDRESS}`));
    }
    await Sentry.flush(FLUSH_MS);
    expect(capture.sent()).toContain("failure 0 of");
    expect(capture.sent()).not.toContain(ADDRESS);
    expect(reports(capture)).toBe(MAX_REPORTS_PER_MINUTE);

    capture.reset();
    vi.setSystemTime(Date.now() + 60_000);
    Sentry.captureException(new Error("one in the next minute"));
    await Sentry.flush(FLUSH_MS);
    expect(reports(capture)).toBe(1);
  });
});
