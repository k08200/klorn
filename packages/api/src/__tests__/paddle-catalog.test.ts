import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findPlanPrice,
  NEEDED_WEBHOOK_EVENTS,
  runPaddlePrices,
  webhookProblems,
} from "../billing/paddle-catalog.js";

/**
 * scripts/paddle-prices.ts against a Paddle that lives in memory: what it says,
 * what it makes, and above all what it never does. The real Paddle is not
 * reached: every test injects fetch.
 */

const LIVE_KEY = "pdl_live_made-up";
const SANDBOX_KEY = "pdl_sdbx_made-up";

type Json = Record<string, unknown>;

function proPrice(over: Json = {}): Json {
  return {
    id: "pri_old",
    product_id: "pro_main",
    name: "Pro monthly",
    description: "Pro",
    status: "active",
    tax_mode: "internal",
    unit_price: { amount: "2999", currency_code: "USD" },
    billing_cycle: { interval: "month", frequency: 1 },
    trial_period: { interval: "day", frequency: 7 },
    quantity: { minimum: 1, maximum: 1 },
    custom_data: null,
    ...over,
  };
}

function subscription(status: string, ...priceIds: string[]): Json {
  return {
    id: `sub_${Math.random()}`,
    status,
    customer_id: "ctm_person",
    items: priceIds.map((id) => ({ price: { id } })),
  };
}

const goodWebhook = (): Json => ({
  id: "ntfset_1",
  destination: "https://api.example.test/api/webhook/paddle?token=hidden",
  active: true,
  endpoint_secret_key: "pdl_ntfset_signing_secret",
  subscribed_events: NEEDED_WEBHOOK_EVENTS.map((name) => ({ name })),
});

class FakePaddle {
  products: Json[] = [
    { id: "pro_main", name: "Klorn", tax_category: "saas", status: "active", custom_data: null },
  ];
  prices: Json[] = [proPrice()];
  webhooks: Json[] = [goodWebhook()];
  subscriptions: Json[] = [];
  requests: Array<{ method: string; origin: string; path: string; body: Json | null }> = [];
  /** Answer for a request, before the normal one: a Response, or a thrown error. */
  intercept: (method: string, path: string, nth: number) => Response | null = () => null;
  pageSize = 200;

  readonly fetch = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(String(init.body)) as Json) : null;
    this.requests.push({ method, origin: url.origin, path: url.pathname, body });
    const nth = this.requests.filter((r) => r.method === method && r.path === url.pathname).length;
    const early = this.intercept(method, url.pathname, nth);
    if (early) return early;
    const store = {
      "/products": this.products,
      "/prices": this.prices,
      "/notification-settings": this.webhooks,
      "/subscriptions": this.subscriptions,
    }[url.pathname];
    if (!store) return Response.json({ error: { code: "not_found" } }, { status: 404 });
    if (method === "POST") {
      const made: Json = {
        id: `${url.pathname === "/prices" ? "pri" : "pro"}_new${store.length}`,
        status: "active",
        ...body,
      };
      store.push(made);
      return Response.json({ data: made }, { status: 201 });
    }
    const from = Number(url.searchParams.get("after") ?? 0);
    const next = new URL(url);
    next.searchParams.set("after", String(from + this.pageSize));
    return Response.json({
      data: store.slice(from, from + this.pageSize),
      meta: {
        pagination: { has_more: from + this.pageSize < store.length, next: next.toString() },
      },
    });
  }) as unknown as typeof fetch;

  get posts() {
    return this.requests.filter((r) => r.method !== "GET");
  }
}

const SETTINGS = [
  "PADDLE_PRO_PRICE_ID",
  "PADDLE_MAX_PRICE_ID",
  "PADDLE_EXTRA_USAGE_PRICE_ID",
  "PADDLE_PRO_PRICE_IDS_OLD",
];

let paddle: FakePaddle;
let lines: string[];

async function run(args: string[] = [], env: Record<string, string> = {}): Promise<number> {
  lines = [];
  return runPaddlePrices({
    args,
    env: { PADDLE_API_KEY: LIVE_KEY, ...env },
    fetchImpl: paddle.fetch,
    say: (line) => lines.push(line),
  });
}
const said = () => lines.join("\n");

