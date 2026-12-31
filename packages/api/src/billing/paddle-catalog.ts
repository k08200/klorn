/**
 * What the Paddle account has, what the plans need, and the missing prices
 * (scripts/paddle-prices.ts is the command around this).
 *
 * Two rules hold this file together. It never changes or archives anything that
 * exists: there is no PATCH and no DELETE here, because an edit to a live price
 * is how both price incidents happened (paddle-price-check.ts). And it never
 * shows a secret or a person: not the key, not a webhook's signing secret, not
 * a customer. Subscriptions are only counted.
 */

import { comparePriceObject, formatCents } from "./paddle-price-check.js";
import {
  expectationForPlanPrice,
  OLD_PRO_PRICES_ENV,
  oldProPriceIds,
  PLAN_PRICE_KINDS,
  PLAN_PRICES,
  type PlanPriceKind,
  planPriceId,
} from "./plan-prices.js";

const TIMEOUT_MS = 20_000;
const PAGE_SIZE = 200;
const MAX_PAGES = 500;
/** The key in custom_data that marks what this script made. */
const MARK = "klorn_key";
const WEBHOOK_PATH = "/api/webhook/paddle";
/** What routes/webhook.ts acts on, and transaction.completed for extra usage. */
export const NEEDED_WEBHOOK_EVENTS = [
  "subscription.created",
  "subscription.activated",
  "subscription.trialing",
  "subscription.updated",
  "subscription.past_due",
  "subscription.paused",
  "subscription.resumed",
  "subscription.canceled",
  "transaction.completed",
  "transaction.payment_failed",
  "price.created",
  "price.updated",
] as const;
/** A subscription that is being billed, or will be by itself. */
const RUNNING = new Set(["active", "trialing", "past_due"]);

type Json = Record<string, unknown>;
type Say = (line: string) => void;

export type PaddleAccount = "sandbox" | "real";

const BASE: Record<PaddleAccount, string> = {
  sandbox: "https://sandbox-api.paddle.com",
  real: "https://api.paddle.com",
};

/** A reason to stop that is written for the person who runs the script. */
export class CatalogStop extends Error {}

/**
 * Which account the settings mean, or a stop. The server reads every PADDLE_ENV
 * but "sandbox" as the real account; a mistyped "Sandbox" must not create
 * prices there, so anything unknown is refused here. Keys made since May 2025
 * name their own account (pdl_live_…, pdl_sdbx_…) and must agree.
 */
export function paddleAccount(env: NodeJS.ProcessEnv): { account: PaddleAccount; key: string } {
  const name = (env.PADDLE_ENV ?? "").trim();
  const key = (env.PADDLE_API_KEY ?? "").trim();
  if (!["", "sandbox", "live", "production"].includes(name)) {
    throw new CatalogStop(
      'PADDLE_ENV is neither "sandbox" nor "production" (or unset, the real account). Nothing was read or made.',
    );
  }
  const account: PaddleAccount = name === "sandbox" ? "sandbox" : "real";
  if (!key) throw new CatalogStop("PADDLE_API_KEY is not set. Nothing was read or made.");
  const keyAccount = key.startsWith("pdl_sdbx_")
    ? "sandbox"
    : key.startsWith("pdl_live_")
      ? "real"
      : null;
  if (keyAccount && keyAccount !== account) {
    throw new CatalogStop(
      `PADDLE_ENV means the ${account} account, but PADDLE_API_KEY belongs to the ${keyAccount} one. ` +
        "Nothing was read or made.",
    );
  }
  return { account, key };
}

export function accountLine(account: PaddleAccount): string {
  return account === "sandbox"
    ? "SANDBOX: this speaks to Paddle's test account. No real money, no real customers."
    : "REAL ACCOUNT: this speaks to the Paddle account that charges real customers.";
}

class PaddleRefusal extends CatalogStop {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The answer never came, so a POST may have worked all the same. */
class PaddleNoAnswer extends CatalogStop {}

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Paddle's own words about a refusal. Its request ids help support; nothing of ours is in it. */
async function refusalText(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  return [text(error.code), text(error.detail)].filter(Boolean).join(": ") || "no reason given";
}

export class PaddleCatalog {
  private readonly base: string;

  constructor(
    account: PaddleAccount,
    private readonly key: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.base = BASE[account];
  }

