/** website/pro-price.js: what stands beside the Pro and Max prices, for eyes and for ears, and until when. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import {
  FORMER_PRO_PRICE,
  formerProPrice,
  MAX_REGULAR_PRICE,
} from "../../../web/src/lib/pricing.js";

const SCRIPT = readFileSync(resolve(__dirname, "../../../../website/pro-price.js"), "utf8");
const LAST_LAUNCH_SECOND = "2027-04-01T06:59:59Z";
const LAUNCH_OVER = "2027-04-01T07:00:00Z";

/** The page as the script leaves it: one Pro price, one Max price. */
async function run(lang: string, now: string, prices?: unknown) {
  const node = (amount: string) => {
    const added = { before: [] as unknown[], after: [] as unknown[] };
    return {
      added,
      style: {},
      tagName: "DIV",
      firstChild: { textContent: amount },
      prepend: (...nodes: unknown[]) => added.before.push(...nodes),
      append: (...nodes: unknown[]) => added.after.push(...nodes),
    };
  };
  const pro = node("$19.99");
  const max = node("$49.99");
  const document = {
    documentElement: { lang },
    querySelectorAll: (mark: string) => [mark === "[data-pro-price]" ? pro : max],
    createElement: (tag: string) => {
      const attributes: Record<string, string> = {};
      return {
        tag,
        style: {},
        attributes,
        setAttribute: (name: string, value: string) => {
          attributes[name] = value;
        },
      };
    },
  };
  const fetch = vi.fn(async () => {
    if (prices === undefined) throw new Error("no answer");
    return { json: async () => prices };
  });
  runInNewContext(SCRIPT, {
    document,
    fetch,
    Date: { now: () => Date.parse(now), parse: Date.parse },
  });
  await new Promise((done) => setTimeout(done, 0));
  return { pro, max, fetch };
}

it.each([
  ["en", "Was $29.99, now ", "Launch discount"],
  ["ko", "이전 가격 $29.99, 지금 가격 ", "출시 할인"],
  ["zh-CN", "原价 $29.99，现价 ", "上线优惠"],
])("says what each struck amount is in %s", async (lang, was, launch) => {
  const { pro, max, fetch } = await run(lang, "2027-03-31T23:59:59Z");
  expect(pro.added.before[0]).toMatchObject({ tag: "span", textContent: was });
  expect(pro.added.before[1]).toMatchObject({
    tag: "s",
    textContent: FORMER_PRO_PRICE,
    attributes: { "aria-hidden": "true" },
  });
  expect(pro.added.after).toEqual([]);
  // Max was never sold at it: no word calls the struck amount a former price.
  expect(max.added.before[0]).toMatchObject({ tag: "s", textContent: MAX_REGULAR_PRICE });
  expect(max.added.before[2]).toMatchObject({ tag: "span", textContent: `${launch}, ` });
  expect(max.added.after[1]).toMatchObject({
    textContent: launch,
    attributes: { "aria-hidden": "true" },
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("strikes nothing at Pro from 1 April 2027 on, and at Max from midnight US Pacific on", async () => {
  expect(formerProPrice(new Date("2027-03-31T23:59:59Z"))).toBe(FORMER_PRO_PRICE);
  expect(formerProPrice(new Date(LAST_LAUNCH_SECOND))).toBeNull();
  const before = await run("en", LAST_LAUNCH_SECOND);
  expect(before.pro.added.before).toEqual([]);
  expect(before.max.added.before).toHaveLength(3);
  const after = await run("en", LAUNCH_OVER, { maxMonthlyCents: 4999 });
  expect(after.max.added).toEqual({ before: [], after: [] });
});

it.each([
  ["the launch price while it is still charged", { maxMonthlyCents: 4999 }, "$49.99"],
  ["the regular price once it is charged", { maxMonthlyCents: 5999 }, "$59.99"],
  ["never less than may be charged, without an amount", { maxMonthlyCents: null }, "$59.99"],
  ["never less than may be charged, without an answer", undefined, "$59.99"],
])("then shows %s", async (_case, prices, shown) => {
  const { max } = await run("ko", LAUNCH_OVER, prices);
  expect(max.firstChild.textContent).toBe(shown);
});
