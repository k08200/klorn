// Pins apps/desktop-win/src-tauri/src/bridge.js — the script the Windows
// shell injects into every Klorn window (bridge.rs) — and the seams between
// the Rust shell and the web app it wraps: the API origin the page's CSP
// allows, the Quick Ask preference key of Settings, the title bar geometry
// the native Snap Layouts overlay mirrors, and the commands each window's
// capability grants. The script itself is run in a vm sandbox with stubbed
// browser globals, so the exact file that ships is what is tested.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const ROOT = resolve(__dirname, "../../../..");
const readLf = (path: string) => readFileSync(resolve(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const SHELL = "apps/desktop-win/src-tauri";
const BRIDGE_JS = readLf(`${SHELL}/src/bridge.js`);
const BRIDGE_RS = readLf(`${SHELL}/src/bridge.rs`);
const CHROME_RS = readLf(`${SHELL}/src/chrome.rs`);
const MAIN_RS = readLf(`${SHELL}/src/main.rs`);
const BUILD_RS = readLf(`${SHELL}/build.rs`);
const capability = (name: string) =>
  JSON.parse(readLf(`${SHELL}/capabilities/${name}.json`)) as {
    windows: string[];
    remote: { urls: string[] };
    permissions: (string | { identifier: string })[];
  };

interface Pure {
  trayPayload: (
    needsYou: unknown,
    next: unknown,
    formatTime: (iso: string) => string,
  ) => {
    count: number | null;
    events: { title: string; when: string; inProgress: boolean; joinUrl: string | null }[];
  };
  pickJoin: (next: unknown, nowMs: number) => { id: string } | null;
  popoutTarget: (pathname: string) => string | null;
  isPopoutKey: (e: unknown) => boolean;
  titlebarCss: (t: { height: number; captionWidth: number; light: string; dark: string }) => string;
}

interface Shell {
  role: string;
  os: string;
  dispatch: (name: string, detail: unknown) => void;
  on: (name: string, fn: (detail: unknown) => void) => () => void;
  setSettings: (patch: unknown) => Promise<unknown>;
  openPopout: (id: string) => Promise<unknown>;
  quickHide: () => Promise<unknown>;
  toastAction: (act: string, receipt: string, open: string | null) => Promise<unknown>;
  quickHandoff: (id?: string | null) => Promise<unknown>;
  pure: Pure;
}

interface Env {
  role?: "main" | "quick" | "reader";
  chrome?: "system" | "mica" | "custom";
  origin?: string;
  stored?: Record<string, string>;
  /** The API; offline when left out. */
  invoke?: (cmd: string, args?: unknown) => Promise<unknown>;
  fetch?: (url: string, init: { method: string; body?: string }) => Promise<unknown>;
  /** The document has a body already (the title bar mounts at once). */
  body?: boolean;
}

interface FakeNode {
  tag: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, () => void>;
  className: string;
  textContent: string;
  setAttribute: (k: string, v: string) => void;
  appendChild: (child: FakeNode) => void;
  replaceChildren: (...children: FakeNode[]) => void;
  addEventListener: (type: string, fn: () => void) => void;
  classList: { toggle: (name: string, on: boolean) => void };
}

/** Just enough of an element for the custom title bar. */
function node(tag: string): FakeNode {
  const n: FakeNode = {
    tag,
    attrs: {},
    children: [],
    listeners: {},
    className: "",
    textContent: "",
    setAttribute: (k, v) => {
      n.attrs[k] = v;
    },
    appendChild: (child) => {
      n.children.push(child);
    },
    replaceChildren: (...children) => {
      n.children = children;
    },
    addEventListener: (type, fn) => {
      n.listeners[type] = fn;
    },
    classList: { toggle: () => {} },
  };
  return n;
}

const walk = (n: FakeNode): FakeNode[] => [n, ...n.children.flatMap(walk)];

/** Run bridge.js against fake globals, as the shell would inject it. */
function load(env: Env = {}) {
  const attrs: Record<string, string> = {};
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const invoke = vi.fn(env.invoke ?? ((_cmd: string, _args?: unknown) => Promise.resolve(null)));
  const stored = env.stored ?? {};
  class FakeEvent {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }
  const window: Record<string, unknown> = {
    location: { origin: env.origin ?? "https://app.klorn.ai", pathname: "/today" },
    localStorage: { getItem: (key: string) => stored[key] ?? null },
    __TAURI_INTERNALS__: { invoke },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((f) => f !== fn),
      );
    },
    dispatchEvent: (event: { type: string }) => {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
      return true;
    },
  };
  const body = node("body");
  const document = {
    documentElement: {
      setAttribute: (k: string, v: string) => (attrs[k] = v),
      appendChild: () => {},
    },
    body: env.body ? body : null,
    head: null,
    createElement: (tag: string) => node(tag),
    createElementNS: (_ns: string, tag: string) => node(tag),
    getElementById: () => null,
    addEventListener: () => {},
  };
  const config = {
    version: "0.4.0",
    role: env.role ?? "main",
    appOrigin: "https://app.klorn.ai",
    apiOrigin: "https://api.klorn.ai",
    chrome: env.chrome ?? "system",
    trayUpNext: true,
    toastActions: false,
    titlebar: {
      height: 48,
      captionWidth: 46,
      light: "#F3F3F3",
      dark: "#202020",
      search: "Search Klorn",
      minimize: "Minimize",
      maximize: "Maximize",
      restore: "Restore",
      close: "Close",
      label: "Title bar",
    },
  };
  const source = `${BRIDGE_JS.trimEnd().replace(/;$/, "")}(${JSON.stringify(config)});`;
  runInNewContext(source, {
    window,
    document,
    CustomEvent: FakeEvent,
    MutationObserver: class {},
    setTimeout: () => 0,
    setInterval: () => 0,
    fetch: env.fetch ?? (() => Promise.reject(new Error("offline"))),
  });
  const shell = window.__klornShell as Shell;
  return { shell, attrs, invoke, window, source, body };
}

