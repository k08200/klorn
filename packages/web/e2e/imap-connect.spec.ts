import { expect, type Page, test } from "@playwright/test";
import en from "../src/lib/locales/en";
import ko from "../src/lib/locales/ko";
import zh from "../src/lib/locales/zh";

/** Settings › Accounts: connecting Naver and iCloud with an app password (API mocked). */

const LOCALES = { en, ko, zh } as const;
const REFUSED = { ok: false, message: "login failed.", code: "IMAP_AUTH_FAILED" };

async function open(page: Page, language: keyof typeof LOCALES) {
  await page.addInitScript((lang) => {
    localStorage.setItem("klorn-token", "e2e-test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language: lang }));
  }, language);
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "u1",
          email: "operator@example.com",
          name: "Operator",
          plan: "PRO",
          role: "USER",
          entitled: true,
          googleConnected: true,
          hasAnyMailSource: true,
        },
      },
    }),
  );
  await page.route("**/api/notifications**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route(/\/api\/(naver|icloud)-imap\/status/, (route) =>
    route.fulfill({
      json: {
        connected: false,
        canConnect: true,
        connectOpen: true,
        email: null,
        host: null,
        connectedAt: null,
        accounts: [],
      },
    }),
  );
  await page.route(/\/api\/(naver|icloud)-imap\/connect/, (route) =>
    route.fulfill({ status: 400, json: REFUSED }),
  );
  await page.goto("/settings/accounts");
}

for (const language of ["en", "ko", "zh"] as const) {
  test(`${language}: a wrong app password is explained in plain words`, async ({ page }) => {
    const words = LOCALES[language] as Record<string, string>;
    await open(page, language);
    for (const step of [1, 2, 3]) {
      await expect(
        page.getByRole("listitem").filter({ hasText: words[`imap.naver.help.step${step}`] }),
      ).toBeVisible();
    }
    for (const provider of ["naver", "icloud"]) {
      await page.locator(`#${provider}-email`).fill(`me@example.com`);
      await page.locator(`#${provider}-password`).fill("not-an-app-password");
      await page.getByRole("button", { name: words[`imap.${provider}.connect`] }).click();
      const sentence = words["imapPreset.error.auth"].replace(
        "{provider}",
        words[`imap.${provider}.title`],
      );
      await expect(page.getByText(sentence)).toBeVisible();
    }
    await expect(page.getByText(/API 400|IMAP_AUTH_FAILED/)).toHaveCount(0);
    const dir = process.env.FOUNDER_UX_SHOTS_DIR;
    if (dir) {
      await page
        .locator("#account-naver")
        .screenshot({ path: `${dir}/naver-connect-${language}.png` });
    }
  });
}
