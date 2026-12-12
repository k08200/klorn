/**
 * Settings -> Data -> Delete account (web/src/lib/delete-account.ts): a refused
 * deletion because the subscription could not be cancelled reads in the user's
 * language, and the confirmation says the subscription is cancelled first.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  deleteAccountFailureMessage,
  SUBSCRIPTION_CANCEL_FAILED as WEB_CODE,
} from "../../../web/src/lib/delete-account";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { SUBSCRIPTION_CANCEL_FAILED as API_CODE } from "../billing/cancel-on-account-deletion.js";

const LOCALES = { en, ko, zh } as const;
const SUBSCRIPTION_WORD = { en: /subscription/i, ko: /구독/, zh: /订阅/ } as const;
const tIn = (dict: Record<string, string>) => (key: string) => dict[key] ?? key;

describe("deleteAccountFailureMessage", () => {
  it("uses the same code as the API", () => {
    expect(WEB_CODE).toBe(API_CODE);
  });

  it.each(
    Object.entries(LOCALES),
  )("shows the subscription failure in the user's language (%s)", (_code, dict) => {
    const message = deleteAccountFailureMessage(
      { error: "Your subscription could not be cancelled…", code: API_CODE },
      tIn(dict),
    );
    expect(message).toBe(dict["settings.toast.deleteAccountSubscriptionFailed"]);
  });

  it("keeps the server's text for any other refusal", () => {
    expect(deleteAccountFailureMessage({ error: "Not allowed" }, tIn(en))).toBe("Not allowed");
  });

  it("falls back to the generic failure when the body says nothing", () => {
    for (const body of [null, {}, { error: "" }, { error: 42 }, "oops"]) {
      expect(deleteAccountFailureMessage(body, tIn(en))).toBe(
        en["settings.toast.deleteAccountFailed"],
      );
    }
  });
});

describe("delete-account copy", () => {
  it.each(
    Object.entries(LOCALES),
  )("%s: says the subscription is cancelled first, and has the failure toast", (code, dict) => {
    const word = SUBSCRIPTION_WORD[code as keyof typeof SUBSCRIPTION_WORD];
    expect(dict["settings.confirm.deleteAccount.message"]).toMatch(word);
    expect(dict["settings.deleteAccount.desc"]).toMatch(word);
    expect(dict["settings.toast.deleteAccountSubscriptionFailed"]).toMatch(word);
  });

  it("the settings screen maps the refusal through the shared helper", () => {
    const source = readFileSync(
      new URL("../../../web/src/app/settings/_sections/data-section.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("deleteAccountFailureMessage(");
  });
});