const pure = load().shell.pure;

describe("bridge.js — the stamps and the public object", () => {
  it("stamps the shell, the OS and the window's role", () => {
    expect(load({ role: "quick" }).attrs).toEqual({
      "data-shell": "tauri",
      "data-os": "win",
      "data-win-role": "quick",
    });
    expect(load({ role: "main", chrome: "custom" }).attrs["data-win-chrome"]).toBe("custom");
    expect(load({ role: "main", chrome: "mica" }).attrs["data-win-chrome"]).toBeUndefined();
  });

  it("exposes a frozen, non-writable __klornShell once", () => {
    const { shell, window, source } = load({ role: "reader" });
    expect(shell.role).toBe("reader");
    expect(shell.os).toBe("win");
    expect(Object.isFrozen(shell)).toBe(true);
    const descriptor = Object.getOwnPropertyDescriptor(window, "__klornShell");
    expect(descriptor?.writable).toBe(false);
    expect(descriptor?.configurable).toBe(false);
    // A second injection (a reload of the same document) changes nothing.
    runInNewContext(source, { window, document: { documentElement: null } });
    expect(window.__klornShell).toBe(shell);
  });

  it("routes the window commands to the shell's own IPC names", async () => {
    const { shell, invoke } = load({ role: "quick" });
    await shell.quickHide();
    await shell.quickHandoff("c0a8-12");
    await shell.quickHandoff();
    await shell.openPopout("mail-1");
    expect(invoke.mock.calls).toEqual([
      ["quick_hide", {}],
      ["quick_handoff", { conversation: "c0a8-12" }],
      ["quick_handoff", { conversation: null }],
      ["open_popout", { kind: "mail", id: "mail-1" }],
    ]);
  });

  it("raises shell events as klorn-shell:<name> DOM events", () => {
    const { shell } = load({ role: "quick" });
    const seen: unknown[] = [];
    const off = shell.on("quick-open", (detail) => seen.push(detail));
    shell.dispatch("quick-open", null);
    off();
    shell.dispatch("quick-open", 2);
    expect(seen).toEqual([null]);
  });
});

