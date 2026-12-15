import { beforeEach, describe, expect, it, vi } from "vitest";

// In-memory Preferences + Keychain for the encrypted draft store.
const prefs = vi.hoisted(() => new Map<string, string>());
const secrets = vi.hoisted(() => new Map<string, string>());
vi.mock("../../platform/kv", () => ({
  kv: {
    getItem: async (k: string) => prefs.get(k) ?? null,
    setItem: async (k: string, v: string) => void prefs.set(k, v),
    removeItem: async (k: string) => void prefs.delete(k),
  },
}));
vi.mock("../../platform/secure-store", () => ({
  readSecret: async (k: string) => secrets.get(k) ?? null,
  writeSecret: async (k: string, v: string) => void secrets.set(k, v),
  removeSecret: async (k: string) => void secrets.delete(k),
}));

const drafts = await import("./compose-drafts");
const { composerCloseAction, composerDirty } = await import("./compose");
const zoom = await import("./reader-zoom");
const { rowTime } = await import("./MailRow");
const { approvalMail } = await import("../assistant/model");
const { badgeText } = await import("../../layout/Navigation");
const { forgetCacheKey } = await import("../../platform/cache-crypto");

const NOW = Date.parse("2026-12-15T09:00:00Z");

beforeEach(async () => {
  prefs.clear();
  secrets.clear();
  drafts.resetDraftsForTest();
  await forgetCacheKey();
});

describe("compose drafts (this device, encrypted)", () => {
  it("prunes to the newest per slot, drops expired, caps the count", () => {
    const d = (key: string, savedAt: number) =>
      ({ key, kind: "new", to: "", subject: key, body: "x", fromId: null, savedAt }) as const;
    const pruned = drafts.pruneDrafts(
      [d("new", NOW - 10), d("new", NOW), d("reply:a", NOW - drafts.DRAFT_TTL_MS - 1)],
      NOW,
    );
    expect(pruned.map((x) => [x.key, x.savedAt])).toEqual([["new", NOW]]);
    const many = Array.from({ length: drafts.MAX_DRAFTS + 3 }, (_, i) => d(`reply:${i}`, NOW - i));
    expect(drafts.pruneDrafts(many, NOW)).toHaveLength(drafts.MAX_DRAFTS);
  });

  it("is stored sealed, never in the clear, and comes back after a restart", async () => {
    drafts.saveDraft({
      key: drafts.NEW_DRAFT_KEY,
      kind: "new",
      to: "seoyeon@example.com",
      subject: "계약서",
      body: "오늘 오후에 보낼게요",
      fromId: null,
    });
    await vi.waitFor(() => expect(prefs.get("klorn-compose-drafts-v1")).toBeTruthy());
    const stored = prefs.get("klorn-compose-drafts-v1") ?? "";
    expect(stored.startsWith("kc1.")).toBe(true);
    expect(stored).not.toContain("계약서");
    expect(stored).not.toContain("seoyeon");
    drafts.resetDraftsForTest();
    expect(drafts.getDraft(drafts.NEW_DRAFT_KEY)).toBeUndefined();
    await drafts.loadDrafts();
    expect(drafts.getDraft(drafts.NEW_DRAFT_KEY)?.body).toBe("오늘 오후에 보낼게요");
  });

  it("keeps one reply per mail, and removes it once sent", () => {
    drafts.saveDraft({
      key: drafts.replyDraftKey("e1"),
      kind: "reply",
      emailId: "e1",
      to: "a@b.c",
      subject: "Re",
      body: "v1",
      fromId: null,
    });
    drafts.saveDraft({
      key: drafts.replyDraftKey("e1"),
      kind: "reply",
      emailId: "e1",
      to: "a@b.c",
      subject: "Re",
      body: "v2",
      fromId: null,
    });
    expect(drafts.getDraft(drafts.replyDraftKey("e1"))?.body).toBe("v2");
    drafts.removeDraft(drafts.replyDraftKey("e1"));
    expect(drafts.getDraft(drafts.replyDraftKey("e1"))).toBeUndefined();
  });

  it("reads as none when the key is gone (sign-out, restored backup)", async () => {
    drafts.saveDraft({ key: "new", kind: "new", to: "", subject: "", body: "hello", fromId: null });
    await vi.waitFor(() => expect(prefs.has("klorn-compose-drafts-v1")).toBe(true));
    secrets.clear();
    await forgetCacheKey();
    drafts.resetDraftsForTest();
    await drafts.loadDrafts();
    expect(drafts.getDraft("new")).toBeUndefined();
    expect(prefs.has("klorn-compose-drafts-v1")).toBe(false);
  });

  it("clears everything on sign-out", async () => {
    drafts.saveDraft({ key: "new", kind: "new", to: "", subject: "", body: "hello", fromId: null });
    await drafts.clearDrafts();
    expect(drafts.getDraft("new")).toBeUndefined();
    expect(prefs.has("klorn-compose-drafts-v1")).toBe(false);
  });
});

