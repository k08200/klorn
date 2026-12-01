/**
 * Bell notices for per-contact consent (epic #1844): every new approval rings
 * the bell in the user's language, and an AUTO-mode user with nobody approved
 * is told once. Both are fail-soft.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const notification = vi.hoisted(() => ({ create: vi.fn(), findFirst: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { notification }, db: {} }));
const language = vi.hoisted(() => vi.fn());
vi.mock("../notify/notification-strings.js", () => ({ getUserNotificationLanguage: language }));
const loadSuggestions = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/autonomy-suggestions.js", () => ({ loadSuggestions }));
const autoSendStatus = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/auto-send-status.js", () => ({ autoSendStatus }));
const listReplyInboxes = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/autonomy-inboxes.js", () => ({ listReplyInboxes }));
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
    autoSendStatus,
    listReplyInboxes,
    logDbFailure,
  ]) {
    fn.mockReset();
  }
  autoSendStatus.mockResolvedValue("on");
  listReplyInboxes.mockResolvedValue([
    { inbox: "primary", address: "me@mine.test", status: "ready" },
  ]);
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

  it("is not spent on someone who cannot act on it yet: asked again once they can", async () => {
    notification.findFirst.mockResolvedValue(null);
    loadSuggestions.mockResolvedValue([]);
    for (const status of ["org", "plan", "paused"]) {
      autoSendStatus.mockResolvedValue(status);
      await announceConsentRolloutOnce("u1");
    }
    autoSendStatus.mockResolvedValue("on");
    for (const status of ["reconnect", "pending"]) {
      listReplyInboxes.mockResolvedValue([{ inbox: "primary", address: null, status }]);
      await announceConsentRolloutOnce("u1");
    }
    listReplyInboxes.mockResolvedValue([]);
    await announceConsentRolloutOnce("u1");
    expect(notification.create).not.toHaveBeenCalled();
    // Nothing was worth the sent-mail scan either.
    expect(loadSuggestions).not.toHaveBeenCalled();

    listReplyInboxes.mockResolvedValue([
      { inbox: "primary", address: null, status: "reconnect" },
      { inbox: "lia-1", address: "work@corp.test", status: "ready" },
    ]);
    await announceConsentRolloutOnce("u1");
    expect(notification.create).toHaveBeenCalledTimes(1);
  });

  it("posts nothing, and never throws, when that cannot be read", async () => {
    notification.findFirst.mockResolvedValue(null);
    loadSuggestions.mockResolvedValue([]);
    autoSendStatus.mockRejectedValue(new Error("db down"));
    await expect(announceConsentRolloutOnce("u1")).resolves.toBeUndefined();
    expect(notification.create).not.toHaveBeenCalled();
    expect(logDbFailure).toHaveBeenCalled();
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

  it("says where the setting is: the web app (the Mac app has no approvals screen)", () => {
    const where = {
      en: "Klorn web app, under Settings → Assistant",
      ko: "Klorn 웹 앱의 설정 → 어시스턴트",
      zh: "Klorn 网页版的“设置 → 助理”",
    } as const;
    for (const [language, place] of Object.entries(where)) {
      const copy = AUTONOMY_COPY[language as keyof typeof where];
      for (const text of [
        copy.grantBody("a@x.com", "me@x.com"),
        copy.rolloutBody(0),
        copy.rolloutBody(2),
      ]) {
        expect(text, language).toContain(place);
      }
    }
  });

  it("says only auto mode waits for approval: a reply rule that names an address may still reply", () => {
    for (const suggested of [0, 2]) {
      expect(AUTONOMY_COPY.en.rolloutBody(suggested)).toContain("Auto mode sends nothing until");
      expect(AUTONOMY_COPY.ko.rolloutBody(suggested)).toContain(
        "자동 모드는 아무것도 보내지 않아요",
      );
      expect(AUTONOMY_COPY.zh.rolloutBody(suggested)).toContain("自动模式不会发送任何邮件");
    }
  });
});

describe("wiring", () => {
  it("the auto-mode sweep announces it when nobody is approved", () => {
    const scheduler = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "automation-scheduler.ts"),
      "utf8",
    );
    expect(scheduler).toMatch(/onNoConsent: announceConsentRolloutOnce,/);
  });
});
