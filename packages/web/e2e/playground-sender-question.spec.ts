import { expect, type Page, test } from "@playwright/test";
import en from "../src/lib/locales/en";
import { openPlayground } from "./support/playground";

/**
 * The playground's question about the sender: shown only when the server says
 * the lane depends on it, answered without another request. The API is mocked;
 * run it like e2e/playground-key-free.spec.ts.
 */

const ADDRESS = "alerts@harborbank.example";
const risk = (value: string) => ({
  code: "risk",
  evidence: null,
  evidenceIn: null,
  params: { risk: value },
});

async function sortWith(page: Page, over: Record<string, unknown> = {}) {
  let calls = 0;
  await page.route("**/api/playground/classify", async (route) => {
    calls++;
    await route.fulfill({
      status: 200,
      json: {
        engine: "facts",
        tier: "QUEUE",
        reasons: [risk("security_alert")],
        source: "facts",
        model: "claude-haiku-5-5",
        timeZone: "UTC",
        timeZoneFallback: false,
        ifSenderKnown: { address: ADDRESS, tier: "PUSH", reasons: [risk("security_alert")] },
        ...over,
      },
    });
  });
  await openPlayground(page);
  await page.getByRole("button", { name: en["playground.submit"] }).click();
  await expect(page.getByText(en["playground.headline.QUEUE"])).toBeVisible();
  return () => calls;
}

const question = (page: Page) =>
  page.getByRole("group", { name: en["playground.sender.question"].replace("{address}", ADDRESS) });
const button = (page: Page, key: "yes" | "unsure" | "change") =>
  page.getByRole("button", { name: en[`playground.sender.${key}`], exact: true });
const headline = (page: Page, lane: "PUSH" | "QUEUE") =>
  page.getByRole("heading", { name: en[`playground.headline.${lane}`] });

test.describe("playground: the question about the sender", () => {
  test("yes shows the other result, says why, and can be taken back", async ({ page }) => {
    const calls = await sortWith(page);
    await expect(question(page)).toBeVisible();

    await button(page, "yes").focus();
    await page.keyboard.press("Enter");
    await expect(headline(page, "PUSH")).toBeFocused();
    await expect(
      page.getByText(en["playground.sender.after.yes"].replace("{address}", ADDRESS)),
    ).toBeVisible();

    await button(page, "change").click();
    await expect(headline(page, "QUEUE")).toBeFocused();
    await expect(question(page)).toBeVisible();
    expect(calls()).toBe(1);
  });

  test("the note's live region is there, empty, before the answer fills it", async ({ page }) => {
    await sortWith(page);
    const note = page
      .getByRole("region", { name: en["playground.result.label"] })
      .getByRole("status");
    await expect(note).toHaveCount(1);
    await expect(note).toHaveText("");
    await button(page, "yes").click();
    await expect(note).toHaveText(en["playground.sender.after.yes"].replace("{address}", ADDRESS));
  });

  test("a report about a result that rests on the answer says so", async ({ page }) => {
    const reports: Array<Record<string, unknown>> = [];
    await page.route("**/api/playground/feedback", async (route) => {
      reports.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ status: 200, json: { ok: true } });
    });
    await sortWith(page);
    await button(page, "yes").click();
    await page.getByRole("button", { name: "Info", exact: true }).click();
    await expect.poll(() => reports.length).toBe(1);
    expect(reports[0]).toMatchObject({ predictedTier: "PUSH", source: "facts:sender-yes" });
    expect(JSON.stringify(reports[0])).not.toContain(ADDRESS);
  });

  test("not sure keeps the result", async ({ page }) => {
    await sortWith(page);
    await button(page, "unsure").click();
    await expect(headline(page, "QUEUE")).toBeFocused();
    await expect(page.getByText(en["playground.sender.after.unsure"])).toBeVisible();
  });

  test("a new sort asks again", async ({ page }) => {
    await sortWith(page);
    await button(page, "yes").click();
    await expect(headline(page, "PUSH")).toBeVisible();
    await page.getByRole("button", { name: en["playground.submit"] }).click();
    await expect(headline(page, "QUEUE")).toBeVisible();
    await expect(question(page)).toBeVisible();
  });

  test("no question without the server's offer", async ({ page }) => {
    await sortWith(page, { ifSenderKnown: undefined });
    await expect(button(page, "yes")).toHaveCount(0);
  });

  test("a scam is never asked about, even if the server offers it", async ({ page }) => {
    await page.route("**/api/playground/classify", (route) =>
      route.fulfill({
        status: 200,
        json: {
          engine: "facts",
          tier: "QUEUE",
          reasons: [risk("phishing_suspect")],
          ifSenderKnown: { address: ADDRESS, tier: "PUSH", reasons: [] },
        },
      }),
    );
    await openPlayground(page);
    await page.getByRole("button", { name: en["playground.submit"] }).click();
    await expect(page.getByText(en["playground.headline.scam"])).toBeVisible();
    await expect(button(page, "yes")).toHaveCount(0);
  });
});
