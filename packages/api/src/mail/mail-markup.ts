/**
 * What a shop wrote into its mail for machines: schema.org markup, as JSON-LD or
 * microdata. Two types are read: DiscountOffer (discountCode, availabilityEnds) and
 * Invoice (totalPaymentDue).
 *
 * It names a code, a last day or a total exactly. It does not say whose the offer is:
 * most DiscountOffers go to everybody, so a mail is never a coupon because of its
 * markup (coupon-facts.ts decides that from the words). And a total is only used when
 * it also stands in the text the reader sees (confirmedTotal).
 *
 * The HTML is untrusted and only here when the mail arrives: it is cleared after
 * HTML_BODY_RETENTION_DAYS. Every step is bounded.
 */

import { addDaysToDateKey } from "../time-zone.js";
import { type Money, readMoney } from "./money-text.js";

export interface MailMarkup {
  /** Of its one offer; null with none, or with several that differ. */
  offer: { code: string | null; lastDay: string | null } | null;
  /** What its one invoice asks for. */
  total: Money | null;
}
const NOTHING: MailMarkup = { offer: null, total: null };

const HTML_CHARS = 500_000;
const MAX_BLOCKS = 10;
const BLOCK_CHARS = 50_000;
const MAX_NODES = 300;
const MAX_DEPTH = 6;

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every object of a JSON-LD block, breadth first, up to MAX_NODES. */
function nodesOf(root: unknown): Node[] {
  const nodes: Node[] = [];
  let level: unknown[] = [root];
  for (let depth = 0; depth < MAX_DEPTH && level.length > 0; depth++) {
    const next: unknown[] = [];
    for (const value of level) {
      if (nodes.length >= MAX_NODES || next.length >= MAX_NODES) return nodes;
      if (Array.isArray(value)) next.push(...value.slice(0, MAX_NODES));
      else if (isNode(value)) {
        nodes.push(value);
        next.push(...Object.values(value).slice(0, MAX_NODES));
      }
    }
    level = next;
  }
  return nodes;
}

function jsonLdNodes(html: string): Node[] {
  const nodes: Node[] = [];
  const open = /<script\b[^<>]{0,300}>/giu;
  for (let blocks = 0; blocks < MAX_BLOCKS; ) {
    const tag = open.exec(html);
    if (!tag) break;
    if (!/ld\+json/iu.test(tag[0])) continue;
    blocks += 1;
    const block = html.slice(open.lastIndex, open.lastIndex + BLOCK_CHARS);
    const end = block.search(/<\/script/iu);
    if (end < 0) continue;
    try {
      nodes.push(...nodesOf(JSON.parse(block.slice(0, end))));
    } catch {
      // Broken markup says nothing.
    }
  }
  return nodes;
}

const TYPE = /^(?:https?:\/\/schema\.org\/)?(DiscountOffer|Invoice)$/iu;
const typeOf = (value: unknown): string | null => {
  const types = Array.isArray(value) ? value : [value];
  const found = types.flatMap((type) =>
    typeof type === "string" ? (TYPE.exec(type)?.[1] ?? []) : [],
  );
  return found[0]?.toLowerCase() ?? null;
};

const attribute = (tag: string, name: string): string | null => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "iu").exec(tag);
  return match ? (match[1] ?? match[2] ?? "") : null;
};

/** Microdata as the same nodes: one per DiscountOffer or Invoice, its amount one level down. */
function microdataNodes(html: string): Node[] {
  const nodes: Node[] = [];
  let node: Node | null = null;
  let part: Node | null = null;
  const tags = /<[a-z][a-z0-9]{0,10}\s[^<>]{0,1000}>/giu;
  let marked = 0;
  for (const match of html.matchAll(tags)) {
    const [tag] = match;
    if (!/\sitem(?:type|prop)\s*=/iu.test(tag)) continue;
    if (++marked > MAX_NODES) break;
    const type = attribute(tag, "itemtype");
    const prop = attribute(tag, "itemprop");
    if (type !== null && prop === null) {
      node = typeOf(type) ? { "@type": type } : null;
      part = null;
      if (node) nodes.push(node);
      continue;
    }
    if (!node || prop === null) continue;
    if (type !== null || /\sitemscope\b/iu.test(tag)) {
      part = {};
      node[prop] ??= part;
      continue;
    }
    const after = match.index + tag.length;
    const value =
      attribute(tag, "content") ??
      attribute(tag, "datetime") ??
      html.slice(after, after + 200).split("<", 1)[0];
    const into = part && /^(?:price|value|priceCurrency|currency)$/iu.test(prop) ? part : node;
    into[prop] ??= value.trim();
  }
  return nodes;
}

/** Digits and capitals, as a code is written; anything else would not be shown. */
const CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,39}$/u;

const ISO_DATE =
  /^(20\d{2}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/u;

/** The last day the offer holds, from a full ISO date only. One that ends at midnight ends with the day before. */
function lastDayFrom(value: unknown): string | null {
  const [, day, time] = (typeof value === "string" && ISO_DATE.exec(value.trim())) || [];
  // "2027-02-31" is no day.
  const at = new Date(`${day}T00:00:00Z`);
  if (!day || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) return null;
  return time === "00:00" ? addDaysToDateKey(day, -1) : day;
}

function moneyFrom(value: unknown): Money | null {
  if (typeof value === "string") return readMoney(value.trim());
  if (!isNode(value)) return null;
  const price = value.price ?? value.value;
  const currency = value.priceCurrency ?? value.currency;
  if (typeof price === "string" && /[^\d.,\s]/u.test(price)) return readMoney(price.trim());
  const amount =
    typeof price === "number"
      ? price
      : typeof price === "string" && /^\d{1,3}(?:,?\d{3})*(?:\.\d{1,2})?$/u.test(price.trim())
        ? Number(price.replaceAll(",", ""))
        : Number.NaN;
  if (!Number.isFinite(amount) || typeof currency !== "string") return null;
  return /^[A-Z]{3}$/u.test(currency) ? { amount, currency } : null;
}

/** The one value they all name; null when they differ. */
const agreed = <T>(values: readonly T[]): T | null => {
  const different = new Set(values.map((value) => JSON.stringify(value)));
  return different.size === 1 ? values[0] : null;
};

export function readMarkup(html: string | null | undefined): MailMarkup {
  if (!html) return NOTHING;
  const text = html.slice(0, HTML_CHARS);
  if (!/schema\.org/iu.test(text) || !/DiscountOffer|Invoice/u.test(text)) return NOTHING;
  const nodes = [...jsonLdNodes(text), ...microdataNodes(text)];
  const offers = nodes
    .filter((node) => typeOf(node["@type"]) === "discountoffer")
    .map((node) => ({
      code:
        typeof node.discountCode === "string" && CODE.test(node.discountCode.trim())
          ? node.discountCode.trim()
          : null,
      lastDay: lastDayFrom(node.availabilityEnds),
    }));
  const totals = nodes
    .filter((node) => typeOf(node["@type"]) === "invoice")
    .flatMap((node) => moneyFrom(node.totalPaymentDue) ?? [])
    .filter((total) => total.amount > 0);
  return { offer: agreed(offers), total: agreed(totals) };
}
