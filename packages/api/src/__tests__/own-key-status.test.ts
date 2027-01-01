/**
 * The user's own AI key stops working: the calls go on on Klorn's key, the user
 * is told once in the app, and Settings shows since when and why.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  id: string;
  anthropicApiKey: string | null;
  geminiApiKey: string | null;
  aiKeyFailingSince: Date | null;
  aiKeyFailure: string | null;
  aiKeyNoticeAt: Date | null;
}
const store = vi.hoisted(() => ({ row: null as unknown as Record<string, unknown> }));
const create = vi.hoisted(() => vi.fn());
const live = vi.hoisted(() => vi.fn());
const captured = vi.hoisted(() => vi.fn());
const cleared = vi.hoisted(() => vi.fn());

function matches(where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, wanted]) => {
    if (key === "OR") return (wanted as Record<string, unknown>[]).some(matches);
    const value = store.row[key];
    if (wanted && typeof wanted === "object" && !(wanted instanceof Date)) {
      return value !== (wanted as { not: unknown }).not;
    }
    return value === wanted;
  });
}

vi.mock("../db.js", () => ({
  prisma: {
    user: {
      updateMany: async (q: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!matches(q.where)) return { count: 0 };
        Object.assign(store.row, q.data);
        return { count: 1 };
      },
      findUnique: async () => ({ ...store.row }),
    },
    notification: { create },
  },
}));
vi.mock("../websocket.js", () => ({ pushNotification: live }));
vi.mock("../notify/notification-strings.js", () => ({
  getUserNotificationLanguage: async () => "en",
}));
vi.mock("../report-db-failure.js", () => ({ logDbFailure: vi.fn(), captureDbFailure: captured }));
vi.mock("../llm/model-fallback.js", async (original) => ({
  ...(await original<typeof import("../llm/model-fallback.js")>()),
  clearFallbackState: cleared,
}));

import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { ownKeyView } from "../../../web/src/lib/own-key-state";
import { OWN_KEY_FAILURES, ownKeyFailureOf } from "../llm/own-key-failure.js";
import {
  __resetOwnKeyStatusForTest,
  forgetOwnKeyTrouble,
  LIMIT_LASTS_MS,
  NOTICE_REST_MS,
  ownKeyStateOf,
  RECORD_EVERY_MS,
  recordOwnKeyFailure,
  recordOwnKeyServed,
} from "../llm/own-key-status.js";
import { OWN_KEY_COPY, ownKeyNoticeText } from "../notify/own-key-notice.js";

const T0 = new Date("2026-12-31T00:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const row = () => store.row as unknown as Row;

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("OWN_KEY_STATUS_ENABLED", "true");
  vi.clearAllMocks();
  create.mockResolvedValue({ id: "n1", createdAt: T0 });
  __resetOwnKeyStatusForTest();
  store.row = {
    id: "u1",
    anthropicApiKey: "cipher",
    geminiApiKey: null,
    aiKeyFailingSince: null,
    aiKeyFailure: null,
    aiKeyNoticeAt: null,
  };
});

describe("ownKeyFailureOf", () => {
  const failure = (status: number, message = "x") => Object.assign(new Error(message), { status });
  it.each([
    [failure(401), "rejected"],
    [failure(403), "rejected"],
    [failure(400, "API key not valid. Please pass a valid API key."), "rejected"],
    [failure(402), "no_credit"],
    [failure(429), "limit"],
  ])("reads %o as %s", (err, expected) => {
    expect(ownKeyFailureOf(err)).toBe(expected);
  });

  it.each([
    [failure(500)],
    [failure(529)],
    [failure(400, "messages: at least one message is required")],
    [failure(404, "model not found")],
    [new Error("fetch failed")],
    [null],
  ])("says nothing about the key for %o", (err) => {
    expect(ownKeyFailureOf(err)).toBeNull();
  });
});

describe("recordOwnKeyFailure", () => {
  it("keeps since when and why, and tells the user once however often it fails", async () => {
    for (let i = 0; i < 5; i++) {
      await recordOwnKeyFailure("u1", "rejected", later(i * RECORD_EVERY_MS));
    }
    expect(row()).toMatchObject({ aiKeyFailingSince: T0, aiKeyFailure: "rejected" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0].data).toMatchObject({
      userId: "u1",
      title: "Your own AI key has stopped working",
      link: "/settings/assistant",
    });
    expect(live).toHaveBeenCalledTimes(1);
  });

  it("does nothing while the flag is off", async () => {
    vi.stubEnv("OWN_KEY_STATUS_ENABLED", "");
    await recordOwnKeyFailure("u1", "rejected", T0);
    expect(row().aiKeyFailingSince).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("tells of a limit only once it has lasted", async () => {
    await recordOwnKeyFailure("u1", "limit", T0);
    expect(row().aiKeyFailure).toBe("limit");
    expect(create).not.toHaveBeenCalled();
    await recordOwnKeyFailure("u1", "limit", later(LIMIT_LASTS_MS));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("does not repeat itself for a key that comes and goes, but tells of later trouble", async () => {
    await recordOwnKeyFailure("u1", "no_credit", T0);
    await recordOwnKeyServed("u1");
    expect(row()).toMatchObject({ aiKeyFailingSince: null, aiKeyFailure: null });
    await recordOwnKeyFailure("u1", "no_credit", later(RECORD_EVERY_MS));
    expect(create).toHaveBeenCalledTimes(1);
    await recordOwnKeyServed("u1");
    await recordOwnKeyFailure("u1", "no_credit", later(NOTICE_REST_MS));
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("keeps nothing for a key that was removed meanwhile", async () => {
    row().anthropicApiKey = null;
    await recordOwnKeyFailure("u1", "rejected", T0);
    expect(row().aiKeyFailingSince).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("never throws, and reports a notice that could not be stored", async () => {
    create.mockRejectedValueOnce(new Error("db down"));
    await expect(recordOwnKeyFailure("u1", "rejected", T0)).resolves.toBeUndefined();
    expect(captured).toHaveBeenCalledTimes(1);
  });
});

it("a saved or removed key ends the cooldown the old one earned", () => {
  forgetOwnKeyTrouble("u1");
  expect(cleared.mock.calls.flat()).toEqual(["anthropic:user:u1", "gemini:user:u1"]);
});

describe("what Settings shows", () => {
  it("says nothing while the flag is off or there is no key", () => {
    expect(ownKeyStateOf({ ...row(), anthropicApiKey: null })).toBeNull();
    vi.stubEnv("OWN_KEY_STATUS_ENABLED", "");
    expect(ownKeyStateOf(row())).toBeNull();
    expect(ownKeyView(null)).toMatchObject({ labelKey: "byok.usingYourKey", trouble: null });
  });

  it("shows working, or not working since when and why", () => {
    expect(ownKeyStateOf(row())).toEqual({ state: "working" });
    const state = ownKeyStateOf({ ...row(), aiKeyFailingSince: T0, aiKeyFailure: "no_credit" });
    expect(state).toEqual({ state: "failing", since: T0.toISOString(), reason: "no_credit" });
    expect(ownKeyView(state)).toMatchObject({
      status: "failed",
      trouble: { reasonKey: "byok.key.why.no_credit", since: T0.toISOString() },
    });
  });

  it("has every sentence in every language, with no provider named", () => {
    for (const reason of OWN_KEY_FAILURES) {
      const view = ownKeyView({ state: "failing", since: T0.toISOString(), reason });
      for (const locale of [en, ko, zh]) {
        for (const key of [view.labelKey, view.trouble?.reasonKey, view.trouble?.nextKey]) {
          expect(locale[key ?? ""], key).toBeTruthy();
        }
      }
      for (const language of Object.keys(OWN_KEY_COPY) as (keyof typeof OWN_KEY_COPY)[]) {
        const { title, message } = ownKeyNoticeText(language, reason);
        expect(`${title} ${message}`).not.toMatch(/anthropic|claude|gemini|error|\d{3}/i);
      }
    }
  });
});
