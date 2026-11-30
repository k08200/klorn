/**
 * Bell notices for per-contact consent (epic #1844): every new approval rings
 * the bell in the user's language, and an AUTO-mode user with nobody approved
 * is told once. Both are fail-soft.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const notification = vi.hoisted(() => ({ create: vi.fn(), findFirst: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { notification }, db: {} }));
const language = vi.hoisted(() => vi.fn());
vi.mock("../notify/notification-strings.js", () => ({ getUserNotificationLanguage: language }));
const loadSuggestions = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/autonomy-suggestions.js", () => ({ loadSuggestions }));
const logDbFailure = vi.hoisted(() => vi.fn());
vi.mock("../report-db-failure.js", () => ({ logDbFailure }));

import {
  AUTONOMY_COPY,
  AUTONOMY_SETTINGS_LINK,
  announceConsentRolloutOnce,
  CONSENT_ROLLOUT_DEDUPE_KEY,
  noteGrantCreated,
} from "../notify/autonomy-notices.js";

beforeEach(() => {
  for (const fn of [
    notification.create,
    notification.findFirst,
    language,
    loadSuggestions,
    logDbFailure,
  ]) {
    fn.mockReset();
  }
  language.mockResolvedValue("ko");
  notification.create.mockResolvedValue({ id: "n-1" });
});

describe("noteGrantCreated", () => {
  it("rings the bell in the user's language, linking to the approvals", async () => {
    await noteGrantCreated("u1", { address: "jane@example.com", inboxAddress: "me@mine.test" });
    const data = notification.create.mock.calls[0]?.[0].data;
    expect(data).toMatchObject({ userId: "u1", type: "email", link: AUTONOMY_SETTINGS_LINK });
    expect(data.title).toBe(AUTONOMY_COPY.ko.grantTitle("jane@example.com"));
    expect(data.message).toContain("me@mine.test");
  });

  it("never throws: a failed notice cannot undo the approval", async () => {
    notification.create.mockRejectedValue(new Error("db down"));
    await expect(
      noteGrantCreated("u1", { address: "jane@example.com", inboxAddress: "me@mine.test" }),
    ).resolves.toBeUndefined();
    expect(logDbFailure).toHaveBeenCalled();
  });
});

describe("announceConsentRolloutOnce", () => {
  it("tells the user once, with how many contacts are suggested", async () => {
    notification.findFirst.mockResolvedValue(null);
    loadSuggestions.mockResolvedValue([{}, {}, {}]);
    await announceConsentRolloutOnce("u1");
    const data = notification.create.mock.calls[0]?.[0].data;
    expect(data.dedupeKey).toBe(CONSENT_ROLLOUT_DEDUPE_KEY);
    expect(data.message).toBe(AUTONOMY_COPY.ko.rolloutBody(3));
  });

  it("does nothing (and computes nothing) once the notice exists", async () => {
    notification.findFirst.mockResolvedValue({ id: "n-0" });
    await announceConsentRolloutOnce("u1");
    expect(loadSuggestions).not.toHaveBeenCalled();
    expect(notification.create).not.toHaveBeenCalled();
  });

  it("treats a concurrent duplicate as done, and never throws", async () => {
    notification.findFirst.mockResolvedValue(null);
    loadSuggestions.mockResolvedValue([]);
    notification.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    await expect(announceConsentRolloutOnce("u1")).resolves.toBeUndefined();
    expect(logDbFailure).not.toHaveBeenCalled();
  });
});

describe("copy", () => {
  it("ships every notice in en, ko and zh", () => {
    expect(Object.keys(AUTONOMY_COPY).sort()).toEqual(["en", "ko", "zh"]);
    for (const copy of Object.values(AUTONOMY_COPY)) {
      expect(copy.rolloutBody(0)).not.toBe(copy.rolloutBody(2));
    }
  });
});