describe("composer: closing asks only when something would be lost", () => {
  const empty = { to: "", subject: "", body: "" };
  it("an untouched composer closes silently", () => {
    expect(composerDirty(empty, empty)).toBe(false);
    const draft = { to: "a@b.c", subject: "Re", body: "Klorn draft" };
    expect(composerDirty(draft, draft)).toBe(false);
  });
  it("typed text, a changed draft, or an added recipient asks first", () => {
    expect(composerDirty(empty, { ...empty, body: "hi" })).toBe(true);
    expect(composerDirty({ ...empty, body: "draft" }, { ...empty, body: "draft!" })).toBe(true);
    expect(composerDirty(empty, { ...empty, to: "a@b.c" })).toBe(true);
  });
  it("whitespace alone, or clearing everything, does not", () => {
    expect(composerDirty(empty, { ...empty, body: "   " })).toBe(false);
    expect(composerDirty({ ...empty, body: "draft" }, empty)).toBe(false);
  });
  it("a reopened saved draft always asks, so Delete is reachable; emptied, it is dropped", () => {
    const saved = { to: "a@b.c", subject: "s", body: "kept" };
    expect(composerCloseAction(saved, saved, true)).toBe("ask");
    expect(composerCloseAction(saved, empty, true)).toBe("drop-saved");
    expect(composerCloseAction(saved, saved, false)).toBe("close");
    expect(composerCloseAction(empty, { ...empty, body: "x" }, false)).toBe("ask");
  });
});

describe("approval mail: what the confirm sheet shows and 수정 opens", () => {
  const args = (o: Record<string, unknown>) => new Map(Object.entries(o));
  it("a reply carries recipient, subject, whole body and the answered mail", () => {
    expect(
      approvalMail(
        "send_email",
        args({
          to: "a@b.c",
          subject: "Re: 계약",
          body: "네, 오늘 보내드릴게요.",
          in_reply_to_email_id: "e9",
        }),
      ),
    ).toEqual({
      to: "a@b.c",
      subject: "Re: 계약",
      body: "네, 오늘 보내드릴게요.",
      inReplyTo: "e9",
    });
  });
  it("a new mail has no answered mail; a send without recipient or body cannot be confirmed", () => {
    expect(approvalMail("send_email", args({ to: "a@b.c", body: "x" }))?.inReplyTo).toBeNull();
    expect(approvalMail("send_email", args({ body: "x" }))).toBeNull();
    expect(approvalMail("send_email", args({ to: "a@b.c" }))).toBeNull();
    expect(approvalMail("create_event", args({ to: "a@b.c", body: "x" }))).toBeNull();
  });
});

describe("reader size: OS text size and the pinch", () => {
  it("follows the OS text size", () => {
    expect(zoom.osTextFactor(16)).toBe(1);
    expect(zoom.osTextFactor(24)).toBe(1.5);
    expect(zoom.osTextFactor(Number.NaN)).toBe(1);
    expect(zoom.textZoom(1.5, 1.2)).toBe(1.8);
  });
  it("a text mail pinches 80–200%, a wide one 100–300%", () => {
    expect(zoom.pinchScale(1, 100, 150, "text")).toBe(1.5);
    expect(zoom.pinchScale(1, 100, 500, "text")).toBe(zoom.TEXT_SCALE_MAX);
    expect(zoom.pinchScale(1, 100, 10, "text")).toBe(zoom.TEXT_SCALE_MIN);
    expect(zoom.pinchScale(1, 100, 10, "wide")).toBe(zoom.WIDE_SCALE_MIN);
    expect(zoom.pinchScale(2, 100, 200, "wide")).toBe(zoom.WIDE_SCALE_MAX);
    expect(zoom.pinchScale(1.3, 0, 100, "text")).toBe(1.3);
  });
  it("a layout wider than the frame is a wide mail", () => {
    expect(zoom.bodyKindOf(358, 358)).toBe("text");
    expect(zoom.bodyKindOf(361, 358)).toBe("text");
    expect(zoom.bodyKindOf(600, 358)).toBe("wide");
  });
  it("remembers the text scale, clamped", async () => {
    zoom.saveTextScale(5);
    await vi.waitFor(() => expect(prefs.get("klorn-reader-text-scale")).toBe("2"));
    expect(await zoom.loadTextScale()).toBe(2);
    prefs.set("klorn-reader-text-scale", "junk");
    expect(await zoom.loadTextScale()).toBe(1);
  });
});

describe("one 24-hour clock in Korean", () => {
  // Local wall times: rowTime formats in the device's own zone.
  const now = new Date(2026, 11, 15, 15, 0);
  it("today and earlier days read the same way", () => {
    const today = rowTime(new Date(2026, 11, 15, 8, 42), now, "inset", "ko-KR", "어제");
    const yesterday = rowTime(new Date(2026, 11, 14, 18, 20), now, "inset", "ko-KR", "어제");
    expect(today).toMatch(/^0?8:42$/);
    expect(yesterday).toBe("18:20");
    expect(yesterday).not.toContain("오후");
  });
  it("English keeps its 12-hour clock", () => {
    expect(rowTime(new Date(2026, 11, 14, 18, 20), now, "inset", "en-US", "Yesterday")).toMatch(
      /PM/,
    );
  });
});

describe("tab badges", () => {
  it("shows a count, 99+ past 99, nothing at zero", () => {
    expect(badgeText(0)).toBeNull();
    expect(badgeText(null)).toBeNull();
    expect(badgeText(3)).toBe("3");
    expect(badgeText(99)).toBe("99");
    expect(badgeText(120)).toBe("99+");
  });
});
