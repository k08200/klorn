/**
 * Stage 3: the home screen widget's data. A browser has no widget; the app
 * keeps the snapshot it would hand the native widget on window.__klornWidget.
 * Numbers and times only — never a subject, sender or meeting title.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

interface Snapshot {
  signedIn: boolean;
  push: number;
  approvals: number;
  meetings: { start: string; end: string }[];
  updatedAt: string;
}

const widget = (page: Page) =>
  page.evaluate(() => (window as unknown as { __klornWidget?: Snapshot }).__klornWidget ?? null);

test("the widget gets the badge counts and today's meeting times, nothing else", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/today", { insets: "47,0,34,0" });
  await settle(page);
  await expect.poll(async () => (await widget(page))?.signedIn).toBe(true);
  const snap = (await widget(page)) as Snapshot;

  // The same counts Today shows: the PUSH cell of the lane strip and the approvals count.
  const push = await page.locator(".lanes__cell").first().locator(".lanes__count").innerText();
  const approvals = await page.locator(".approvals__count").innerText();
  expect(snap.push).toBe(Number.parseInt(push, 10));
  expect(snap.approvals).toBe(Number.parseInt(approvals, 10));
  expect(Object.keys(snap).sort()).toEqual(
    ["approvals", "meetings", "push", "signedIn", "updatedAt"].sort(),
  );
  expect(snap.meetings.length).toBeGreaterThan(0);
  for (const m of snap.meetings) expect(Object.keys(m).sort()).toEqual(["end", "start"]);

  // No mail or meeting text anywhere in what the widget receives.
  const titles = await page.locator(".next-event, .today-meetings").allInnerTexts();
  const json = JSON.stringify(snap);
  for (const line of titles.join("\n").split("\n")) {
    const text = line.trim();
    if (text.length > 3 && !/^\d/.test(text)) expect(json).not.toContain(text);
  }
});
