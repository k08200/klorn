import { describe, expect, it } from "vitest";
import { appleKeyboard, SHORTCUT_GROUPS, shortcutOf } from "./shortcuts";

const key = (k: string, mods: Partial<Parameters<typeof shortcutOf>[0]> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("shortcutOf", () => {
  it("takes ⌘ on Apple and Ctrl elsewhere", () => {
    expect(shortcutOf(key("2", { metaKey: true }), true)).toBe("tab:mail");
    expect(shortcutOf(key("2", { ctrlKey: true }), true)).toBeNull();
    expect(shortcutOf(key("2", { ctrlKey: true }), false)).toBe("tab:mail");
    expect(shortcutOf(key("2", { metaKey: true }), false)).toBeNull();
  });

  it("never acts on a bare character key", () => {
    for (const k of ["n", "f", "/", "1", "j", "e", "ArrowDown", "Backspace"]) {
      expect(shortcutOf(key(k), true)).toBeNull();
    }
  });

  it("maps the global keys, case-insensitively", () => {
    expect(shortcutOf(key("N", { metaKey: true }), true)).toBe("compose");
    expect(shortcutOf(key("f", { metaKey: true }), true)).toBe("search");
    expect(shortcutOf(key("k", { metaKey: true }), true)).toBe("search");
    expect(shortcutOf(key("/", { metaKey: true }), true)).toBe("help");
    expect(shortcutOf(key("?", { metaKey: true, shiftKey: true }), true)).toBe("help");
  });

  it("maps the mail keys outside text fields only", () => {
    expect(shortcutOf(key("ArrowDown", { metaKey: true }), true)).toBe("mail:next");
    expect(shortcutOf(key("ArrowUp", { metaKey: true }), true)).toBe("mail:prev");
    expect(shortcutOf(key("Backspace", { metaKey: true }), true)).toBe("mail:done");
    expect(shortcutOf(key("l", { metaKey: true }), true)).toBe("mail:lane");
    expect(shortcutOf(key("Backspace", { metaKey: true, editable: true }), true)).toBeNull();
    expect(shortcutOf(key("ArrowDown", { metaKey: true, editable: true }), true)).toBeNull();
    // The global keys still work from a field.
    expect(shortcutOf(key("n", { metaKey: true, editable: true }), true)).toBe("compose");
  });

  it("Escape closes the mail, but not from a field or with a modifier", () => {
    expect(shortcutOf(key("Escape"), true)).toBe("mail:close");
    expect(shortcutOf(key("Escape", { editable: true }), true)).toBeNull();
    expect(shortcutOf(key("Escape", { shiftKey: true }), true)).toBeNull();
  });

  it("leaves IME composition and Option/Alt chords alone", () => {
    expect(shortcutOf(key("n", { metaKey: true, isComposing: true }), true)).toBeNull();
    expect(shortcutOf(key("Escape", { isComposing: true }), true)).toBeNull();
    expect(shortcutOf(key("n", { metaKey: true, altKey: true }), true)).toBeNull();
    expect(shortcutOf(key("n", { metaKey: true, ctrlKey: true }), true)).toBeNull();
    expect(shortcutOf(key("2", { metaKey: true, shiftKey: true }), true)).toBeNull();
  });
});

describe("appleKeyboard", () => {
  it("follows the platform, then the browser", () => {
    expect(appleKeyboard("ios")).toBe(true);
    expect(appleKeyboard("android", { platform: "MacIntel" })).toBe(false);
    expect(appleKeyboard("web", { platform: "MacIntel" })).toBe(true);
    expect(appleKeyboard("web", { platform: "Linux x86_64", userAgent: "X11" })).toBe(false);
  });
});

describe("SHORTCUT_GROUPS", () => {
  it("lists every key the parser knows, once", () => {
    const ids = SHORTCUT_GROUPS.flatMap((g) => g.rows.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(13);
  });
});
