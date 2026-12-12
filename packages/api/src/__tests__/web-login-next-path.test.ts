// The sign-in page's `?next=`: after login/register the app navigates there,
// so anything a URL parser could read as another origin must fall back to the
// default. Run from the api suite because the web package has no unit-test
// runner (see web-auth-surfaces.test.ts).
import { describe, expect, it } from "vitest";
import { isMailOptionalPath } from "../../../web/src/lib/mail-optional";
import {
  loginNextPath,
  registerRedirectTarget,
  safeHttpsUrl,
  safeRelativePath,
} from "../../../web/src/lib/safe-path";
import {
  rememberSocialNext,
  SOCIAL_NEXT_MAX_AGE_MS,
  SOCIAL_NEXT_STORAGE_KEY,
  socialSignInDestination,
  takeSocialNext,
} from "../../../web/src/lib/social-sign-in";

describe("safeRelativePath", () => {
  it.each([
    ["backslash after the slash (read as //)", "/\\evil.com"],
    ["tab inside the slashes (stripped, rebuilding //)", "/\t/evil.com"],
    ["newline inside the slashes", "/\n/evil.com"],
    ["carriage return inside the slashes", "/\r/evil.com"],
    ["protocol-relative", "//evil.com"],
    ["absolute URL", "https://evil.com"],
    ["scheme without slashes", "javascript:alert(1)"],
    ["no leading slash", "evil.com"],
    ["empty", ""],
  ])("rejects %s", (_label, value) => {
    expect(safeRelativePath(value)).toBeNull();
  });

  it("rejects anything that is not a string", () => {
    expect(safeRelativePath(null)).toBeNull();
    expect(safeRelativePath(undefined)).toBeNull();
    expect(safeRelativePath(42)).toBeNull();
  });

  it("keeps same-origin paths with a query", () => {
    expect(safeRelativePath("/billing")).toBe("/billing");
    expect(safeRelativePath("/email/abc?x=1")).toBe("/email/abc?x=1");
    expect(safeRelativePath("/link/complete")).toBe("/link/complete");
  });
});

describe("loginNextPath", () => {
  it.each([
    "/\\evil.com",
    "/\t/evil.com",
    "/\n/evil.com",
    "//evil.com",
    "https://evil.com",
  ])("sends %j to the default instead of off-origin", (value) => {
    expect(loginNextPath(value)).toBe("/inbox");
  });

  it("never returns to the sign-in page itself", () => {
    expect(loginNextPath("/login")).toBe("/inbox");
    expect(loginNextPath("/login?x")).toBe("/inbox");
  });

  it("defaults to /inbox without a next", () => {
    expect(loginNextPath(null)).toBe("/inbox");
    expect(loginNextPath("")).toBe("/inbox");
  });

  it("passes a same-origin path through", () => {
    expect(loginNextPath("/billing")).toBe("/billing");
    expect(loginNextPath("/email/abc?x=1")).toBe("/email/abc?x=1");
    expect(loginNextPath("/link/complete")).toBe("/link/complete");
  });
});

describe("safeRelativePath: paths that normalise to another origin", () => {
  it.each([
    ["a dot segment before //", "/.//evil.com"],
    ["a double-dot segment before //", "/..//evil.com"],
    ["encoded dot segments before //", "/%2e%2e//evil.com"],
    ["mixed-case encoded dots", "/%2E%2e//evil.com"],
    ["a dot-dot climbing back to //", "/a/..//evil.com"],
    ["// inside the path", "/a//evil.com"],
    ["a lone dot-dot segment", "/a/../b"],
    ["a trailing dot segment", "/a/."],
    ["an encoded single dot segment", "/%2e/b"],
  ])("rejects %s", (_label, value) => {
    expect(safeRelativePath(value)).toBeNull();
    expect(loginNextPath(value)).toBe("/inbox");
  });

  it("keeps names that only start with a dot", () => {
    expect(safeRelativePath("/.well-known/x")).toBe("/.well-known/x");
    expect(safeRelativePath("/files/a..b")).toBe("/files/a..b");
  });

  it("allows the query characters browsers leave unencoded in location.search", () => {
    expect(safeRelativePath("/email?q=[a]|{b}^c")).toBe("/email?q=[a]|{b}^c");
  });

  it("does not let those characters into the path", () => {
    expect(safeRelativePath("/a[b]")).toBeNull();
    expect(safeRelativePath("/a|b")).toBeNull();
  });

  it("allows // and dots inside the query, which never change the origin", () => {
    expect(safeRelativePath("/link?u=https://x.example/a/../b")).toBe(
      "/link?u=https://x.example/a/../b",
    );
  });
});

