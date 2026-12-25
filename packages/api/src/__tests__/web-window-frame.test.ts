/**
 * Settings → Klorn's title bar (packages/web/src/lib/native/window-frame.ts):
 * the Windows app's bridge keeps the choice, and the row exists only where
 * there is one to make.
 */

import { describe, expect, it, vi } from "vitest";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { readOwnTitleBar, saveOwnTitleBar } from "../../../web/src/lib/native/window-frame";

function shell(over: Record<string, unknown> = {}) {
  const getSettings = vi.fn(async () => ({ windowChrome: "custom" }) as unknown);
  const setSettings = vi.fn(async () => ({ settings: {}, restartRequired: true }) as unknown);
  return {
    getSettings,
    setSettings,
    scope: { __klornShell: { ownBar: true, getSettings, setSettings, ...over } },
  };
}

describe("the title bar choice", () => {
  it("is absent in a browser, on Windows 10 and in an app that does not offer it", async () => {
    expect(await readOwnTitleBar({})).toBeNull();
    expect(await readOwnTitleBar(shell({ ownBar: false }).scope)).toBeNull();
    expect(await readOwnTitleBar(shell({ ownBar: undefined }).scope)).toBeNull();
    await expect(saveOwnTitleBar(false, {})).rejects.toThrow();
  });

  it("reads what the shell stored", async () => {
    const s = shell();
    expect(await readOwnTitleBar(s.scope)).toBe(true);
    s.getSettings.mockResolvedValueOnce({ windowChrome: "system" });
    expect(await readOwnTitleBar(s.scope)).toBe(false);
  });

  it("changes that one setting and says when it needs a restart", async () => {
    const s = shell();
    expect(await saveOwnTitleBar(false, s.scope)).toBe(true);
    expect(s.setSettings).toHaveBeenCalledWith({ windowChrome: "system" });
    s.setSettings.mockResolvedValueOnce({ settings: {}, restartRequired: false });
    expect(await saveOwnTitleBar(true, s.scope)).toBe(false);
    expect(s.setSettings).toHaveBeenLastCalledWith({ windowChrome: "custom" });
  });

  it("has its texts in every language", () => {
    for (const locale of [en, ko, zh] as Record<string, string>[]) {
      for (const key of ["title", "desc", "restart"]) {
        expect(locale[`settings.windowFrame.${key}`]).toBeTruthy();
      }
    }
  });
});
