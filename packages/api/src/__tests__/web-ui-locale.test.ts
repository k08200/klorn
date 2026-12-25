/**
 * The web client tells the API which language its screen is in: apiFetch
 * sends the Settings → Language choice as Accept-Language, so server-composed
 * reasons (firewall, reader-context, email detail) arrive in the UI language
 * rather than the stored notification language.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

function stubBrowser(profile?: unknown, address = "/") {
  const storage = memoryStorage(
    profile === undefined
      ? {}
      : { "klorn-profile": typeof profile === "string" ? profile : JSON.stringify(profile) },
  );
  vi.stubGlobal("localStorage", storage);
  const { pathname, search } = new URL(address, "https://app.example");
  vi.stubGlobal("window", { localStorage: storage, location: { pathname, search } });
  return storage;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("activeUiLocale", () => {
  it("is the language picked in Settings", async () => {
    stubBrowser({ language: "ko" });
    const { activeUiLocale } = await import("../../../web/src/lib/ui-locale");
    expect(activeUiLocale()).toBe("ko");
  });

  it("is English with no profile, an unknown language, a malformed profile, or on the server", async () => {
    const { activeUiLocale } = await import("../../../web/src/lib/ui-locale");
    expect(activeUiLocale()).toBe("en"); // no window
    stubBrowser();
    expect(activeUiLocale()).toBe("en");
    stubBrowser({ language: "pt" });
    expect(activeUiLocale()).toBe("en");
    stubBrowser("{not json");
    expect(activeUiLocale()).toBe("en");
  });

  it("ships exactly en, ko and zh", async () => {
    const { UI_LOCALES } = await import("../../../web/src/lib/ui-locale");
    expect([...UI_LOCALES]).toEqual(["en", "ko", "zh"]);
  });

  it("honours Simplified Chinese", async () => {
    stubBrowser({ language: "zh" });
    const { activeUiLocale } = await import("../../../web/src/lib/ui-locale");
    expect(activeUiLocale()).toBe("zh");
  });

  it.each([
    "ja",
    "es",
    "fr",
    "de",
  ])("reads a profile still holding the retired %s as English", async (language) => {
    stubBrowser({ language });
    const { activeUiLocale } = await import("../../../web/src/lib/ui-locale");
    expect(activeUiLocale()).toBe("en");
  });
});

describe("the playground link's language", () => {
  const load = () => import("../../../web/src/lib/ui-locale");

  it.each([
    ["/playground?lang=ko", "ko"],
    ["/playground/?utm_source=x&lang=zh&lp=%2Fzh%2F", "zh"],
    ["/playground?lang=en", "en"],
  ])("%s reads as %s", async (address, expected) => {
    const storage = stubBrowser(undefined, address);
    expect((await load()).activeUiLocale()).toBe(expected);
    expect(storage.getItem("klorn-profile")).toBeNull();
  });

  it.each([
    "/playground?lang=ja",
    "/playground?lang=KO",
    "/playground?lang=",
    "/playground?lang=%3Cscript%3E",
    "/login?lang=ko",
    "/playground/other?lang=ko",
  ])("%s stays English", async (address) => {
    stubBrowser(undefined, address);
    expect((await load()).activeUiLocale()).toBe("en");
  });

  it("never replaces a language already picked, English included", async () => {
    stubBrowser({ language: "en" }, "/playground?lang=ko");
    expect((await load()).activeUiLocale()).toBe("en");
  });

  it("applies when the stored profile holds no language it can read", async () => {
    stubBrowser("{not json", "/playground?lang=ko");
    expect((await load()).activeUiLocale()).toBe("ko");
  });

  it("is carried by the Korean and Chinese website pages, and not by the English ones", async () => {
    const { readFileSync } = await import("node:fs");
    const { UI_LOCALES } = await load();
    for (const language of UI_LOCALES) {
      for (const page of ["methodology", "pricing"]) {
        const dir = language === "en" ? page : `${language}/${page}`;
        const html = readFileSync(
          new URL(`../../../../website/${dir}/index.html`, import.meta.url),
          "utf8",
        );
        const links = html.match(/https:\/\/app\.klorn\.ai\/playground[^"]*/g);
        const query = language === "en" ? "" : `?lang=${language}`;
        expect(links, dir).toEqual([`https://app.klorn.ai/playground${query}`]);
      }
    }
  });
});

describe("savePickedLocale", () => {
  it("wins over the link and leaves the rest of the profile alone", async () => {
    const storage = stubBrowser({ timezone: "Asia/Seoul" }, "/playground?lang=ko");
    const { activeUiLocale, savePickedLocale } = await import("../../../web/src/lib/ui-locale");
    expect(savePickedLocale("zh")).toBe(true);
    expect(activeUiLocale()).toBe("zh");
    expect(JSON.parse(storage.getItem("klorn-profile") ?? "")).toEqual({
      timezone: "Asia/Seoul",
      language: "zh",
    });
  });

  it("replaces a malformed profile, and says so when storage is blocked", async () => {
    const storage = stubBrowser("{not json");
    const { savePickedLocale } = await import("../../../web/src/lib/ui-locale");
    expect(savePickedLocale("ko")).toBe(true);
    expect(storage.getItem("klorn-profile")).toBe('{"language":"ko"}');
    storage.setItem = () => {
      throw new Error("blocked");
    };
    expect(savePickedLocale("ko")).toBe(false);
  });
});

describe("apiFetch", () => {
  it("sends the UI locale as Accept-Language", async () => {
    stubBrowser({ language: "zh" });
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { apiFetch } = await import("../../../web/src/lib/api");
    await apiFetch("/api/inbox/firewall/");
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)["Accept-Language"]).toBe("zh");
  });

  it("sends English for a profile still holding a retired locale", async () => {
    stubBrowser({ language: "ja" });
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { apiFetch } = await import("../../../web/src/lib/api");
    await apiFetch("/api/inbox/firewall/");
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)["Accept-Language"]).toBe("en");
  });

  it("lets a caller override the header", async () => {
    stubBrowser({ language: "zh" });
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { apiFetch } = await import("../../../web/src/lib/api");
    await apiFetch("/api/x", { headers: { "Accept-Language": "ko" } });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)["Accept-Language"]).toBe("ko");
  });
});