describe("safeHttpsUrl", () => {
  it("accepts an absolute https URL", () => {
    expect(safeHttpsUrl("https://accounts.google.com/o/oauth2/v2/auth?x=1")).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth?x=1",
    );
  });

  it.each([
    "http://accounts.google.com/",
    "javascript:alert(1)",
    "data:text/html,hi",
    "//evil.com",
    "/relative",
    "https://user:pw@evil.com/",
    " https://accounts.google.com/",
    "",
  ])("rejects %j", (value) => {
    expect(safeHttpsUrl(value)).toBeNull();
  });

  it("rejects anything that is not a string", () => {
    expect(safeHttpsUrl(null)).toBeNull();
    expect(safeHttpsUrl(undefined)).toBeNull();
  });
});

describe("registerRedirectTarget (/early-access)", () => {
  it("carries a strict same-origin next to the sign-up tab", () => {
    expect(registerRedirectTarget("/briefing")).toBe("/login?mode=register&next=%2Fbriefing");
  });

  it.each([
    null,
    "",
    "https://evil.example",
    "//evil.com",
    "/\\evil.com",
    "/.//evil.com",
  ])("drops %j", (value) => {
    expect(registerRedirectTarget(value)).toBe("/login?mode=register");
  });

  it("never loops back to /early-access", () => {
    expect(registerRedirectTarget("/early-access?x=1")).toBe("/login?mode=register");
  });
});

// ---------------------------------------------------------------------------
// A Google / Naver / Apple sign-in leaves our origin, so /login's `?next=`
// cannot ride the URL. The login page keeps it in this tab's sessionStorage
// before the redirect; the callback reads it back once and decides where to
// land (lib/social-sign-in.ts).

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

const T0 = 1_700_000_000_000;

describe("isMailOptionalPath", () => {
  it.each([
    "/billing",
    "/billing?checkout=done",
    "/settings/account-billing",
    "/onboarding",
    "/usage",
    "/team-invite/abc",
  ])("lets %j open without a mailbox", (path) => {
    expect(isMailOptionalPath(path)).toBe(true);
  });

  it.each([
    "/email/abc",
    "/inbox",
    "/billingx",
    "/chat",
    "/",
  ])("gates %j behind a mailbox", (path) => {
    expect(isMailOptionalPath(path)).toBe(false);
  });
});