describe("bridge.js — the custom title bar", () => {
  it("draws search and three labelled caption buttons that drive the shell", () => {
    const { body, invoke, shell } = load({ role: "main", chrome: "custom", body: true });
    const bar = body.children[0];
    expect(bar.attrs.id).toBe("klorn-titlebar");
    expect(bar.attrs.role).toBe("group");
    expect(bar.attrs["aria-label"]).toBe("Title bar");
    const buttons = walk(bar).filter((n) => n.tag === "button");
    expect(buttons.map((b) => b.attrs["aria-label"] ?? b.attrs["aria-keyshortcuts"])).toEqual([
      "Control+K",
      "Minimize",
      "Maximize",
      "Close",
    ]);
    for (const b of buttons.slice(1)) b.listeners.click();
    expect(invoke.mock.calls).toEqual([
      ["chrome_control", { action: "barShown" }],
      ["chrome_control", { action: "minimize" }],
      ["chrome_control", { action: "toggleMaximize" }],
      ["chrome_control", { action: "close" }],
    ]);
    // Maximized, the middle button says Restore.
    shell.dispatch("window-state", { maximized: true });
    expect(buttons[2].attrs["aria-label"]).toBe("Restore");
  });

  it("says Restore on a page loaded into a maximized window", async () => {
    const { body } = load({
      role: "main",
      chrome: "custom",
      body: true,
      invoke: () => Promise.resolve(true),
    });
    await Promise.resolve();
    const max = walk(body.children[0]).filter((n) => n.tag === "button")[2];
    expect(max.attrs["aria-label"]).toBe("Restore");
  });

  it("is not drawn where the shell would refuse its buttons", () => {
    for (const origin of ["https://klorn.ai", "null"]) {
      const { body, attrs, invoke } = load({ role: "main", chrome: "custom", body: true, origin });
      expect(body.children).toEqual([]);
      expect(attrs["data-win-chrome"]).toBeUndefined();
      expect(invoke).not.toHaveBeenCalled();
    }
  });

  it("is drawn only in the main window with the custom frame", () => {
    expect(load({ role: "main", chrome: "mica", body: true }).body.children).toEqual([]);
    expect(load({ role: "quick", chrome: "custom", body: true }).body.children).toEqual([]);
  });
});

describe("bridge.js — the Quick Ask preference of Settings", () => {
  it("applies the stored choice on load, in the main window on the app origin only", () => {
    const off = load({ role: "main", stored: { "klorn.quickAsk.enabled": "0" } });
    expect(off.invoke).toHaveBeenCalledWith("set_shell_settings", {
      patch: { quickAskEnabled: false },
    });
    expect(load({ role: "main" }).invoke).not.toHaveBeenCalled();
    expect(
      load({ role: "quick", stored: { "klorn.quickAsk.enabled": "0" } }).invoke,
    ).not.toHaveBeenCalled();
    expect(
      load({ origin: "https://evil.example", stored: { "klorn.quickAsk.enabled": "0" } }).invoke,
    ).not.toHaveBeenCalled();
  });

  it("follows the Settings switch's event", () => {
    const { window, invoke } = load({ role: "main" });
    const dispatch = window.dispatchEvent as (e: unknown) => void;
    dispatch({ type: "klorn:quick-ask-pref", detail: { enabled: true } });
    dispatch({ type: "klorn:quick-ask-pref", detail: { enabled: "yes" } });
    expect(invoke.mock.calls).toEqual([
      ["set_shell_settings", { patch: { quickAskEnabled: true } }],
    ]);
  });

  it("uses the web app's own key and event name", () => {
    const prefs = readLf("packages/web/src/app/settings/_sections/v3/app-prefs.ts");
    const key = /QUICK_ASK_STORAGE_KEY = "([^"]+)"/.exec(prefs)?.[1];
    const event = /QUICK_ASK_EVENT = "([^"]+)"/.exec(prefs)?.[1];
    expect(BRIDGE_JS).toContain(`var QUICK_ASK_KEY = "${key}";`);
    expect(BRIDGE_JS).toContain(`var QUICK_ASK_EVENT = "${event}";`);
    expect(readLf(`${SHELL}/src/settings.rs`)).toContain(`localStorage.setItem(\\"${key}\\"`);
  });
});

