/** website/pro-price.js: what stands beside the Pro price, for eyes and for ears, and until when. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { FORMER_PRO_PRICE, formerProPrice } from "../../../web/src/lib/pricing.js";

const SCRIPT = readFileSync(resolve(__dirname, "../../../../website/pro-price.js"), "utf8");

/** What the script puts before one marked price. */
function run(lang: string, now: string) {
  const before: unknown[] = [];
  const price = { style: {}, prepend: (...nodes: unknown[]) => before.push(...nodes) };
  const document = {
    documentElement: { lang },
    querySelectorAll: () => [price],
    createElement: (tag: string) => {
      const attributes: Record<string, string> = {};
      return {
        tag,
        style: {},
        attributes,
        setAttribute: (name: string, value: string) => Object.assign(attributes, { [name]: value }),
      };
    },
  };
  runInNewContext(SCRIPT, {
    document,
    Date: { now: () => Date.parse(now), parse: Date.parse },
  });
  return before;
}

it.each([
  ["en", "Was $29.99, now "],
  ["ko", "이전 가격 $29.99, 지금 가격 "],
  ["zh-CN", "原价 $29.99，现价 "],
])("says both prices in %s, and strikes for the eye only", (lang, heard) => {
  const before = run(lang, "2027-03-31T23:59:59Z");
  expect(before[0]).toMatchObject({ tag: "span", textContent: heard });
  expect(before[1]).toMatchObject({
    tag: "s",
    textContent: FORMER_PRO_PRICE,
    attributes: { "aria-hidden": "true" },
  });
});

it("ends with the app, after 31 March 2027 UTC", () => {
  expect(formerProPrice(new Date("2027-03-31T23:59:59Z"))).toBe(FORMER_PRO_PRICE);
  for (const now of ["2027-04-01T00:00:00Z", "2028-01-01T00:00:00Z"]) {
    expect(run("en", now)).toEqual([]);
    expect(formerProPrice(new Date(now))).toBeNull();
  }
});
