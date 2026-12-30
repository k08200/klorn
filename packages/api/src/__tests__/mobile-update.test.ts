/** GET /api/mobile/update: only a copy below a set minimum is told to update. */
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { minimumFor, mobileUpdateFor, mobileUpdateRoutes } from "../routes/mobile-update.js";

/** The store has 9.9.9 unless a test says otherwise. */
const required = (header: unknown, env: Record<string, string>) =>
  mobileUpdateFor(header, {
    MOBILE_PUBLISHED_VERSION_IOS: "9.9.9",
    MOBILE_PUBLISHED_VERSION_ANDROID: "9.9.9",
    ...env,
  }).required;

describe("mobileUpdateFor", () => {
  it("asks nobody while no minimum is set", () => {
    expect(mobileUpdateFor("ios/1.0.0", {})).toEqual({ required: false, storeUrl: null });
  });

  it.each([
    ["1.0.0", "1.0.1", true],
    ["1.0.1", "1.0.1", false],
    ["1.9.0", "1.10.0", true],
    ["2.0.0", "1.10.3", false],
    ["1.2", "1.2.0", false],
    ["1.2", "1.2.1", true],
  ])("%s against a minimum of %s: %s", (version, minimum, answer) => {
    expect(required(`ios/${version}`, { MOBILE_MIN_VERSION_IOS: minimum })).toBe(answer);
  });

  it("keeps the two platforms apart", () => {
    const env = { MOBILE_MIN_VERSION_IOS: "2.0.0" };
    expect(required("android/1.0.0", env)).toBe(false);
    expect(required("ios/1.0.0", env)).toBe(true);
  });

  it("locks nobody out over a setting or a header it cannot read", () => {
    for (const minimum of ["", "latest", "v2.0.0", "2"]) {
      expect(required("ios/1.0.0", { MOBILE_MIN_VERSION_IOS: minimum })).toBe(false);
    }
    for (const header of [
      undefined,
      "",
      "ios",
      "ios/",
      "web/1.0.0",
      "ios/1.0.0-beta",
      ["ios/1.0.0"],
    ]) {
      expect(required(header, { MOBILE_MIN_VERSION_IOS: "9.0.0" })).toBe(false);
    }
  });

  it.each([
    ["1.2.0", "1.2.0", true],
    ["1.2.0", "1.1.9", false],
    ["1.2.0", "", false],
    ["1.2.0", "soon", false],
  ])("a minimum of %s with %s in the store: in force %s", (minimum, published, inForce) => {
    const env = { MOBILE_MIN_VERSION_IOS: minimum, MOBILE_PUBLISHED_VERSION_IOS: published };
    expect(required("ios/1.0.0", env)).toBe(inForce);
    expect(minimumFor("ios", env).refused === null).toBe(inForce);
  });

  it("gives a store address only for the real stores", () => {
    const url = (value: string) =>
      mobileUpdateFor("ios/1.0.0", { MOBILE_STORE_URL_IOS: value }).storeUrl;
    expect(url("https://apps.apple.com/app/id1")).toBe("https://apps.apple.com/app/id1");
    expect(url("https://apps.apple.com.evil.example/app")).toBeNull();
    expect(url("javascript:alert(1)")).toBeNull();
    expect(mobileUpdateFor("android/1.0.0", {}).storeUrl).toContain("play.google.com");
  });
});

it("answers signed out, and is never cached", async () => {
  const app = Fastify();
  await app.register(mobileUpdateRoutes, { prefix: "/api/mobile" });
  const res = await app.inject({
    url: "/api/mobile/update",
    headers: { "x-klorn-app": "android/1.0.0" },
  });
  expect(res.statusCode).toBe(200);
  expect(res.json().required).toBe(false);
  expect(res.headers["cache-control"]).toBe("no-store");
});

describe("the log at start", () => {
  afterEach(() => vi.unstubAllEnvs());

  const linesFor = async (published: string) => {
    vi.stubEnv("MOBILE_MIN_VERSION_ANDROID", "2.0.0");
    vi.stubEnv("MOBILE_PUBLISHED_VERSION_ANDROID", published);
    const lines: string[] = [];
    const app = Fastify({ logger: { stream: { write: (line: string) => lines.push(line) } } });
    await app.register(mobileUpdateRoutes, { prefix: "/api/mobile" });
    await app.ready();
    return lines.filter((line) => line.includes("MOBILE_MIN_VERSION_ANDROID"));
  };

  it("names a minimum that was refused, and is silent about a good one", async () => {
    expect(await linesFor("1.9.0")).toHaveLength(1);
    expect(await linesFor("2.0.0")).toEqual([]);
  });
});
