/** What the web does with a used-up weekly taste (packages/web/src/lib/taste-notice.ts). */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { byokLocked, isEntitlementRefusal } from "../../../web/src/lib/entitlement.js";
import en from "../../../web/src/lib/locales/en.js";
import ko from "../../../web/src/lib/locales/ko.js";
import zh from "../../../web/src/lib/locales/zh.js";
import { modelNoticeKey, planOfModelKey } from "../../../web/src/lib/model-plan.js";
import { draftsNeedPro } from "../../../web/src/lib/pro-moments.js";
import {
  dismissTasteNotice,
  isTasteUsed,
  noteTasteRefusal,
  onTasteNotice,
  tasteDay,
  tasteNotice,
} from "../../../web/src/lib/taste-notice.js";
import { TASTE_KINDS } from "../billing/plan-policy.js";
import { tasteUsedBody } from "../billing/weekly-taste.js";

const refusal = (body: unknown, status = 403) =>
  new Error(`API ${status}: ${JSON.stringify(body)}`);
const NOW = new Date("2027-01-06T10:00:00Z");

describe("a used-up taste", () => {
  beforeEach(dismissTasteNotice);

  it("is read from what the API really sends, and tells the listeners once", () => {
    const heard = vi.fn();
    const stop = onTasteNotice(heard);
    noteTasteRefusal(refusal(tasteUsedBody("reply_draft", NOW)));
    expect(tasteNotice()).toEqual({
      kind: "reply_draft",
      limit: 10,
      resetsAt: "2027-01-11T00:00:00.000Z",
    });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });

  it("is nothing else: a Pro wall, another status, a broken body, a page of HTML", () => {
    const body = tasteUsedBody("bulk", NOW);
    for (const err of [
      refusal({ code: "ENTITLEMENT_REQUIRED" }),
      refusal(body, 429),
      refusal({ ...body, kind: "all" }),
      refusal({ ...body, resetsAt: "soon" }),
      new Error('API 403: <html>"WEEKLY_TASTE_USED"'),
      "API 403",
      null,
    ]) {
      expect(isTasteUsed(err)).toBe(false);
      noteTasteRefusal(err);
    }
    expect(tasteNotice()).toBeNull();
    expect(isEntitlementRefusal(refusal(body))).toBe(false);
  });

  it("has a sentence for every kind in every language, with the day and Pro in it", () => {
    for (const words of [en, ko, zh] as Record<string, string>[]) {
      for (const kind of TASTE_KINDS) {
        const said = words[`taste.used.${kind}`];
        expect(said).toContain("{day}");
        expect(said).toContain("Pro");
        if (kind !== "bulk") expect(said).toContain("{limit}");
      }
    }
  });

  it("names the day in the user's own zone", () => {
    expect(tasteDay("2027-01-11T00:00:00.000Z", "en", "Asia/Seoul")).toBe("Monday, January 11");
    expect(tasteDay("2027-01-11T00:00:00.000Z", "en", "America/New_York")).toBe(
      "Sunday, January 10",
    );
  });
});

describe("Free under the new plans", () => {
  const oldFree = { entitled: false };
  const newFree = { entitled: false, newFree: true };
  const paid = { entitled: true, newFree: false };

  it("may save an own key and draft; the old Free sees Pro there", () => {
    expect([oldFree, newFree, paid].map(byokLocked)).toEqual([true, false, false]);
    expect([oldFree, newFree, paid].map(draftsNeedPro)).toEqual([true, false, false]);
  });

  it("names Max for Opus only where Max exists", () => {
    expect(planOfModelKey("claude-opus-4-8", oldFree)).toBe("billing.plan.pro.name");
    expect(planOfModelKey("claude-opus-4-8", newFree)).toBe("billing.plan.max.name");
    expect(planOfModelKey("claude-sonnet-5", paid)).toBe("billing.plan.pro.name");
    expect(modelNoticeKey(oldFree)).toBe("proFeature.chatModel");
    expect(modelNoticeKey(paid)).toBe("taste.models");
  });
});