  private async call(method: "GET" | "POST", url: string, body?: Json): Promise<Json> {
    const what = `${method} ${new URL(url).pathname}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.key}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      // Never the error's own message: for a malformed key it quotes the header.
      const name = err instanceof Error ? err.name : "error";
      throw new PaddleNoAnswer(`${what}: no answer from Paddle (${name}).`);
    }
    if (res.status >= 500) throw new PaddleNoAnswer(`${what}: Paddle answered ${res.status}.`);
    if (!res.ok) {
      throw new PaddleRefusal(
        res.status,
        `${what}: Paddle refused with ${res.status}, ${await refusalText(res)}.` +
          (res.status === 401 || res.status === 403
            ? " The key is wrong, belongs to the other account, or lacks this permission."
            : ""),
      );
    }
    const answer: unknown = await res.json().catch(() => null);
    if (!isObject(answer)) throw new PaddleNoAnswer(`${what}: Paddle's answer was unreadable.`);
    return answer;
  }

  async list(path: string): Promise<Json[]> {
    const items: Json[] = [];
    let url: string | null =
      `${this.base}${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE_SIZE}`;
    for (let page = 0; url; page++) {
      // The next address comes from the answer: the key goes to Paddle and nowhere else.
      if (new URL(url).origin !== this.base || page >= MAX_PAGES) {
        throw new CatalogStop(`GET ${path}: the list did not end as expected.`);
      }
      const answer: Json = await this.call("GET", url);
      if (!Array.isArray(answer.data)) {
        throw new CatalogStop(`GET ${path}: Paddle's answer holds no list.`);
      }
      items.push(...answer.data.filter(isObject));
      const paging: unknown = isObject(answer.meta) ? answer.meta.pagination : null;
      url = isObject(paging) && paging.has_more === true ? text(paging.next) || null : null;
    }
    return items;
  }

