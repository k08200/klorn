/**
 * Settings → Integrations → Connected apps (step A7 PR 5): the pure rules in
 * packages/web/src/app/settings/_sections/connected-apps-model.ts. The list
 * says who can read the user's mail, so an answer it cannot read is an error,
 * never an empty list, and only a dark route hides the section.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  appActivityPath,
  CONNECTED_APPS_PATH,
  isConnectedAppsOff,
  parseConnectedApps,
  withoutApp,
} from "../../../web/src/app/settings/_sections/connected-apps-model";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";

const webSrc = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "web", "src");
const read = (path: string) => readFileSync(join(webSrc, path), "utf8");
const SECTION = "app/settings/_sections/connected-apps.tsx";

const APP = {
  id: "g-1",
  name: "Claude",
  permission: "read",
  connectedAt: "2026-12-02T00:00:00.000Z",
  lastUsedAt: null,
};

describe("parseConnectedApps", () => {
  it("reads what the API sends, and shows activity only with write tools on", () => {
    expect(parseConnectedApps({ apps: [APP] })).toEqual({ apps: [APP], showActivity: false });
    const used = { ...APP, permission: "read_write", lastUsedAt: "2026-12-02T01:00:00.000Z" };
    expect(parseConnectedApps({ apps: [used], writeToolsAvailable: true })).toEqual({
      apps: [used],
      showActivity: true,
    });
    expect(parseConnectedApps({ apps: [] })).toEqual({ apps: [], showActivity: false });
  });

  it("is null, never an empty list, for anything it cannot read", () => {
    for (const raw of [null, undefined, "", [], {}, { apps: null }, { apps: {} }, { keys: [] }]) {
      expect(parseConnectedApps(raw), JSON.stringify(raw)).toBeNull();
    }
    const broken: Record<string, unknown>[] = [
      { id: "" },
      { id: 1 },
      { name: "" },
      { permission: "admin" },
      { connectedAt: "yesterday" },
      { lastUsedAt: "never" },
      { lastUsedAt: undefined },
    ];
    for (const change of broken) {
      // One unreadable app hides nothing behind the readable ones.
      const raw = { apps: [APP, { ...APP, ...change }] };
      expect(parseConnectedApps(raw), JSON.stringify(change)).toBeNull();
    }
    expect(parseConnectedApps({ apps: [APP, null] })).toBeNull();
  });
});

describe("isConnectedAppsOff", () => {
  const failure = (status: number, body: string) => new Error(`API ${status}: ${body}`);
  const dark =
    '{"message":"Route GET:/api/mcp-oauth/grants not found","error":"Not Found","statusCode":404}';

  it("is true only for a dark route's answer: Fastify's own 404 for a missing route", () => {
    expect(isConnectedAppsOff(failure(404, dark))).toBe(true);
  });

  it.each([
    ["the API's own 404", failure(404, '{"error":"x","code":"APP_NOT_FOUND"}')],
    ["a 404 page from a proxy", failure(404, "<html>Not found</html>")],
    ["an empty 404", failure(404, "")],
    ["another JSON 404", failure(404, '{"error":"Not Found"}')],
    ["a server error", failure(500, dark)],
    ["a refused session", failure(401, "{}")],
    ["a network failure", new TypeError("Failed to fetch")],
    ["not an error", "API 404: {}"],
  ])("is false for %s", (_what, err) => {
    expect(isConnectedAppsOff(err)).toBe(false);
  });
});

describe("the rest of the model", () => {
  it("drops exactly the disconnected app, also when two share a name", () => {
    const other = { ...APP, id: "g-2" } as const;
    const view = parseConnectedApps({ apps: [APP, other] });
    expect(view && withoutApp(view, "g-1").apps).toEqual([other]);
    expect(view?.apps).toHaveLength(2);
  });

  it("asks for one app's activity by its escaped id", () => {
    expect(appActivityPath("g-1")).toBe("/api/mcp-oauth/grants/g-1/activity");
    expect(appActivityPath("a/b")).toBe("/api/mcp-oauth/grants/a%2Fb/activity");
  });
});

describe("the section", () => {
  it("calls a route the server registers", () => {
    const routes = readFileSync(join(webSrc, "../../api/src/register-api-routes.ts"), "utf8");
    expect(routes).toContain('register(mcpOAuthGrantRoutes, { prefix: "/api/mcp-oauth" })');
    expect(CONNECTED_APPS_PATH).toBe("/api/mcp-oauth/grants");
  });

  it("sits beside the API keys section, whose markup is pinned, not inside it", () => {
    const page = read("app/settings/_sections/integrations-section.tsx");
    expect(page).toContain("<ConnectedAppsPanel />");
    expect(read("components/api-keys-section.tsx")).not.toContain("ConnectedApps");
  });

  it("talks to the API like the rest of Settings, not through the consent page's host", () => {
    for (const file of [SECTION, "app/settings/_sections/connected-apps-model.ts"]) {
      expect(read(file)).not.toContain("NEXT_PUBLIC_MCP_OAUTH_API_URL");
    }
  });
});

describe("copy", () => {
  const used = () => {
    const literal = [SECTION].flatMap((file) =>
      [...read(file).matchAll(/"(settings\.connectedApps\.[A-Za-z.]+)"/g)].map((m) => m[1]),
    );
    return [...new Set(literal)];
  };

  it("uses only strings that exist, and leaves none unused", () => {
    const keys = used();
    expect(keys.length).toBeGreaterThan(8);
    for (const table of [en, ko, zh] as Record<string, string>[]) {
      const defined = Object.keys(table).filter((key) => key.startsWith("settings.connectedApps."));
      expect(defined.sort()).toEqual([...keys].sort());
    }
  });

  const tables = { en, ko, zh } as Record<string, Record<string, string>>;

  it("names each button with the text it shows (WCAG 2.5.3)", () => {
    for (const [lang, table] of Object.entries(tables)) {
      expect(table["settings.connectedApps.disconnectFor"], lang).toContain(
        table["settings.disconnect"],
      );
      expect(table["settings.connectedApps.activityFor"], lang).toContain(
        table["settings.apiKeys.activity.toggle"],
      );
    }
  });

  it("says which connection it means: one app can be connected more than once", () => {
    const keys = ["confirm.message", "disconnected", "error.disconnect", "disconnectFor"];
    for (const [lang, table] of Object.entries(tables)) {
      for (const key of keys) {
        const text = table[`settings.connectedApps.${key}`] ?? "";
        // t() fills in only the first of each placeholder.
        expect(text.split("{date}"), `${lang} ${key}`).toHaveLength(2);
        expect(text.split("{name}").length, `${lang} ${key}`).toBeLessThanOrEqual(2);
      }
    }
  });

  it("says what connects an app in the consent screen's own word", () => {
    for (const [lang, table] of Object.entries(tables)) {
      expect(table["settings.connectedApps.intro"], lang).toContain(table["mcpConsent.allow"]);
    }
  });

  it("never claims that disconnecting deletes what the app already read", () => {
    expect(en["settings.connectedApps.confirm.message"]).toContain("already read");
    expect(ko["settings.connectedApps.confirm.message"]).toContain("이미 읽은");
    expect(zh["settings.connectedApps.confirm.message"]).toContain("已经读取");
  });
});
