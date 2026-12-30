import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

vi.mock("../mail/email.js", () => ({
  sendVerificationEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthUrl: vi.fn(),
  getLoginAuthUrl: vi.fn(),
  getAuthedClient: vi.fn(),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
  registerGmailWatch: vi.fn(async () => ({ expiration: Date.now() + 86400000 })),
  stopGmailWatch: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../mail/email-sync.js", () => ({
  syncEmails: vi.fn(async () => ({ synced: 0, newCount: 0, source: "gmail" })),
}));
vi.mock("../google-oidc.js", () => ({
  verifyGoogleOidcToken: vi.fn(async () => null),
}));

vi.mock("../db.js", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({ id: "user-1", plan: "FREE", role: "USER" })),
      findFirst: vi.fn(async ({ where }: { where: { email: { equals: string } } }) => {
        if (where.email.equals === "known@example.com") return { id: "user-1" };
        return null;
      }),
    },
    userToken: { findFirst: vi.fn(async () => ({ userId: "user-1" })) },
    linkedInboxAccount: { findMany: vi.fn(async () => []) },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});

const TOKEN = signToken({ userId: "user-1", email: "t@e.com" });
const auth = () => ({ authorization: `Bearer ${TOKEN}` });

async function buildApp() {
  const { gmailPushRoutes } = await import("../routes/gmail-push.js");
  const app = Fastify();
  await app.register(gmailPushRoutes, { prefix: "/api/gmail" });
  return app;
}