beforeEach(() => {
  for (const name of SETTINGS) vi.stubEnv(name, "");
  vi.stubEnv("PADDLE_PRO_PRICE_ID", "pri_old");
  paddle = new FakePaddle();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("which account", () => {
  it("names the account in the very first line, before any request", async () => {
    const firstLines: string[] = [];
    for (const env of [
      { PADDLE_API_KEY: LIVE_KEY },
      { PADDLE_API_KEY: LIVE_KEY, PADDLE_ENV: "production" },
      { PADDLE_API_KEY: SANDBOX_KEY, PADDLE_ENV: "sandbox" },
    ]) {
      const order: string[] = [];
      const fresh = new FakePaddle();
      await runPaddlePrices({
        args: [],
        env,
        fetchImpl: ((url: string, init: RequestInit) => {
          order.push("request");
          return fresh.fetch(url, init);
        }) as typeof fetch,
        say: (line) => order.push(line),
      });
      firstLines.push(order[0]);
      const real = env.PADDLE_ENV !== "sandbox";
      expect(new Set(fresh.requests.map((r) => r.origin))).toEqual(
        new Set([real ? "https://api.paddle.com" : "https://sandbox-api.paddle.com"]),
      );
    }
    expect(firstLines[0]).toMatch(/^REAL ACCOUNT/);
    expect(firstLines[1]).toMatch(/^REAL ACCOUNT/);
    expect(firstLines[2]).toMatch(/^SANDBOX/);
  });

  it.each([
    ["a sandbox key on the real account", { PADDLE_API_KEY: SANDBOX_KEY }],
    ["a real key on the sandbox", { PADDLE_ENV: "sandbox" }],
    ["a mistyped account", { PADDLE_ENV: "Sandbox" }],
    ["no key", { PADDLE_API_KEY: "" }],
  ])("asks Paddle nothing with %s", async (_what, env) => {
    expect(await run(["--create"], env)).toBe(1);
    expect(paddle.requests).toEqual([]);
    expect(said()).toContain("Nothing was read or made.");
  });

  it("makes nothing when an old key without a prefix opens the other account", async () => {
    paddle.prices = [proPrice({ id: "pri_other_account" })];
    expect(await run(["--create"], { PADDLE_API_KEY: "a".repeat(50) })).toBe(1);
    expect(paddle.posts).toEqual([]);
    expect(said()).toContain("this account has no price pri_old");
  });
});

describe("looking", () => {
  it("changes nothing and lists what is there and what is missing", async () => {
    paddle.subscriptions = [
      subscription("active", "pri_old"),
      subscription("past_due", "pri_old"),
      subscription("canceled", "pri_old"),
      subscription("paused", "pri_old"),
    ];
    expect(await run()).toBe(0);
    expect(paddle.posts).toEqual([]);
    expect(said()).toContain(
      'pri_old "Pro monthly", $29.99 USD every 1 month(s), tax: internal, trial: 7 day(s), ' +
        "quantity: 1-1, active, running subscriptions: 2",
    );
    expect(said()).toContain("MISSING  Klorn Pro, $19.99 a month");
    expect(said()).toContain("MISSING  Klorn Max, $49.99 a month");
    expect(said()).toContain("MISSING  Klorn extra usage, $10.00 once");
    expect(said()).toContain("https://api.example.test/api/webhook/paddle, active, events: price.");
    expect(said()).not.toContain("WEBHOOK  ");
  });

  it("shows no key, no signing secret and no person", async () => {
    paddle.subscriptions = [subscription("active", "pri_old")];
    paddle.products[0].name = `Klorn ${LIVE_KEY}`;
    await run();
    expect(said()).not.toContain(LIVE_KEY);
    expect(said()).not.toMatch(/ctm_person|sub_0|signing_secret|hidden/);
  });

  it("does not repeat the message of a failed request, which can quote the key", async () => {
    paddle.intercept = () => {
      throw new TypeError(`Headers.append: "Bearer ${LIVE_KEY}" is an invalid header value.`);
    };
    expect(await run()).toBe(1);
    expect(said()).not.toMatch(/Bearer|secretsecret/);
  });

  it("reads every page, and sends the key to no other address", async () => {
    paddle.pageSize = 1;
    paddle.subscriptions = [1, 2, 3].map(() => subscription("active", "pri_old"));
    await run();
    expect(said()).toContain("running subscriptions: 3");

    paddle.intercept = (_method, path) =>
      path === "/products"
        ? Response.json({
            data: [],
            meta: { pagination: { has_more: true, next: "https://evil.test/products" } },
          })
        : null;
    paddle.requests = [];
    expect(await run()).toBe(1);
    expect(paddle.requests.map((r) => r.origin)).toEqual(["https://api.paddle.com"]);
  });

  it("goes on without what the key may not read, and says so", async () => {
    paddle.intercept = (_method, path) =>
      path === "/subscriptions" || path === "/notification-settings"
        ? Response.json({ error: { code: "forbidden", detail: "no" } }, { status: 403 })
        : null;
    expect(await run()).toBe(0);
    expect(said()).toContain("running subscriptions: not readable");
    expect(said()).toContain("cannot be read with this key");
  });

  it("names the webhook events that are missing", () => {
    const webhook = { ...goodWebhook(), subscribed_events: [{ name: "subscription.created" }] };
    expect(webhookProblems([webhook])[0]).toContain("subscription.canceled");
    expect(webhookProblems([{ ...goodWebhook(), active: false }])[0]).toContain("No active");
    expect(webhookProblems([goodWebhook()])).toEqual([]);
  });

  it("refuses an argument it does not know", async () => {
    expect(await run(["--crate"])).toBe(1);
    expect(paddle.requests).toEqual([]);
  });
});

describe("--create", () => {
  it("makes the three prices like the present one, without a trial", async () => {
    expect(await run(["--create"])).toBe(0);
    expect(paddle.posts.map((r) => r.path)).toEqual(["/prices", "/prices", "/prices"]);
    const common = {
      product_id: "pro_main",
      trial_period: null,
      tax_mode: "internal",
      quantity: { minimum: 1, maximum: 1 },
    };
    const month = { interval: "month", frequency: 1 };
    expect(paddle.posts.map((r) => r.body)).toEqual([
      expect.objectContaining({
        ...common,
        unit_price: { amount: "1999", currency_code: "USD" },
        billing_cycle: month,
      }),
      expect.objectContaining({
        ...common,
        unit_price: { amount: "4999", currency_code: "USD" },
        billing_cycle: month,
      }),
      expect.objectContaining({
        ...common,
        unit_price: { amount: "1000", currency_code: "USD" },
        billing_cycle: null,
      }),
    ]);
    expect(said()).toContain("  PADDLE_PRO_PRICE_ID=pri_new1\n  PADDLE_PRO_PRICE_IDS_OLD=pri_old");
    expect(said()).toContain("  PADDLE_MAX_PRICE_ID=pri_new2");
    expect(said()).toContain("  PADDLE_EXTRA_USAGE_PRICE_ID=pri_new3");
  });

  it("makes nothing the second time, before and after the settings are changed", async () => {
    await run(["--create"]);
    const before = JSON.stringify(paddle.prices);
    for (const pro of ["pri_old", "pri_new1"]) {
      vi.stubEnv("PADDLE_PRO_PRICE_ID", pro);
      vi.stubEnv("PADDLE_PRO_PRICE_IDS_OLD", pro === "pri_old" ? "" : "pri_old");
      paddle.requests = [];
      expect(await run(["--create"])).toBe(0);
      expect(paddle.posts).toEqual([]);
      expect(said()).toContain("nothing was made");
      expect(said()).toContain(
        "  PADDLE_PRO_PRICE_ID=pri_new1\n  PADDLE_PRO_PRICE_IDS_OLD=pri_old",
      );
    }
    expect(JSON.stringify(paddle.prices)).toBe(before);
  });

  it("stops at a refusal half-way, and the next run makes only the rest", async () => {
    paddle.intercept = (method, path, nth) =>
      method === "POST" && path === "/prices" && nth === 2
        ? Response.json({ error: { code: "bad_request", detail: "try later" } }, { status: 400 })
        : null;
    expect(await run(["--create"])).toBe(1);
    expect(said()).toContain("bad_request: try later");
    expect(said()).toContain("PADDLE_PRO_PRICE_ID=pri_new1");
    expect(said()).not.toContain("PADDLE_MAX_PRICE_ID=pri");

    paddle.intercept = () => null;
    paddle.requests = [];
    expect(await run(["--create"])).toBe(0);
    expect(paddle.posts.map((r) => (r.body?.unit_price as Json).amount)).toEqual(["4999", "1000"]);
  });

  it("does not make a price twice when the answer to the first try was lost", async () => {
    const realFetch = paddle.fetch;
    let lost = false;
    const losing = (async (url: string, init: RequestInit) => {
      const res = await realFetch(url, init);
      if (init.method === "POST" && !lost) {
        lost = true;
        throw new DOMException("timed out", "TimeoutError");
      }
      return res;
    }) as typeof fetch;
    lines = [];
    const env = { PADDLE_API_KEY: LIVE_KEY };
    const say = (line: string) => lines.push(line);
    expect(await runPaddlePrices({ args: ["--create"], env, fetchImpl: losing, say })).toBe(1);
    expect(said()).toContain("may or may not have been made");
    expect(paddle.posts).toHaveLength(1);
    await run(["--create"]);
    expect(paddle.prices.filter((p) => (p.unit_price as Json).amount === "1999")).toHaveLength(1);
    expect(paddle.prices).toHaveLength(4);
  });

  it("takes a fitting price that was made by hand", async () => {
    paddle.prices.push(
      proPrice({
        id: "pri_hand",
        unit_price: { amount: "4999", currency_code: "USD" },
        trial_period: null,
      }),
    );
    await run(["--create"]);
    expect(said()).toContain("Klorn Max, $49.99 a month: pri_hand (made by hand)");
    expect(paddle.posts).toHaveLength(2);
  });

  it("reports its own price that somebody changed or archived, and makes no second one", async () => {
    await run(["--create"]);
    const max = paddle.prices.find((p) => p.id === "pri_new2") as Json;
    max.status = "archived";
    (paddle.prices[1] as Json).trial_period = { interval: "day", frequency: 7 };
    paddle.requests = [];
    await run(["--create"]);
    expect(paddle.posts).toEqual([]);
    expect(said()).toContain("WRONG    Klorn Max");
    expect(said()).toContain("must have none");
    expect(said()).not.toContain("PADDLE_MAX_PRICE_ID=pri");
  });

  it("does not sell Max under a product named Pro", async () => {
    paddle.products[0].name = "Klorn Pro";
    await run();
    expect(said()).toContain('under a new product "Klorn Max"');
    expect(paddle.posts).toEqual([]);
    await run(["--create"]);
    const productOf = (cents: string) => {
      const price = paddle.prices.find((p) => (p.unit_price as Json).amount === cents) as Json;
      return paddle.products.find((p) => p.id === price.product_id);
    };
    expect(productOf("1999")).toMatchObject({ id: "pro_main" });
    expect(productOf("4999")).toMatchObject({ name: "Klorn Max", tax_category: "saas" });
    expect(productOf("1000")).toMatchObject({ name: "Klorn extra usage", tax_category: "saas" });
    paddle.requests = [];
    await run(["--create"]);
    expect(paddle.posts).toEqual([]);
  });

  it("uses the product of a try that stopped between product and price", async () => {
    paddle.products[0].name = "Klorn Pro";
    paddle.intercept = (method, path, nth) =>
      method === "POST" && path === "/prices" && nth === 2
        ? Response.json({ error: { code: "bad_request" } }, { status: 400 })
        : null;
    await run(["--create"]);
    paddle.intercept = () => null;
    await run(["--create"]);
    expect(paddle.products.filter((p) => p.name === "Klorn Max")).toHaveLength(1);
  });

  it.each([
    ["is not set", ""],
    ["is archived", proPrice({ status: "archived" })],
    ["adds tax on top", proPrice({ tax_mode: "external" })],
    ["is a one-time price", proPrice({ billing_cycle: null })],
  ])("makes nothing when the present Pro price %s", async (_what, price) => {
    if (typeof price === "string") vi.stubEnv("PADDLE_PRO_PRICE_ID", price);
    else paddle.prices = [price];
    expect(await run(["--create"])).toBe(1);
    expect(paddle.posts).toEqual([]);
    expect(said()).toContain("Nothing can be made");
  });

  it("knows only GET and POST, and posts only products and prices", async () => {
    await run(["--create"]);
    expect(new Set(paddle.requests.map((r) => r.method))).toEqual(new Set(["GET", "POST"]));
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(resolve(here, "../billing/paddle-catalog.ts"), "utf8");
    expect(source).not.toMatch(/"(PATCH|PUT|DELETE)"/);
  });
});

it("a price of another shape is never taken for one of ours", () => {
  expect(findPlanPrice("pro", [proPrice()])).toEqual({ kind: "missing" });
  expect(findPlanPrice("extra", [{ id: "x" }])).toEqual({ kind: "missing" });
});