  async create(path: "/products" | "/prices", body: Json): Promise<Json> {
    const { data } = await this.call("POST", `${this.base}${path}`, body);
    if (!isObject(data) || !text(data.id)) {
      throw new PaddleNoAnswer(`POST ${path}: Paddle's answer names no id.`);
    }
    return data;
  }
}

export interface CatalogState {
  products: Json[];
  prices: Json[];
  /** null: this key may not read them. */
  webhooks: Json[] | null;
  /** Running subscriptions by price id; null: this key may not read them. */
  running: Map<string, number> | null;
}

/** A list this key may lack the permission for. The prices can be judged without it. */
async function optionalList(paddle: PaddleCatalog, path: string): Promise<Json[] | null> {
  try {
    return await paddle.list(path);
  } catch (err) {
    if (err instanceof PaddleRefusal && err.status === 403) return null;
    throw err;
  }
}

export async function readCatalog(paddle: PaddleCatalog): Promise<CatalogState> {
  const products = await paddle.list("/products?status=active,archived");
  const prices = await paddle.list("/prices?status=active,archived");
  const webhooks = await optionalList(paddle, "/notification-settings");
  const subscriptions = await optionalList(paddle, "/subscriptions");
  return {
    products,
    prices,
    webhooks,
    running: subscriptions && countRunning(subscriptions),
  };
}

function countRunning(subscriptions: Json[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const subscription of subscriptions) {
    if (!RUNNING.has(text(subscription.status))) continue;
    const items = Array.isArray(subscription.items) ? subscription.items : [];
    const ids = new Set(
      items.map((item) => (isObject(item) && isObject(item.price) ? text(item.price.id) : "")),
    );
    for (const id of ids) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function markOf(entity: Json): string {
  return isObject(entity.custom_data) ? text(entity.custom_data[MARK]) : "";
}

export type Finding =
  | { kind: "missing" }
  | { kind: "found"; id: string; byHand: boolean; problems: string[]; others: string[] };

/**
 * The price that already serves a plan. One that carries our mark is it, whatever
 * became of it: when somebody archived or changed it, that is reported and no
 * second one is made. Else a price made by hand that fits in every point.
 */
export function findPlanPrice(kind: PlanPriceKind, prices: Json[]): Finding {
  const problemsOf = (price: Json) =>
    comparePriceObject(price, { ...expectationForPlanPrice(kind), quiet: true }).problems;
  const marked = prices.filter((price) => markOf(price) === PLAN_PRICES[kind].key);
  const fitting = prices.filter((price) => problemsOf(price).length === 0);
  const candidates = marked.length > 0 ? marked : fitting;
  if (candidates.length === 0) return { kind: "missing" };
  const best =
    candidates.find((price) => price.id === planPriceId(kind) && fitting.includes(price)) ??
    candidates.find((price) => fitting.includes(price)) ??
    candidates[0];
  return {
    kind: "found",
    id: text(best.id),
    byHand: marked.length === 0,
    problems: problemsOf(best),
    others: candidates.filter((price) => price !== best).map((price) => text(price.id)),
  };
}

export interface Template {
  price: Json;
  product: Json;
}

/** The Pro price in use, which every new price copies, or why it cannot be copied. */
export function findTemplate(state: CatalogState): Template | { reason: string } {
  const env = PLAN_PRICES.pro.envName;
  const id = planPriceId("pro");
  if (!id) return { reason: `${env} is not set, so there is no present Pro price to copy from.` };
  const price = state.prices.find((candidate) => candidate.id === id);
  if (!price) {
    return { reason: `this account has no price ${id} (${env}): is it the other account's?` };
  }
  const product = state.products.find((candidate) => candidate.id === price.product_id);
  const cycle = isObject(price.billing_cycle) ? price.billing_cycle : null;
  const unit = isObject(price.unit_price) ? price.unit_price : null;
  if (price.status !== "active" || cycle?.interval !== "month" || unit?.currency_code !== "USD") {
    return { reason: `${id} (${env}) is not an active monthly price in USD.` };
  }
  if (!product || product.status !== "active" || !text(product.tax_category)) {
    return { reason: `the product of ${id} is archived or cannot be read.` };
  }
  if (!text(price.tax_mode) || price.tax_mode === "external") {
    return { reason: `${id} adds tax on top of the price, and the pages quote one number.` };
  }
  return { price, product };
}

/**
 * Whether a plan can be sold under the present product. The buyer reads the
 * product's name at the checkout, so nothing but Pro goes under "Klorn Pro":
 * the others then get a product of their own, in the same tax category.
 */
function needsOwnProduct(kind: PlanPriceKind, product: Json): boolean {
  return kind !== "pro" && /\bpro\b/i.test(text(product.name));
}

function findOwnProduct(kind: PlanPriceKind, products: Json[]): Json | undefined {
  return products.find(
    (product) => markOf(product) === PLAN_PRICES[kind].key && product.status === "active",
  );
}

function priceBody(kind: PlanPriceKind, productId: string, template: Json): Json {
  const plan = PLAN_PRICES[kind];
  return {
    product_id: productId,
    name: plan.name,
    description: plan.description,
    unit_price: { amount: String(plan.cents), currency_code: "USD" },
    billing_cycle: plan.interval === "once" ? null : { interval: plan.interval, frequency: 1 },
    trial_period: null,
    tax_mode: template.tax_mode,
    ...(isObject(template.quantity)
      ? {
          quantity: {
            minimum: template.quantity.minimum,
            maximum: template.quantity.maximum,
          },
        }
      : {}),
    custom_data: { [MARK]: plan.key },
  };
}

/** Make one missing price, and its product when it needs one. What was made is put into `state`. */
async function createPlanPrice(
  paddle: PaddleCatalog,
  kind: PlanPriceKind,
  state: CatalogState,
  template: Template,
  say: Say,
): Promise<void> {
  const plan = PLAN_PRICES[kind];
  let product = template.product;
  if (needsOwnProduct(kind, product)) {
    const own = findOwnProduct(kind, state.products);
    product =
      own ??
      (await paddle.create("/products", {
        name: plan.name,
        tax_category: template.product.tax_category,
        custom_data: { [MARK]: plan.key },
      }));
    if (!own) {
      state.products.push(product);
      say(`  made product ${text(product.id)} "${plan.name}"`);
    }
  }
  const price = await paddle.create("/prices", priceBody(kind, text(product.id), template.price));
  state.prices.push(price);
  say(`  made price ${text(price.id)} "${plan.name}", ${describeAmount(price)}`);
  const finding = findPlanPrice(kind, state.prices);
  if (finding.kind === "missing" || finding.problems.length > 0) {
    throw new CatalogStop(`${text(price.id)} did not come out as asked. Look at it in Paddle.`);
  }
}

function describeAmount(price: Json): string {
  const unit = isObject(price.unit_price) ? price.unit_price : {};
  const cents = Number(unit.amount);
  const currency = text(unit.currency_code);
  const amount = Number.isInteger(cents)
    ? currency === "USD"
      ? `${formatCents(cents)} USD`
      : `${cents} minor units of ${currency || "an unknown currency"}`
    : "an unreadable amount";
  return `${amount} ${describePeriod(price.billing_cycle, "once", "every ")}`;
}

function describePeriod(period: unknown, none: string, prefix = ""): string {
  if (!isObject(period)) return none;
  return `${prefix}${String(period.frequency)} ${String(period.interval)}(s)`;
}

function describePrice(price: Json, running: CatalogState["running"]): string {
  const quantity = isObject(price.quantity)
    ? `${String(price.quantity.minimum)}-${String(price.quantity.maximum)}`
    : "unknown";
  const overrides = Array.isArray(price.unit_price_overrides)
    ? price.unit_price_overrides.length
    : 0;
  return [
    `${text(price.id)} "${text(price.name) || text(price.description)}"`,
    describeAmount(price),
    `tax: ${text(price.tax_mode) || "unknown"}`,
    `trial: ${describePeriod(price.trial_period, "none")}`,
    `quantity: ${quantity}`,
    ...(overrides ? [`own prices for countries: ${overrides}`] : []),
    text(price.status) || "status unknown",
    `running subscriptions: ${running ? (running.get(text(price.id)) ?? 0) : "not readable"}`,
  ].join(", ");
}

/** An address without anything a secret could hide in. */
function plainAddress(destination: string): string {
  try {
    const url = new URL(destination);
    return `${url.origin}${url.pathname}`;
  } catch {
    return destination.includes("@") ? "an email address" : "unreadable";
  }
}

function eventNames(webhook: Json): string[] {
  const events = Array.isArray(webhook.subscribed_events) ? webhook.subscribed_events : [];
  return events.map((event) => (isObject(event) ? text(event.name) : text(event))).filter(Boolean);
}

/** What is wrong with the webhook destinations. */
export function webhookProblems(webhooks: Json[] | null): string[] {
  if (!webhooks) return ["The webhook destinations cannot be read with this key: look in Paddle."];
  const ours = webhooks.filter(
    (webhook) =>
      webhook.active === true && plainAddress(text(webhook.destination)).endsWith(WEBHOOK_PATH),
  );
  if (ours.length === 0) return [`No active webhook destination ends in ${WEBHOOK_PATH}.`];
  const seen = new Set(ours.flatMap(eventNames));
  const missing = NEEDED_WEBHOOK_EVENTS.filter((name) => !seen.has(name));
  return missing.length > 0
    ? [
        `The webhook destination does not get these events: ${missing.join(", ")}. Tick them in Paddle.`,
      ]
    : [];
}

function sayCatalog(state: CatalogState, say: Say): void {
  say("");
  say(`Products (${state.products.length}) and prices (${state.prices.length}):`);
  const known = new Set(state.products.map((product) => product.id));
  for (const product of state.products) {
    say(
      `  ${text(product.id)} "${text(product.name)}", tax category: ` +
        `${text(product.tax_category) || "unknown"}, ${text(product.status) || "status unknown"}`,
    );
    for (const price of state.prices.filter((candidate) => candidate.product_id === product.id)) {
      say(`    ${describePrice(price, state.running)}`);
    }
  }
  for (const price of state.prices.filter((candidate) => !known.has(candidate.product_id))) {
    say(`  without a product in the list: ${describePrice(price, state.running)}`);
  }
  say("");
  say(`Webhook destinations (${state.webhooks?.length ?? "not readable"}):`);
  for (const webhook of state.webhooks ?? []) {
    say(
      `  ${plainAddress(text(webhook.destination))}, ${webhook.active === true ? "active" : "off"}, ` +
        `events: ${eventNames(webhook).sort().join(", ") || "none"}`,
    );
  }
}

/** Says what is missing or wrong. Returns the kinds that are missing. */
function sayFindings(state: CatalogState, template: Template | { reason: string }, say: Say) {
  const missing: PlanPriceKind[] = [];
  say("");
  say("What the plans need:");
  for (const kind of PLAN_PRICE_KINDS) {
    const { name, envName } = PLAN_PRICES[kind];
    const label = `${name}, ${expectationForPlanPrice(kind).label}`;
    const finding = findPlanPrice(kind, state.prices);
    if (finding.kind === "missing") {
      missing.push(kind);
      say(`  MISSING  ${label}`);
      continue;
    }
    const byHand = finding.byHand ? " (made by hand)" : "";
    say(
      `  ${finding.problems.length > 0 ? "WRONG   " : "there   "} ${label}: ${finding.id}${byHand}`,
    );
    for (const problem of finding.problems) say(`           ${problem}`);
    if (finding.others.length > 0) {
      say(`           there is more than one: also ${finding.others.join(", ")}`);
    }
    const configured = planPriceId(kind);
    if (configured !== finding.id) {
      say(`           this server has ${envName}=${configured ?? "(not set)"}`);
    }
  }
  for (const problem of webhookProblems(state.webhooks)) say(`  WEBHOOK  ${problem}`);
  if ("reason" in template) say(`  Nothing can be made: ${template.reason}`);
  return missing;
}

function sayPlan(missing: PlanPriceKind[], state: CatalogState, template: Template, say: Say) {
  const { price, product } = template;
  say("");
  say(
    `With --create this makes ${missing.length} price(s), copying tax (${text(price.tax_mode)}) ` +
      `and quantity from ${text(price.id)}, and changes nothing that exists:`,
  );
  for (const kind of missing) {
    const { name } = PLAN_PRICES[kind];
    const own = needsOwnProduct(kind, product);
    const place = !own
      ? `under the product "${text(product.name)}"`
      : findOwnProduct(kind, state.products)
        ? `under its product "${name}"`
        : `under a new product "${name}", because buyers read the product's name and the present one is "${text(product.name)}"`;
    say(`  ${name}, ${expectationForPlanPrice(kind).label}, ${place}`);
  }
}

/** The lines for the server's settings, only for prices that exist and are right. */
function saySettings(state: CatalogState, say: Say): void {
  const present = planPriceId("pro");
  const lines: string[] = [];
  const old = new Set(oldProPriceIds());
  for (const kind of PLAN_PRICE_KINDS) {
    const finding = findPlanPrice(kind, state.prices);
    if (finding.kind === "missing" || finding.problems.length > 0) continue;
    lines.push(`  ${PLAN_PRICES[kind].envName}=${finding.id}`);
    if (kind !== "pro") continue;
    if (present && present !== finding.id) old.add(present);
    old.delete(finding.id);
    if (old.size > 0) lines.push(`  ${OLD_PRO_PRICES_ENV}=${[...old].join(",")}`);
  }
  say("");
  if (lines.length === 0) {
    say("Settings for the server: none yet, no price is there.");
    return;
  }
  say("Settings for the server:");
  for (const line of lines) say(line);
  say(
    `Change ${PLAN_PRICES.pro.envName} only together with the new pages: from that moment every new buyer pays that price, at once and without a trial.`,
  );
}

/**
 * The whole command. Returns the exit code: 0 when it did what was asked, 1 when
 * it stopped. `say` never gets the key, not even inside somebody else's text.
 */
export async function runPaddlePrices(opts: {
  args: string[];
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  say?: Say;
}): Promise<number> {
  const env = opts.env ?? process.env;
  const out = opts.say ?? ((line: string) => console.log(line));
  const secret = (env.PADDLE_API_KEY ?? "").trim();
  const say: Say = (line) => out(secret ? line.replaceAll(secret, "[key]") : line);
  let making: CatalogState | null = null;
  try {
    const { account, key } = paddleAccount(env);
    say(accountLine(account));
    const unknown = opts.args.filter((arg) => arg !== "--create");
    if (unknown.length > 0) {
      throw new CatalogStop("Only --create is understood. Without it this only looks.");
    }
    const create = opts.args.includes("--create");
    say(create ? "It makes what is missing." : "It only looks, and changes nothing.");

    const paddle = new PaddleCatalog(account, key, opts.fetchImpl);
    const state = await readCatalog(paddle);
    sayCatalog(state, say);
    const template = findTemplate(state);
    const missing = sayFindings(state, template, say);
    if (missing.length > 0 && "price" in template) {
      sayPlan(missing, state, template, say);
      if (create) {
        say("");
        say("Making them:");
        making = state;
        for (const kind of missing) await createPlanPrice(paddle, kind, state, template, say);
      }
    } else if (create && missing.length === 0) {
      say("");
      say("Nothing is missing, so nothing was made.");
    }
    saySettings(state, say);
    return create && missing.length > 0 && "reason" in template ? 1 : 0;
  } catch (err) {
    if (!(err instanceof CatalogStop)) throw err;
    say(`STOPPED: ${err.message}`);
    if (making) {
      say(
        (err instanceof PaddleNoAnswer
          ? "The last one may or may not have been made. Wait a minute, then run this again: "
          : "Run this again when that is mended: ") +
          "it looks first and makes only what is still missing.",
      );
      saySettings(making, say);
    }
    return 1;
  }
}