describe("bridge.js — Copy code on a toast", () => {
  const ROW = "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c";
  const CODE = "274815";
  const CODES = "https://api.klorn.ai/api/notifications/desktop-verification-codes/mail-1";
  const RECEIPTS = "https://api.klorn.ai/api/notifications/desktop/receipts";

  function click(
    answer: { status: number; body?: unknown },
    open: string | null = "/email/mail-1",
  ) {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const env = load({
      stored: { "klorn-token": "t" },
      fetch: async (url, init) => {
        calls.push({ url, method: init.method, body: JSON.parse(init.body ?? "null") });
        const status = url === CODES ? answer.status : 204;
        return { ok: status < 400, status, json: async () => answer.body };
      },
    });
    return env.shell.toastAction("copy", ROW, open).then(() => ({ calls, invoke: env.invoke }));
  }

  it("reads the code on the click, hands it to the shell only, and reports the button", async () => {
    const { calls, invoke } = await click({ status: 200, body: { code: CODE, expiresAt: "x" } });
    expect(calls).toEqual([
      {
        url: RECEIPTS,
        method: "POST",
        body: {
          app: "windows",
          event: "actioned",
          kind: "notification",
          id: ROW,
          action: "copy",
        },
      },
      { url: CODES, method: "POST", body: {} },
    ]);
    expect(JSON.stringify(calls)).not.toContain(CODE);
    expect(invoke.mock.calls).toEqual([
      ["copy_code", { code: CODE }],
      ["toast_action_result", { act: "copy", ok: true, receipt: ROW, open: "/email/mail-1" }],
    ]);
  });

  it("copies nothing and says so once the code is gone", async () => {
    const { invoke } = await click({ status: 404 });
    expect(invoke.mock.calls).toEqual([
      ["toast_action_result", { act: "copy", ok: false, receipt: ROW, open: "/email/mail-1" }],
    ]);
  });

  it("asks for nothing without one mail to ask about", async () => {
    const { calls, invoke } = await click({ status: 200, body: { code: CODE } }, "/today");
    expect(calls).toEqual([]);
    expect(invoke.mock.calls).toEqual([
      ["toast_action_result", { act: "copy", ok: false, receipt: ROW, open: "/today" }],
    ]);
  });
});