describe("socialSignInDestination", () => {
  const base = { next: null, mailConnected: false, home: "/inbox", resumeLink: false };

  it("keeps today's landing without a next", () => {
    expect(socialSignInDestination({ ...base, mailConnected: true })).toBe("/inbox");
    expect(socialSignInDestination({ ...base, mailConnected: true, home: "/today" })).toBe(
      "/today",
    );
    expect(socialSignInDestination(base)).toBe("/onboarding");
  });

  it("goes to /billing even before a mailbox is connected (pricing CTA, Mac Upgrade link)", () => {
    expect(socialSignInDestination({ ...base, next: "/billing" })).toBe("/billing");
    expect(socialSignInDestination({ ...base, next: "/billing?checkout=done" })).toBe(
      "/billing?checkout=done",
    );
    expect(socialSignInDestination({ ...base, next: "/settings/account-billing" })).toBe(
      "/settings/account-billing",
    );
  });

  it("keeps the onboarding redirect for a page that needs mail", () => {
    expect(socialSignInDestination({ ...base, next: "/email/abc" })).toBe("/onboarding");
  });

  it("goes to any safe next once mail is connected", () => {
    expect(socialSignInDestination({ ...base, mailConnected: true, next: "/email/abc?x=1" })).toBe(
      "/email/abc?x=1",
    );
    expect(socialSignInDestination({ ...base, mailConnected: true, next: "/billing" })).toBe(
      "/billing",
    );
  });

  it.each([
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "/.//evil.com",
    "javascript:alert(1)",
  ])("never leaves the origin for %j", (next) => {
    expect(socialSignInDestination({ ...base, mailConnected: true, next })).toBe("/inbox");
    expect(socialSignInDestination({ ...base, next })).toBe("/onboarding");
  });

  it("never loops back into the sign-in flow", () => {
    for (const next of [
      "/login",
      "/login?mode=register",
      "/auth/callback",
      "/auth/callback?code=x",
    ]) {
      expect(socialSignInDestination({ ...base, mailConnected: true, next })).toBe("/inbox");
    }
  });

  it("resumes a waiting account link first", () => {
    expect(socialSignInDestination({ ...base, resumeLink: true, next: "/billing" })).toBe(
      "/link/complete",
    );
    expect(
      socialSignInDestination({ ...base, resumeLink: true, mailConnected: true, next: "/billing" }),
    ).toBe("/link/complete");
  });
});

describe("rememberSocialNext / takeSocialNext", () => {
  it("carries a safe next once", () => {
    const storage = memoryStorage();
    rememberSocialNext(storage, "/billing", T0);
    expect(takeSocialNext(storage, T0 + 60_000)).toBe("/billing");
    expect(takeSocialNext(storage, T0 + 60_000)).toBeNull();
    expect(storage.map.size).toBe(0);
  });

  it("forgets an older next when a sign-in starts without one", () => {
    const storage = memoryStorage();
    rememberSocialNext(storage, "/billing", T0);
    rememberSocialNext(storage, null, T0);
    expect(takeSocialNext(storage, T0)).toBeNull();
  });

  it.each([
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "/login",
  ])("does not store %j", (next) => {
    const storage = memoryStorage();
    rememberSocialNext(storage, next, T0);
    expect(storage.map.size).toBe(0);
  });

  it("drops a next that is too old", () => {
    const storage = memoryStorage();
    rememberSocialNext(storage, "/billing", T0);
    expect(takeSocialNext(storage, T0 + SOCIAL_NEXT_MAX_AGE_MS + 1)).toBeNull();
    expect(storage.map.size).toBe(0);
  });

  it("re-validates what it reads back (a tampered value never navigates off-origin)", () => {
    const storage = memoryStorage({
      [SOCIAL_NEXT_STORAGE_KEY]: JSON.stringify({ p: "//evil.com", at: T0 }),
    });
    expect(takeSocialNext(storage, T0)).toBeNull();
    const garbage = memoryStorage({ [SOCIAL_NEXT_STORAGE_KEY]: "not json" });
    expect(takeSocialNext(garbage, T0)).toBeNull();
    const future = memoryStorage({
      [SOCIAL_NEXT_STORAGE_KEY]: JSON.stringify({ p: "/billing", at: T0 + 60_000 }),
    });
    expect(takeSocialNext(future, T0)).toBeNull();
  });

  it("survives missing or blocked storage", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => rememberSocialNext(null, "/billing", T0)).not.toThrow();
    expect(() => rememberSocialNext(blocked, "/billing", T0)).not.toThrow();
    expect(takeSocialNext(null, T0)).toBeNull();
    expect(takeSocialNext(blocked, T0)).toBeNull();
  });
});
