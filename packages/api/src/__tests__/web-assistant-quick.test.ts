// Pins Quick Ask — packages/web/src/app/assistant/quick (the page the
// Windows shell's small Ask window loads on Ctrl+Alt+K). Founder decisions
// F3/F5: it answers and never approves. Run from the api suite because the
// web package has no unit-test runner.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  needsAppReview,
  QUICK_ASK_PATH,
  quickShell,
} from "../../../web/src/app/assistant/quick/quick-model";

const WEB = resolve(__dirname, "../../../web/src");
const readLf = (path: string) => readFileSync(resolve(WEB, path), "utf8").replace(/\r\n/g, "\n");
const PAGE = readLf("app/assistant/quick/page.tsx");

describe("quick-model — what Quick Ask may show", () => {
  it("hands anything to approve to the main window", () => {
    expect(needsAppReview({ pendingActionIds: ["a1"] })).toBe(true);
    expect(needsAppReview({ eventDraft: { title: "Lunch" } })).toBe(true);
    expect(needsAppReview({ mailActionDraft: { action: "trash" } })).toBe(true);
  });

  it("shows a plain answer as an answer", () => {
    for (const meta of [
      null,
      undefined,
      "x",
      {},
      { pendingActionIds: [] },
      { pendingActionIds: ["", 3] },
      { eventDraft: null },
      { mailActionDraft: null },
      { sources: [{ ref: "m1" }] },
    ]) {
      expect(needsAppReview(meta)).toBe(false);
    }
  });

  it("finds the shell bridge only in the Quick Ask window", () => {
    const bridge = {
      role: "quick",
      quickHide: vi.fn(),
      quickHandoff: vi.fn(),
      on: vi.fn(),
    };
    expect(quickShell({ __klornShell: bridge })).toBe(bridge);
    expect(quickShell({ __klornShell: { ...bridge, role: "main" } })).toBeNull();
    expect(quickShell({ __klornShell: { role: "quick" } })).toBeNull();
    expect(quickShell({})).toBeNull();
    expect(quickShell(null)).toBeNull();
  });
});

describe("/assistant/quick — answers only", () => {
  it("renders no approval surface", () => {
    for (const forbidden of [
      /\bChatActionCards\b/,
      /chat-action-cards/,
      /\bEventDraftCard\b/,
      /event-draft-card/,
      /\bMailActionCard\b/,
      /mail-action-card/,
      // The full message renders those cards; the panel renders the message.
      /\bAssistantMessage\b/,
      /\bAssistantPanel\b/,
    ]) {
      expect(PAGE).not.toMatch(forbidden);
    }
    expect(PAGE).toContain("needsAppReview(meta)");
    expect(PAGE).toContain('t("quickAsk.openToReview")');
  });

  it("hides on Esc and hands off through the shell", () => {
    expect(PAGE).toContain("onEscape={hide}");
    expect(PAGE).toContain('event.key === "Escape"');
    expect(PAGE).toContain("shell.quickHandoff(id)");
    expect(PAGE).toContain('shell.on("quick-open"');
  });

  it("sits outside the hub frame and the app shell", () => {
    expect(QUICK_ASK_PATH).toBe("/assistant/quick");
    const hub = readLf("app/assistant/hub-frame.tsx");
    expect(hub).toContain("const quick = pathname === QUICK_ASK_PATH;");
    expect(hub).toContain("if (quick) return <>{children}</>;");
    const shell = readLf("components/app-shell.tsx");
    const noSidebar = /const NO_SIDEBAR_ROUTES = \[([\s\S]*?)\];/.exec(shell)?.[1] ?? "";
    expect(noSidebar).toContain('"/assistant/quick"');
  });

  it("has its copy in every shipped locale", () => {
    const keys = [...PAGE.matchAll(/t\("(quickAsk\.[a-zA-Z.]+)"\)/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(5);
    for (const locale of ["en", "ko", "zh"]) {
      const table = readLf(`lib/locales/${locale}.ts`);
      for (const key of keys) expect(table, `${locale}: ${key}`).toContain(`"${key}":`);
    }
  });
});