describe("bridge.js — Enter on a toast", () => {
  const ROW = "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c";
  const CODE = "274815";
  const CODES = "https://api.klorn.ai/api/notifications/desktop-verification-codes";

  const ANSWER = { sender: "example.com", hosts: ["login.example.com"] };

  function shellWith(answer: { status: number; body?: unknown } | "offline") {
    const calls: { url: string; method: string }[] = [];
    const env = load({
      stored: { "klorn-token": "t" },
      fetch: async (url, init) => {
        calls.push({ url, method: init.method });
        if (answer === "offline") throw new Error("offline");
        return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
      },
    });
    return { ...env, calls };
  }

  const FAILED = [
    "toast_action_result",
    { act: "enter", ok: false, receipt: ROW, open: "/email/mail-1" },
  ];

  it("asks the server again on the click and hands over the hosts, never reading the code", async () => {
    const { shell, calls, invoke } = shellWith({ status: 200, body: ANSWER });
    await shell.toastAction("enter", ROW, "/email/mail-1");
    expect(calls).toEqual([{ url: `${CODES}/mail-1/enter`, method: "GET" }]);
    expect(invoke.mock.calls).toEqual([["enter_code", { receipt: ROW, sites: ANSWER }]]);
  });

  it("hands over null when the server no longer offers Enter or cannot be reached", async () => {
    for (const answer of [{ status: 404 }, { status: 500 }, "offline" as const]) {
      const { shell, invoke } = shellWith(answer);
      await shell.toastAction("enter", ROW, "/email/mail-1");
      expect(invoke.mock.calls).toEqual([["enter_code", { receipt: ROW, sites: null }]]);
    }
  });

  it("reads the code when the shell asks, hands it over with the click's id, and says nothing", async () => {
    const { shell, calls, invoke } = shellWith({ status: 200, body: { code: CODE } });
    await shell.toastAction("enter-code", ROW, "/email/mail-1");
    expect(calls).toEqual([{ url: `${CODES}/mail-1`, method: "POST" }]);
    expect(invoke.mock.calls).toEqual([["enter_code", { receipt: ROW, code: CODE }]]);
  });

  it("reports a code it cannot read, and a page that never got ready, as Enter", async () => {
    const { shell, invoke } = shellWith({ status: 404 });
    await shell.toastAction("enter-code", ROW, "/email/mail-1");
    await shell.toastActionFailed("enter-code", ROW, "/email/mail-1");
    await shell.toastActionFailed("enter", ROW, "/email/mail-1");
    expect(invoke.mock.calls).toEqual([FAILED, FAILED, FAILED]);
  });

  it("counts a refused site without naming it", async () => {
    const { shell, calls, invoke } = shellWith({ status: 204 });
    await shell.toastAction("mismatch", ROW, null);
    expect(calls).toEqual([{ url: `${CODES}/enter-mismatch`, method: "POST" }]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("answers the sites, and null while the server does not offer Enter", async () => {
    const open = shellWith({ status: 200, body: ANSWER });
    expect(await open.shell.enterSites("mail-1")).toEqual(ANSWER);
    expect(open.calls).toEqual([{ url: `${CODES}/mail-1/enter`, method: "GET" }]);
    expect(await shellWith({ status: 404 }).shell.enterSites("mail-1")).toBeNull();
    expect(await shellWith({ status: 200, body: {} }).shell.enterSites("mail-1")).toBeNull();
  });
});

describe("bridge.js — pure helpers", () => {
  it("pops out only a mail reader path", () => {
    expect(pure.popoutTarget("/email/cm3abc_9-Z")).toBe("cm3abc_9-Z");
    expect(pure.popoutTarget("/email/a/b")).toBeNull();
    expect(pure.popoutTarget("/email/")).toBeNull();
    expect(pure.popoutTarget("/today")).toBeNull();
    expect(pure.popoutTarget(`/email/${"a".repeat(65)}`)).toBeNull();
  });

  it("takes Ctrl+O and nothing else as the pop-out key", () => {
    const key = (over: Record<string, unknown>) => ({
      key: "o",
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      ...over,
    });
    expect(pure.isPopoutKey(key({}))).toBe(true);
    expect(pure.isPopoutKey(key({ key: "O" }))).toBe(true);
    expect(pure.isPopoutKey(key({ shiftKey: true }))).toBe(false);
    expect(pure.isPopoutKey(key({ ctrlKey: false }))).toBe(false);
    expect(pure.isPopoutKey(key({ altKey: true }))).toBe(false);
    expect(pure.isPopoutKey(key({ key: "p" }))).toBe(false);
  });

  it("builds the tray feed from the one needs-you count and two events", () => {
    const time = (iso: string) => `at ${iso.slice(11, 16)}`;
    const next = {
      events: [
        {
          title: "Standup",
          startTime: "2026-12-16T09:00:00Z",
          inProgress: true,
          joinUrl: "https://meet.google.com/x",
        },
        { title: "1:1", startTime: "2026-12-16T10:00:00Z", inProgress: false, joinUrl: null },
        { title: "Review", startTime: "2026-12-16T11:00:00Z" },
        { title: 3, startTime: "2026-12-16T12:00:00Z" },
      ],
    };
    expect(pure.trayPayload({ needsYouCount: 4 }, next, time)).toEqual({
      count: 4,
      events: [
        { title: "Standup", when: "", inProgress: true, joinUrl: "https://meet.google.com/x" },
        { title: "1:1", when: "at 10:00", inProgress: false, joinUrl: null },
      ],
    });
    for (const bad of [
      null,
      {},
      { needsYouCount: -1 },
      { needsYouCount: 1.5 },
      { needsYouCount: "3" },
    ]) {
      expect(pure.trayPayload(bad, null, time)).toEqual({ count: null, events: [] });
    }
  });

  it("joins only a meeting under way or starting within 15 minutes, with a link", () => {
    const now = Date.parse("2026-12-16T09:00:00Z");
    const at = (min: number) => new Date(now + min * 60_000).toISOString();
    const ev = (id: string, start: number, end: number, extra: Record<string, unknown> = {}) => ({
      id,
      startTime: at(start),
      endTime: at(end),
      joinUrl: "https://zoom.us/j/1",
      inProgress: false,
      ...extra,
    });
    expect(pure.pickJoin({ events: [ev("soon", 10, 40)] }, now)?.id).toBe("soon");
    expect(pure.pickJoin({ events: [ev("later", 20, 50)] }, now)).toBeNull();
    expect(pure.pickJoin({ events: [ev("on", -10, 20, { inProgress: true })] }, now)?.id).toBe(
      "on",
    );
    expect(pure.pickJoin({ events: [ev("over", -40, -5, { inProgress: true })] }, now)).toBeNull();
    expect(pure.pickJoin({ events: [ev("nolink", 5, 30, { joinUrl: null })] }, now)).toBeNull();
    expect(pure.pickJoin(null, now)).toBeNull();
  });

  it("styles the custom title bar to the native overlay's geometry, AA, and forced colours", () => {
    const css = pure.titlebarCss({
      height: 48,
      captionWidth: 46,
      light: "#F3F3F3",
      dark: "#202020",
    });
    expect(css).toContain("--klorn-titlebar-h:48px");
    expect(css).toContain("width:46px;height:48px");
    // No window scrollbar beside the bar: the overlay is placed from the
    // window's full width, so the bar must have it too.
    expect(css).toContain(":root[data-win-chrome=custom]{overflow:hidden!important}");
    expect(css).toContain("height:calc(100dvh - var(--klorn-titlebar-h));overflow-y:auto}");
    expect(css).toContain("background:#F3F3F3;color:#1A1A1A");
    expect(css).toContain("background:#202020;color:#FFFFFF");
    expect(css).toContain("@media (forced-colors:active)");
    expect(css).toContain("prefers-reduced-motion:no-preference");
    expect(css).toContain(":focus-visible");
    // The 44px hit area of the search control (WCAG 2.5.8 target size).
    expect(css).toContain(".kt-search{height:44px");
    // The Snap Layouts overlay (chrome.rs) places itself from the same numbers.
    expect(CHROME_RS).toContain("pub const CAPTION_W: i32 = 46;");
    expect(CHROME_RS).toContain("pub const TITLEBAR_H: i32 = 48;");
    // …and its surfaces are the Rust-owned Mica fallbacks the config carries.
    expect(CHROME_RS).toContain("pub const BAR_LIGHT: Color = Color(0xF3, 0xF3, 0xF3, 0xFF);");
    expect(CHROME_RS).toContain("pub const BAR_DARK: Color = Color(0x20, 0x20, 0x20, 0xFF);");
    expect(BRIDGE_RS).toContain("light: css_hex(BAR_LIGHT),");
  });
});

describe("the shell's seams with the web app", () => {
  it("calls the API origin the production page's CSP allows", () => {
    const origin = /pub const API_ORIGIN: &str = "([^"]+)";/.exec(BRIDGE_RS)?.[1];
    expect(origin).toBe("https://api.klorn.ai");
    expect(readLf("packages/web/next.config.ts")).toContain(`"${origin}"`);
  });

  it("registers exactly the commands it declares, and each window gets only its own", () => {
    const declared = [...BUILD_RS.matchAll(/^\s+"([a-z_]+)",$/gm)].map((m) => m[1]).sort();
    const handlerBlock = /generate_handler!\[([\s\S]*?)\]/.exec(MAIN_RS)?.[1] ?? "";
    const registered = [...handlerBlock.matchAll(/::([a-z_]+)/g)].map((m) => m[1]).sort();
    expect(registered).toEqual(declared);

    const grants = (name: string) =>
      capability(name)
        .permissions.map((p) => (typeof p === "string" ? p : p.identifier))
        .filter((p) => p.startsWith("allow-"))
        .sort();
    expect(grants("default")).toEqual([
      "allow-chrome-control",
      "allow-copy-code",
      "allow-enter-code",
      "allow-get-shell-settings",
      "allow-open-popout",
      "allow-set-shell-settings",
      "allow-set-tray-state",
      "allow-show-banner",
      "allow-toast-action-result",
    ]);
    expect(grants("quick")).toEqual(["allow-quick-handoff", "allow-quick-hide"]);
    expect(grants("reader")).toEqual([]);
    for (const name of ["default", "quick", "reader"]) {
      const cap = capability(name);
      expect(cap.remote.urls).toEqual(["https://app.klorn.ai"]);
      const all = cap.permissions.map((p) => (typeof p === "string" ? p : p.identifier));
      // No page may create windows, run programs or touch files.
      expect(all.some((p) => /create-webview|shell:|fs:|process:|global-shortcut:/.test(p))).toBe(
        false,
      );
    }
    expect(capability("default").windows).toEqual(["main"]);
    expect(capability("quick").windows).toEqual(["quick"]);
    expect(capability("reader").windows).toEqual(["reader-*"]);
  });
});
