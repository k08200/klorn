import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectFeatureFlags } from "../ops/feature-flags.js";

// Who may send a mail they wrote themselves (billing/own-send.ts), and which
// routes ask for it. The limit is in free-own-send-pg.test.ts.
const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { user: { findUnique } } }));

const ROUTES = join(__dirname, "..", "routes");

afterEach(() => {
  findUnique.mockReset();
  vi.unstubAllEnvs();
  vi.doUnmock("../billing/stripe.js");
  vi.resetModules();
});

async function guard(user: { plan: string; role?: string }, env: Record<string, string>) {
  vi.stubEnv("PAYWALL_ENABLED", "true");
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  vi.resetModules();
  findUnique.mockResolvedValue({ role: "USER", ...user });
  const { requireOwnSend } = await import("../billing/entitlement-guard.js");
  const { isFreeSender } = await import("../billing/own-send.js");
  const request = { userId: "u1" } as never;
  const answer = { status: 200, code: "" };
  await requireOwnSend(request, {
    code(status: number) {
      answer.status = status;
      return this;
    },
    send(body: { code: string }) {
      answer.code = body.code;
      return this;
    },
  } as never);
  return { ...answer, limited: isFreeSender(request) };
}

describe("requireOwnSend", () => {
  const ON = { FREE_OWN_SEND_ENABLED: "true" };
  const REFUSED = { status: 403, code: "ENTITLEMENT_REQUIRED", limited: false };
  const FREE_PASS = { status: 200, code: "", limited: true };
  const PASS = { status: 200, code: "", limited: false };

  it("Free: refused while off, admitted with the limit while on", async () => {
    expect(await guard({ plan: "FREE" }, { FREE_OWN_SEND_ENABLED: "" })).toEqual(REFUSED);
    expect(await guard({ plan: "FREE" }, ON)).toEqual(FREE_PASS);
    expect(await guard({ plan: "FREE" }, { FREE_OWN_SEND_ENABLED: "on" })).toEqual(FREE_PASS);
  });

  it("cohort: only the users in it", async () => {
    const cohort = (ids: string) => ({
      FREE_OWN_SEND_ENABLED: "cohort",
      ROLLOUT_COHORT_USER_IDS: ids,
    });
    expect(await guard({ plan: "FREE" }, cohort("u1"))).toEqual(FREE_PASS);
    expect(await guard({ plan: "FREE" }, cohort("u2"))).toEqual(REFUSED);
  });

  it.each([["PRO"], ["TEAM"], ["ENTERPRISE"]])("%s: no limit, on or off", async (plan) => {
    expect(await guard({ plan }, ON)).toEqual(PASS);
    expect(await guard({ plan }, { FREE_OWN_SEND_ENABLED: "" })).toEqual(PASS);
  });

  it("an admin on Free has no limit", async () => {
    expect(await guard({ plan: "FREE", role: "ADMIN" }, ON)).toEqual(PASS);
  });

  it("a hard-walled user stays out with the switch on", async () => {
    vi.doMock("../billing/stripe.js", () => ({
      isEntitled: () => false,
      isHardPaywalled: () => true,
    }));
    expect(await guard({ plan: "FREE" }, ON)).toEqual(REFUSED);
  });

  it("is a no-op without a database read while the paywall is off", async () => {
    expect(await guard({ plan: "FREE" }, { ...ON, PAYWALL_ENABLED: "" })).toEqual(PASS);
    expect(findUnique).not.toHaveBeenCalled();
  });
});

describe("the routes a Free user's own mail opens", () => {
  it("are send, compose, reply and forward, and no other", () => {
    const opened = readdirSync(ROUTES)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => {
        const source = readFileSync(join(ROUTES, file), "utf8");
        return [...source.matchAll(/preHandler: [^\n]*requireOwnSend/g)].map(({ index }) => {
          const path = [...source.slice(0, index).matchAll(/app\.post\(\s*"([^"]+)"/g)].at(-1);
          return `${file} ${path?.[1]}`;
        });
      });
    expect(opened.sort()).toEqual([
      "email-forward.ts /:id/forward",
      "email-mutations.ts /compose",
      "email-mutations.ts /send",
      "email-replies.ts /:id/reply",
      "smart-actions.ts /emails/:id/reply",
    ]);
  });
});

describe("the switch in the operator's list", () => {
  it.each([
    [undefined, false],
    ["false", false],
    ["true", true],
    ["on", true],
    ["cohort", true],
  ])("%s reads %s", (value, on) => {
    const env = value === undefined ? {} : { FREE_OWN_SEND_ENABLED: value };
    expect(collectFeatureFlags(env).dynamic.FREE_OWN_SEND_ENABLED).toBe(on);
  });
});