describe("gmail-push routes", () => {
  afterEach(() => {
    delete process.env.GMAIL_PUSH_TOKEN;
    delete process.env.GMAIL_PUSH_OIDC_EMAIL;
    delete process.env.GMAIL_PUSH_OIDC_AUDIENCE;
  });

  describe("OIDC path (signature must be cryptographically verified)", () => {
    // OIDC auth is fail-closed: the audience must be configured (otherwise the
    // verifier would skip audience binding). Set it for the signature-path
    // tests; the dedicated test below covers the missing-audience rejection.
    beforeEach(() => {
      process.env.GMAIL_PUSH_OIDC_AUDIENCE = "https://klorn.example/api/gmail/push";
    });

    it("rejects when OIDC is configured but the audience env is missing (fail-closed)", async () => {
      delete process.env.GMAIL_PUSH_OIDC_AUDIENCE;
      process.env.GMAIL_PUSH_OIDC_EMAIL = "pubsub@proj.iam.gserviceaccount.com";
      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/gmail/push",
        headers: { authorization: "Bearer signed-by-google" },
        payload: { message: {} },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });
    // A structurally valid JWT whose claims would pass every decode-only check
    // (correct iss/email/exp) but which Google never signed. Before signature
    // verification existed, this token authorized real syncs.
    function forgedToken(email: string): string {
      const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString(
        "base64url",
      );
      const payload = Buffer.from(
        JSON.stringify({
          iss: "https://accounts.google.com",
          email,
          email_verified: true,
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      ).toString("base64url");
      return `${header}.${payload}.forged-signature`;
    }

    it("rejects a forged token that passes claim checks but fails signature verification", async () => {
      process.env.GMAIL_PUSH_OIDC_EMAIL = "pubsub@proj.iam.gserviceaccount.com";
      const { verifyGoogleOidcToken } = await import("../google-oidc.js");
      vi.mocked(verifyGoogleOidcToken).mockResolvedValueOnce(null);
      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/gmail/push",
        headers: { authorization: `Bearer ${forgedToken("pubsub@proj.iam.gserviceaccount.com")}` },
        payload: { message: {} },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it("accepts a verified token whose email matches GMAIL_PUSH_OIDC_EMAIL", async () => {
      process.env.GMAIL_PUSH_OIDC_EMAIL = "pubsub@proj.iam.gserviceaccount.com";
      const { verifyGoogleOidcToken } = await import("../google-oidc.js");
      vi.mocked(verifyGoogleOidcToken).mockResolvedValueOnce({
        email: "pubsub@proj.iam.gserviceaccount.com",
        email_verified: true,
        iss: "https://accounts.google.com",
      });
      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/gmail/push",
        headers: { authorization: "Bearer signed-by-google" },
        payload: { message: {} },
      });
      expect(res.statusCode).toBe(204);
      await app.close();
    });

    it("rejects a verified token whose email does not match", async () => {
      process.env.GMAIL_PUSH_OIDC_EMAIL = "pubsub@proj.iam.gserviceaccount.com";
      const { verifyGoogleOidcToken } = await import("../google-oidc.js");
      vi.mocked(verifyGoogleOidcToken).mockResolvedValueOnce({
        email: "attacker@evil.example",
        email_verified: true,
        iss: "https://accounts.google.com",
      });
      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/gmail/push",
        headers: { authorization: "Bearer signed-by-google" },
        payload: { message: {} },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it("rejects a verified token without email_verified", async () => {
      process.env.GMAIL_PUSH_OIDC_EMAIL = "pubsub@proj.iam.gserviceaccount.com";
      const { verifyGoogleOidcToken } = await import("../google-oidc.js");
      vi.mocked(verifyGoogleOidcToken).mockResolvedValueOnce({
        email: "pubsub@proj.iam.gserviceaccount.com",
        email_verified: false,
        iss: "https://accounts.google.com",
      });
      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/gmail/push",
        headers: { authorization: "Bearer signed-by-google" },
        payload: { message: {} },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });
  });

  it("returns 503 when push not configured", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/gmail/push" });
    expect(res.statusCode).toBe(503);
    await app.close();
  });

  it("returns 401 for missing push token", async () => {
    process.env.GMAIL_PUSH_TOKEN = "secret";
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/gmail/push",
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("returns 401 for invalid push token", async () => {
    process.env.GMAIL_PUSH_TOKEN = "secret";
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/gmail/push",
      headers: { authorization: "Bearer wrong" },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("rejects token passed via query string (must be header)", async () => {
    process.env.GMAIL_PUSH_TOKEN = "secret";
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/gmail/push?token=secret",
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("returns 204 for empty message data", async () => {
    process.env.GMAIL_PUSH_TOKEN = "secret";
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/gmail/push",
      headers: { authorization: "Bearer secret" },
      payload: { message: {} },
    });
    expect(res.statusCode).toBe(204);
    await app.close();
  });

  it("returns 204 for known user push notification", async () => {
    process.env.GMAIL_PUSH_TOKEN = "secret";
    const app = await buildApp();
    const payload = { emailAddress: "known@example.com", historyId: "12345" };
    const data = Buffer.from(JSON.stringify(payload)).toString("base64");
    const res = await app.inject({
      method: "POST",
      url: "/api/gmail/push",
      headers: { authorization: "Bearer secret" },
      payload: { message: { data } },
    });
    expect(res.statusCode).toBe(204);
    await app.close();
  });

  it("returns 204 for unknown user (drain subscription)", async () => {
    process.env.GMAIL_PUSH_TOKEN = "secret";
    const app = await buildApp();
    const payload = { emailAddress: "unknown@example.com", historyId: "12345" };
    const data = Buffer.from(JSON.stringify(payload)).toString("base64");
    const res = await app.inject({
      method: "POST",
      url: "/api/gmail/push",
      headers: { authorization: "Bearer secret" },
      payload: { message: { data } },
    });
    expect(res.statusCode).toBe(204);
    await app.close();
  });

  it("logs the drained address as a keyed tag, never the address", async () => {
    const { addressLogTag } = await import("../security/address-log-tag.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      process.env.GMAIL_PUSH_TOKEN = "secret";
      const app = await buildApp();
      const payload = { emailAddress: "Drained.Person@example.com", historyId: "12345" };
      const data = Buffer.from(JSON.stringify(payload)).toString("base64");
      const res = await app.inject({
        method: "POST",
        url: "/api/gmail/push",
        headers: { authorization: "Bearer secret" },
        payload: { message: { data } },
      });
      expect(res.statusCode).toBe(204);
      await app.close();

      const lines = warn.mock.calls.map((args) => args.map(String).join(" "));
      const drained = lines.filter((line) => line.includes("[GMAIL-PUSH] no user/linked inbox"));
      expect(drained).toHaveLength(1);
      expect(drained[0]).toContain(addressLogTag("drained.person@example.com"));
      for (const line of lines) expect(line.toLowerCase()).not.toContain("drained.person");
    } finally {
      warn.mockRestore();
    }
  });

  it("enables gmail watch (authenticated)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/gmail/watch/enable",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("disables gmail watch (authenticated)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/gmail/watch/disable",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});

describe("gmail-push sync single flight", () => {
  afterEach(() => {
    delete process.env.GMAIL_PUSH_TOKEN;
  });

  it("does not start a second sync while that inbox is syncing, and re-runs once after", async () => {
    process.env.GMAIL_PUSH_TOKEN = "secret";
    const { prisma } = await import("../db.js");
    const { syncEmails } = await import("../mail/email-sync.js");
    vi.mocked(prisma.user.findFirst).mockResolvedValue({ id: "user-flight" } as never);
    let release: () => void = () => {};
    const firstSync = new Promise<void>((r) => {
      release = r;
    });
    const sync = vi.mocked(syncEmails);
    sync.mockClear();
    sync.mockImplementation(async () => {
      if (sync.mock.calls.length === 1) await firstSync;
      return { synced: 0, newCount: 0, source: "gmail" } as never;
    });

    const app = await buildApp();
    const data = Buffer.from(
      JSON.stringify({ emailAddress: "flight@example.com", historyId: "1" }),
    ).toString("base64");
    const push = () =>
      app.inject({
        method: "POST",
        url: "/api/gmail/push",
        headers: { authorization: "Bearer secret" },
        payload: { message: { data } },
      });

    for (let i = 0; i < 3; i++) expect((await push()).statusCode).toBe(204);
    expect(sync).toHaveBeenCalledTimes(1);

    release();
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(sync).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("a process that is not live asks Google to send the notice again", async () => {
    process.env.GMAIL_PUSH_TOKEN = "t";
    const { _resetRoleForTests, manageRole, setRole } = await import("../handover/role.js");
    const { syncEmails } = await import("../mail/email-sync.js");
    const data = Buffer.from(
      JSON.stringify({ emailAddress: "known@example.com", historyId: "1" }),
    ).toString("base64");
    const app = await buildApp();
    const push = () =>
      app.inject({
        method: "POST",
        url: "/api/gmail/push",
        headers: { authorization: "Bearer t" },
        payload: { message: { data, messageId: "m" } },
      });
    try {
      vi.mocked(syncEmails).mockClear();
      manageRole("standby");
      expect((await push()).statusCode).toBe(503);
      expect(syncEmails).not.toHaveBeenCalled();
      setRole("live");
      expect((await push()).statusCode).toBe(204);
      await vi.waitFor(() => expect(syncEmails).toHaveBeenCalled());
    } finally {
      _resetRoleForTests();
      await app.close();
    }
  });
});
