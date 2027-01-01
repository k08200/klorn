import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

vi.mock("../mail/email.js", () => ({
  sendVerificationEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
// The IMAP poll behind POST /sync has its own suite (imap-poll-now.test.ts).
vi.mock("../mail/imap-poll-now.js", () => ({
  pollImapMailboxesNow: vi.fn(async () => ({ mailboxes: 0, inserted: 0, failure: null })),
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthUrl: vi.fn(),
  getLoginAuthUrl: vi.fn(),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
  getAuthedClient: vi.fn(async () => null),
  createEmailDraft: vi.fn(async () => ({ success: true, draftId: "draft-1" })),
  sendEmail: vi.fn(async () => ({ success: true })),
  toggleReadGmail: vi.fn(async () => {}),
  toggleStarGmail: vi.fn(async () => {}),
  trashEmail: vi.fn(async () => ({ success: true })),
  archiveEmail: vi.fn(async () => ({ success: true })),
  unarchiveEmail: vi.fn(async () => ({ success: true })),
  untrashEmail: vi.fn(async () => ({ success: true })),
}));
vi.mock("../mail/email-sync.js", () => ({
  syncEmails: vi.fn(async () => ({ synced: 0, newCount: 0, source: "gmail" })),
  syncEmailByGmailId: vi.fn(async () => ({
    synced: 1,
    newCount: 1,
    emailId: "email-1",
    source: "gmail",
  })),
  reconcileEmails: vi.fn(async () => ({ removed: 0, updated: 0 })),
  syncLinkedInboxesForUser: vi.fn(async () => ({ newCount: 0 })),
  summarizeUnsummarizedEmails: vi.fn(async () => 0),
  generateSmartReply: vi.fn(async () => "Reply"),
  classifyPriorityDetailed: vi.fn((from: string, subject: string, labels: string[] = []) => ({
    priority: from.includes("newsletter") ? "LOW" : "NORMAL",
    reason: labels.length > 0 ? "test_labels" : "test_default",
    signals: [subject],
  })),
  checkAutoReplyRules: vi.fn(async () => null),
  getEmailThreads: vi.fn(async () => ({ threads: [], total: 0 })),
}));
vi.mock("../notify/push.js", () => ({ sendPushNotification: vi.fn() }));
vi.mock("../mail/meeting-context.js", () => ({
  getMeetingContext: vi.fn(async () => null),
}));
vi.mock("../user-timezone.js", () => ({
  getUserTimeZone: vi.fn(async () => "Asia/Seoul"),
}));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));

vi.mock("../db.js", () => {
  const prisma = {
    userToken: { findFirst: vi.fn(async () => null) },
    emailMessage: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      groupBy: vi.fn(async () => []),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    feedbackEvent: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "reply-fb-1",
        ...data,
        createdAt: new Date("2026-05-03T00:00:00.000Z"),
      })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    emailRule: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({ id: "r1", name: "Rule", conditions: "{}" })),
      findFirst: vi.fn(async () => null),
    },
    emailLabelFeedback: {
      findMany: vi.fn(async () => []),
    },
    contact: { findFirst: vi.fn(async () => null) },
    task: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "task-new",
        status: "TODO",
        ...data,
      })),
    },
    attentionItem: { upsert: vi.fn(async () => ({})) },
    linkedInboxAccount: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
    user: {
      findUnique: vi.fn(async () => ({ id: "user-1", plan: "FREE", role: "USER" })),
      update: vi.fn(async () => ({})),
    },
    senderLabel: {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    sentMessage: {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({})),
    },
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
  const { emailRoutes } = await import("../routes/email.js");
  const app = Fastify();
  await app.register(emailRoutes, { prefix: "/api/email" });
  return app;
}

describe("email routes (demo mode)", () => {
  it("answers an honest empty inbox, flagged needsConnection, when no mail source is connected", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email", headers: auth() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.source).toBe("demo");
    expect(body.needsConnection).toBe(true);
    expect(body.emails).toEqual([]);
    expect(body.total).toBe(0);
    expect(JSON.stringify(body)).not.toContain("investor@vc.com");
    await app.close();
  });

  it("serves the real DB inbox to an IMAP-only (iCloud / Naver) user with no Google token", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.linkedInboxAccount.findFirst).mockResolvedValueOnce({
      id: "li-icloud",
    } as never);
    const rows = [
      {
        id: "imap-1",
        gmailId: "icloud:42",
        threadId: null,
        linkedInboxAccountId: "li-icloud",
        from: "Friend <friend@icloud.com>",
        to: "me@icloud.com",
        subject: "Dinner Friday?",
        snippet: "Are you free",
        body: "Are you free",
        receivedAt: new Date("2026-10-15T01:00:00.000Z"),
        labels: [],
        isRead: false,
        isStarred: false,
        priority: "NORMAL",
        category: null,
        summary: null,
        keyPoints: null,
        actionItems: null,
        sentiment: null,
        needsReply: false,
      },
    ];
    // Which mails, then their rows.
    vi.mocked(prisma.emailMessage.findMany)
      .mockResolvedValueOnce(rows as never)
      .mockResolvedValueOnce(rows as never);
    vi.mocked(prisma.emailMessage.count).mockResolvedValueOnce(1);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email", headers: auth() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.source).toBe("gmail");
    expect(body.needsConnection).toBeUndefined();
    expect(body.emails.map((e: { id: string }) => e.id)).toEqual(["imap-1"]);
    expect(body.emails[0].linkedInboxAccountId).toBe("li-icloud");
    expect(prisma.emailMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: "user-1" }) }),
    );
    await app.close();
  });

  it("marks list mail `unsubscribable` only while the unsubscribe actions are open (MAIL_CLEANUP + LIST_UNSUBSCRIBE)", async () => {
    const { prisma } = await import("../db.js");
    const rows = [
      {
        id: "list-1",
        gmailId: "icloud:43",
        threadId: null,
        linkedInboxAccountId: "li-icloud",
        from: "Shop <news@shop.example>",
        to: "me@icloud.com",
        subject: "Deals",
        snippet: null,
        body: "",
        receivedAt: new Date("2026-10-15T01:00:00.000Z"),
        labels: [],
        isRead: false,
        isStarred: false,
        priority: "NORMAL",
        category: null,
        summary: null,
        keyPoints: null,
        actionItems: null,
        sentiment: null,
        needsReply: false,
        listUnsubscribeUrl: "https://shop.example/u",
        listUnsubscribeMailto: null,
      },
      {
        id: "plain-1",
        gmailId: "icloud:44",
        threadId: null,
        linkedInboxAccountId: "li-icloud",
        from: "Friend <friend@icloud.com>",
        to: "me@icloud.com",
        subject: "Dinner",
        snippet: null,
        body: "",
        receivedAt: new Date("2026-10-15T00:00:00.000Z"),
        labels: [],
        isRead: false,
        isStarred: false,
        priority: "NORMAL",
        category: null,
        summary: null,
        keyPoints: null,
        actionItems: null,
        sentiment: null,
        needsReply: false,
        listUnsubscribeUrl: null,
        listUnsubscribeMailto: null,
      },
    ];
    const list = async () => {
      vi.mocked(prisma.linkedInboxAccount.findFirst).mockResolvedValueOnce({
        id: "li-icloud",
      } as never);
      vi.mocked(prisma.emailMessage.findMany)
        .mockResolvedValueOnce(rows as never)
        .mockResolvedValueOnce(rows as never);
      vi.mocked(prisma.emailMessage.count).mockResolvedValueOnce(2);
      const app = await buildApp();
      const res = await app.inject({ method: "GET", url: "/api/email", headers: auth() });
      await app.close();
      return res.json().emails as Array<Record<string, unknown>>;
    };

    // Off: the rows are exactly today's (no new key at all).
    for (const email of await list()) expect(email).not.toHaveProperty("unsubscribable");

    vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "true");
    try {
      const on = await list();
      expect(on.map((email) => [email.id, email.unsubscribable])).toEqual([
        ["list-1", true],
        ["plain-1", false],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("returns demo email by id", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/demo-1", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe("demo-1");
    await app.close();
  });

  it("filters synced emails by canonical needsReply", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce({
      id: "token-1",
      userId: "user-1",
      provider: "google",
      accessToken: "token",
      refreshToken: null,
      expiresAt: null,
      gmailWatchHistoryId: null,
      gmailWatchExpiresAt: null,
      createdAt: new Date("2026-05-03T00:00:00.000Z"),
      updatedAt: new Date("2026-05-03T00:00:00.000Z"),
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email?filter=reply-needed",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(prisma.emailMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "user-1", needsReply: true }),
      }),
    );
    await app.close();
  });

  it("scopes the list to the primary inbox when inbox=primary", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce({
      id: "token-1",
      userId: "user-1",
      provider: "google",
      accessToken: "token",
      refreshToken: null,
      expiresAt: null,
      gmailWatchHistoryId: null,
      gmailWatchExpiresAt: null,
      createdAt: new Date("2026-05-03T00:00:00.000Z"),
      updatedAt: new Date("2026-05-03T00:00:00.000Z"),
    });
    vi.mocked(prisma.emailMessage.findMany).mockClear();

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email?inbox=primary",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(prisma.emailMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "user-1", linkedInboxAccountId: null }),
      }),
    );
    await app.close();
  });

  it("scopes the list to a linked inbox id (userId still enforced = IDOR-safe)", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce({
      id: "token-1",
      userId: "user-1",
      provider: "google",
      accessToken: "token",
      refreshToken: null,
      expiresAt: null,
      gmailWatchHistoryId: null,
      gmailWatchExpiresAt: null,
      createdAt: new Date("2026-05-03T00:00:00.000Z"),
      updatedAt: new Date("2026-05-03T00:00:00.000Z"),
    });
    vi.mocked(prisma.emailMessage.findMany).mockClear();

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email?inbox=linked-42",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(prisma.emailMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "user-1", linkedInboxAccountId: "linked-42" }),
      }),
    );
    await app.close();
  });

  it("GET /inboxes returns the primary account plus linked inboxes (no hardcoding)", async () => {
    const { prisma } = await import("../db.js");
    // The email routes run requireAppAccess (a preHandler that also reads the
    // user) before the handler, so seed two lookups: both return the primary
    // with its email + an entitled plan.
    const primaryUser = {
      id: "user-1",
      email: "primary@example.com",
      plan: "PRO",
      role: "USER",
    } as never;
    vi.mocked(prisma.user.findUnique)
      .mockResolvedValueOnce(primaryUser)
      .mockResolvedValueOnce(primaryUser);
    vi.mocked(prisma.linkedInboxAccount.findMany).mockResolvedValueOnce([
      { id: "linked-1", email: "second@school.edu", needsReconnect: false, provider: "GOOGLE" },
    ] as never);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/inboxes",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      inboxes: [
        {
          id: null,
          email: "primary@example.com",
          kind: "primary",
          purpose: null,
          needsReconnect: false,
          canSend: false,
          provider: "GOOGLE",
          label: null,
          lastSyncedAt: null,
        },
        {
          id: "linked-1",
          email: "second@school.edu",
          kind: "linked",
          purpose: null,
          needsReconnect: false,
          canSend: true,
          provider: "GOOGLE",
          label: null,
          lastSyncedAt: null,
        },
      ],
      companyDomains: [],
      priorities: null,
    });
    // Self-scoped: linked lookup keyed by the caller's userId. Flag off →
    // the historical GOOGLE-only selector.
    expect(prisma.linkedInboxAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", provider: "GOOGLE" } }),
    );
    await app.close();
  });

  it("GET /inboxes hides a linked row that mirrors the primary address", async () => {
    const { prisma } = await import("../db.js");
    const primaryUser = {
      id: "user-1",
      email: "Primary@Example.com",
      plan: "PRO",
      role: "USER",
    } as never;
    vi.mocked(prisma.user.findUnique)
      .mockResolvedValueOnce(primaryUser)
      .mockResolvedValueOnce(primaryUser);
    // Pre-guard data: the user OAuth-linked their own primary account. The
    // selector must not show the same mailbox twice.
    vi.mocked(prisma.linkedInboxAccount.findMany).mockResolvedValueOnce([
      { id: "dup", email: "primary@example.com", needsReconnect: false, provider: "GOOGLE" },
      { id: "ok", email: "second@school.edu", needsReconnect: false, provider: "GOOGLE" },
    ] as never);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/inboxes",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    const emails = res.json().inboxes.map((i: { email: string }) => i.email.toLowerCase());
    expect(emails).toEqual(["primary@example.com", "second@school.edu"]);
    await app.close();
  });

  it("GET /inboxes reports a REAL primary needsReconnect when the token was invalidated", async () => {
    const { prisma } = await import("../db.js");
    // invalidateGoogleToken keeps the row but empties the refresh token —
    // the previously hardcoded `false` here hid a dead primary from every
    // client that renders this field (2026-08-07 desktop diagnosis).
    vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce({
      refreshToken: null,
    } as never);
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/inboxes",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().inboxes[0]).toMatchObject({ kind: "primary", needsReconnect: true });
    await app.close();
  });

  it("GET /inboxes says which account can send; one never connected is not 'reconnect'", async () => {
    process.env.PROVIDER_INBOX_SELECTOR_ENABLED = "true";
    process.env.IMAP_SEND_ENABLED = "true";
    try {
      const { prisma } = await import("../db.js");
      const linked = (id: string, provider: string) => ({
        id,
        email: `${id}@example.com`,
        needsReconnect: false,
        provider,
      });
      const app = await buildApp();
      const read = async () =>
        (await app.inject({ method: "GET", url: "/api/email/inboxes", headers: auth() })).json()
          .inboxes as { kind: string; needsReconnect: boolean; canSend: boolean }[];

      vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce(null as never);
      vi.mocked(prisma.linkedInboxAccount.findMany).mockResolvedValueOnce([
        linked("naver", "NAVER"),
        linked("outlook", "OUTLOOK"),
        linked("other", "IMAP"),
      ] as never);
      const without = await read();
      expect(without.map((i) => i.canSend)).toEqual([false, true, true, false]);
      expect(without[0]).toMatchObject({ kind: "primary", needsReconnect: false });

      // A connection that ran out is still an account: it says "reconnect", not "none".
      for (const refreshToken of ["x", null]) {
        vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce({ refreshToken } as never);
        vi.mocked(prisma.linkedInboxAccount.findMany).mockResolvedValueOnce([] as never);
        expect((await read())[0]).toMatchObject({ canSend: true, needsReconnect: !refreshToken });
      }
      await app.close();
    } finally {
      delete process.env.PROVIDER_INBOX_SELECTOR_ENABLED;
      delete process.env.IMAP_SEND_ENABLED;
    }
  });

  it("GET /inboxes carries the declared company domains", async () => {
    const { prisma } = await import("../db.js");
    const owner = {
      id: "user-1",
      email: "primary@example.com",
      plan: "PRO",
      role: "USER",
      companyDomains: ["acme.com"],
    } as never;
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(owner).mockResolvedValueOnce(owner);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/inboxes", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().companyDomains).toEqual(["acme.com"]);
    await app.close();
  });

  it("PATCH /inboxes/company-domains stores canonical hostnames and echoes them", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.user.update).mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/email/inboxes/company-domains",
      headers: auth(),
      payload: { domains: [" Acme.com", "acme.com", "*.acme.io"] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, companyDomains: ["acme.com", "acme.io"] });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { companyDomains: ["acme.com", "acme.io"] },
    });
    await app.close();
  });

  it("PATCH /inboxes/company-domains refuses a public provider / non-domain and stores nothing", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.user.update).mockClear();
    const app = await buildApp();
    const bad = await app.inject({
      method: "PATCH",
      url: "/api/email/inboxes/company-domains",
      headers: auth(),
      payload: { domains: ["acme.com", "Gmail.com"] },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain("gmail.com is a public mail provider");
    const garbage = await app.inject({
      method: "PATCH",
      url: "/api/email/inboxes/company-domains",
      headers: auth(),
      payload: { domains: "acme.com" },
    });
    expect(garbage.statusCode).toBe(400);
    expect(prisma.user.update).not.toHaveBeenCalled();
    await app.close();
  });

  it("PATCH /inboxes/priorities stores the user's words collapsed; GET echoes them", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.user.update).mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/email/inboxes/priorities",
      headers: auth(),
      payload: { text: "  investor mail\n first " },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, priorities: "investor mail first" });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { triagePriorities: "investor mail first" },
    });
    const owner = {
      id: "user-1",
      email: "primary@example.com",
      plan: "PRO",
      role: "USER",
      triagePriorities: "investor mail first",
    } as never;
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(owner).mockResolvedValueOnce(owner);
    const get = await app.inject({ method: "GET", url: "/api/email/inboxes", headers: auth() });
    expect(get.json().priorities).toBe("investor mail first");
    await app.close();
  });

  it("PATCH /inboxes/priorities refuses over-cap text and stores nothing; null clears", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.user.update).mockClear();
    const app = await buildApp();
    const long = await app.inject({
      method: "PATCH",
      url: "/api/email/inboxes/priorities",
      headers: auth(),
      payload: { text: "x".repeat(501) },
    });
    expect(long.statusCode).toBe(400);
    expect(prisma.user.update).not.toHaveBeenCalled();
    const clear = await app.inject({
      method: "PATCH",
      url: "/api/email/inboxes/priorities",
      headers: auth(),
      payload: { text: null },
    });
    expect(clear.statusCode).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { triagePriorities: null },
    });
    await app.close();
  });

  it("GET /waiting-on lists my unanswered threads, oldest first, with the applied floor", async () => {
    const { prisma } = await import("../db.js");
    const day = 86_400_000;
    vi.mocked(prisma.sentMessage.findMany).mockResolvedValueOnce([
      {
        gmailId: "s1",
        threadId: "t1",
        to: "a@x.com",
        subject: "A",
        sentAt: new Date(Date.now() - 3 * day),
        inbox: "primary",
      },
      {
        gmailId: "s2",
        threadId: "t2",
        to: "b@x.com",
        subject: "B",
        sentAt: new Date(Date.now() - 5 * day),
        inbox: "primary",
      },
    ] as never);
    // t2 was answered yesterday; t1 was not.
    vi.mocked(prisma.emailMessage.findMany).mockResolvedValueOnce([
      { threadId: "t2", receivedAt: new Date(Date.now() - day), from: "b@x.com" },
    ] as never);
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/waiting-on?days=2",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().minDays).toBe(2);
    expect(
      res
        .json()
        .items.map((i: { threadId: string; daysWaiting: number }) => [i.threadId, i.daysWaiting]),
    ).toEqual([["t1", 3]]);
    // The web shows its reminder button only on a server that says so.
    expect(res.json().items[0].canRemind).toBe(true);
    // Garbage days falls back to the default floor, never a 400.
    vi.mocked(prisma.sentMessage.findMany).mockResolvedValueOnce([] as never);
    const bad = await app.inject({
      method: "GET",
      url: "/api/email/waiting-on?days=abc",
      headers: auth(),
    });
    expect(bad.statusCode).toBe(200);
    expect(bad.json()).toEqual({ items: [], minDays: 2 });
    await app.close();
  });

  it("PUT /sender-labels stores the user's correction, canonicalized", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.senderLabel.upsert).mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/api/email/sender-labels",
      headers: auth(),
      payload: { scope: "sender", value: "Sarah Kim <Sarah@Acme.com>", category: "customer" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      success: true,
      label: { scope: "sender", value: "sarah@acme.com", category: "customer" },
    });
    expect(prisma.senderLabel.upsert).toHaveBeenCalledWith({
      where: { userId_scope_value: { userId: "user-1", scope: "sender", value: "sarah@acme.com" } },
      create: { userId: "user-1", scope: "sender", value: "sarah@acme.com", category: "customer" },
      update: { category: "customer" },
    });
    await app.close();
  });

  it("PUT /sender-labels refuses a public-provider domain and an unknown category", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.senderLabel.upsert).mockClear();
    const app = await buildApp();
    const pub = await app.inject({
      method: "PUT",
      url: "/api/email/sender-labels",
      headers: auth(),
      payload: { scope: "domain", value: "gmail.com", category: "customer" },
    });
    expect(pub.statusCode).toBe(400);
    expect(pub.json().error).toContain("public mail provider");
    const cat = await app.inject({
      method: "PUT",
      url: "/api/email/sender-labels",
      headers: auth(),
      payload: { scope: "sender", value: "a@b.com", category: "vip" },
    });
    expect(cat.statusCode).toBe(400);
    expect(prisma.senderLabel.upsert).not.toHaveBeenCalled();
    await app.close();
  });

  it("DELETE /sender-labels forgets one correction; a miss is 404", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.senderLabel.deleteMany).mockResolvedValueOnce({ count: 1 } as never);
    const app = await buildApp();
    const ok = await app.inject({
      method: "DELETE",
      url: "/api/email/sender-labels?scope=domain&value=Acme.io",
      headers: auth(),
    });
    expect(ok.statusCode).toBe(200);
    expect(prisma.senderLabel.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", scope: "domain", value: "acme.io" },
    });
    vi.mocked(prisma.senderLabel.deleteMany).mockResolvedValueOnce({ count: 0 } as never);
    const miss = await app.inject({
      method: "DELETE",
      url: "/api/email/sender-labels?scope=sender&value=nobody@acme.io",
      headers: auth(),
    });
    expect(miss.statusCode).toBe(404);
    await app.close();
  });

  it("GET /inboxes includes non-Google inboxes with their provider when the selector flag is on", async () => {
    process.env.PROVIDER_INBOX_SELECTOR_ENABLED = "true";
    try {
      const { prisma } = await import("../db.js");
      const primaryUser = {
        id: "user-1",
        email: "primary@example.com",
        plan: "PRO",
        role: "USER",
      } as never;
      vi.mocked(prisma.user.findUnique)
        .mockResolvedValueOnce(primaryUser)
        .mockResolvedValueOnce(primaryUser);
      vi.mocked(prisma.linkedInboxAccount.findMany).mockResolvedValueOnce([
        { id: "linked-1", email: "second@school.edu", needsReconnect: false, provider: "GOOGLE" },
        { id: "linked-2", email: "me@naver.com", needsReconnect: false, provider: "NAVER" },
      ] as never);

      const app = await buildApp();
      const res = await app.inject({
        method: "GET",
        url: "/api/email/inboxes",
        headers: auth(),
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().inboxes).toEqual([
        {
          id: null,
          email: "primary@example.com",
          kind: "primary",
          purpose: null,
          needsReconnect: false,
          canSend: false,
          provider: "GOOGLE",
          label: null,
          lastSyncedAt: null,
        },
        {
          id: "linked-1",
          email: "second@school.edu",
          kind: "linked",
          purpose: null,
          needsReconnect: false,
          canSend: true,
          provider: "GOOGLE",
          label: null,
          lastSyncedAt: null,
        },
        {
          id: "linked-2",
          email: "me@naver.com",
          kind: "linked",
          purpose: null,
          needsReconnect: false,
          canSend: false,
          provider: "NAVER",
          label: null,
          lastSyncedAt: null,
        },
      ]);
      // Flag on → every connected mailbox joins the selector, except the Klorn
      // address (E1a): no client handles it yet (unlink, From, titles), so it
      // stays out until E3 adds that.
      expect(prisma.linkedInboxAccount.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: "user-1", provider: { not: "KLORN" } } }),
      );
      await app.close();
    } finally {
      delete process.env.PROVIDER_INBOX_SELECTOR_ENABLED;
    }
  });

  it("force-sync returns immediately and runs reconcile in the background", async () => {
    const emailSync = await import("../mail/email-sync.js");
    const app = await buildApp();
    vi.mocked(emailSync.reconcileEmails).mockClear();
    // A reconcile that never resolves. The route attaches its .catch
    // synchronously, so this produces no unhandled rejection; and if /sync still
    // awaited reconcile, this request would hang until the 60s test timeout.
    // It must not — the response depends only on syncEmails.
    vi.mocked(emailSync.reconcileEmails).mockReturnValueOnce(new Promise<never>(() => {}));

    const res = await app.inject({
      method: "POST",
      url: "/api/email/sync",
      headers: auth(),
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ synced: 0, newCount: 0, source: "gmail" });
    // Reconcile output is no longer part of the sync response contract.
    expect(body).not.toHaveProperty("removed");
    expect(body).not.toHaveProperty("updated");
    // ...but reconcile is still kicked off (fire-and-forget cleanup).
    expect(emailSync.reconcileEmails).toHaveBeenCalledWith("user-1");
    await app.close();
  });

  it("counts new IMAP mail in the answer, and polls no mailbox for an ad-hoc search", async () => {
    const poll = vi.mocked((await import("../mail/imap-poll-now.js")).pollImapMailboxesNow);
    const app = await buildApp();
    const sync = (payload: object) =>
      app.inject({ method: "POST", url: "/api/email/sync", headers: auth(), payload });
    poll.mockClear();
    poll.mockResolvedValueOnce({ mailboxes: 0, inserted: 2, failure: null });
    expect((await sync({})).json()).toMatchObject({ newCount: 2, source: "gmail" });
    expect(poll).toHaveBeenCalledWith("user-1");
    poll.mockClear();
    await sync({ query: "from:sam" });
    expect(poll).not.toHaveBeenCalled();
    await app.close();
  });

  it("answers a failed sync with a code and its fixed sentence, never the provider's text", async () => {
    const emailSync = await import("../mail/email-sync.js");
    const app = await buildApp();
    vi.mocked(emailSync.syncEmails).mockRejectedValueOnce(
      Object.assign(new Error("CANARY-sync quoted mail body"), {
        name: "GaxiosError",
        response: { status: 503, data: { error: { message: "CANARY-sync" } } },
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/email/sync",
      headers: auth(),
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("CANARY");
    expect(res.json()).toEqual({
      error: "Gmail is unavailable right now. Try again shortly.",
      code: "PROVIDER_UNAVAILABLE",
    });

    vi.mocked(emailSync.syncEmails).mockRejectedValueOnce(new Error("Gmail not connected"));
    const dead = await app.inject({
      method: "POST",
      url: "/api/email/sync",
      headers: auth(),
      payload: {},
    });
    // Web clients still match "not connected" in the sentence (older builds).
    expect(dead.json()).toEqual({
      error: "Gmail is not connected. Reconnect it in Settings.",
      code: "PROVIDER_AUTH_FAILED",
    });
    await app.close();
  });

  it("answers a failed reconcile with a code, never the database's text", async () => {
    const emailSync = await import("../mail/email-sync.js");
    const app = await buildApp();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(emailSync.reconcileEmails).mockRejectedValueOnce(
      Object.assign(new Error("Invalid `prisma.emailMessage.update()` invocation: CANARY-db"), {
        name: "PrismaClientValidationError",
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/email/reconcile",
      headers: auth(),
      payload: {},
    });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("CANARY");
    expect(res.json()).toEqual({
      error: "Something went wrong on our side. Try again shortly.",
      code: "INTERNAL_ERROR",
    });
    await app.close();
  });

  it("answers zeroed stats, flagged needsConnection, when no mail source is connected", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/stats/summary",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      total: 0,
      unread: 0,
      urgent: 0,
      today: 0,
      categories: {},
      source: "demo",
      needsConnection: true,
    });
    await app.close();
  });

  it("answers no threads, flagged needsConnection, when no mail source is connected", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/threads", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      threads: [],
      total: 0,
      source: "demo",
      needsConnection: true,
      page: 1,
    });
    await app.close();
  });

  it("serves real threads to an IMAP-only user with no Google token", async () => {
    const { prisma } = await import("../db.js");
    const emailSync = await import("../mail/email-sync.js");
    vi.mocked(prisma.linkedInboxAccount.findFirst).mockResolvedValueOnce({
      id: "li-naver",
    } as never);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/threads", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().source).toBe("gmail");
    expect(emailSync.getEmailThreads).toHaveBeenCalledWith("user-1", expect.anything());
    await app.close();
  });

  it("returns the next demo email in the same queue", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/demo-1/next?queue=unread",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      queue: "unread",
      next: { id: "demo-3", isRead: false },
    });
    await app.close();
  });

  it("exports candidate intake CSV", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/candidates/export.csv",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.body).toContain('"status","name","role"');
    await app.close();
  });

  it("rejects invalid candidate attention filter", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/candidates?attention=unknown",
      headers: auth(),
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Invalid candidate attention filter");
    await app.close();
  });

  it("rejects invalid candidate list status", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/candidates?status=DONEISH",
      headers: auth(),
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Invalid candidate intake status");
    await app.close();
  });

  it("rejects invalid candidate CSV attention filter", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/candidates/export.csv?attention=unknown",
      headers: auth(),
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Invalid candidate attention filter");
    await app.close();
  });

  it("rejects invalid bulk candidate intake status", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/candidates/bulk-status",
      headers: auth(),
      payload: { emailIds: ["email-1"], status: "DONEISH" },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Invalid candidate intake status");
    await app.close();
  });

  it("marks selected synced emails as read in bulk", async () => {
    const { prisma } = await import("../db.js");
    const email = {
      id: "email-1",
      userId: "user-1",
      gmailId: "gmail-1",
      threadId: "thread-1",
      from: "sarah@example.com",
      to: "me@example.com",
      cc: null,
      subject: "Can you send the deck?",
      snippet: "Can you send the deck?",
      body: "Can you send the deck?",
      htmlBody: null,
      labels: ["INBOX"],
      isRead: false,
      isStarred: false,
      priority: "NORMAL",
      category: "conversation",
      summary: "Sarah: deck 요청",
      keyPoints: null,
      actionItems: JSON.stringify(["덱 보내기"]),
      needsReply: true,
      needsReplyReason: null,
      needsReplyConfidence: 0.8,
      sentiment: "neutral",
      receivedAt: new Date("2026-05-03T00:00:00.000Z"),
      syncedAt: new Date("2026-05-03T00:00:00.000Z"),
      createdAt: new Date("2026-05-03T00:00:00.000Z"),
      updatedAt: new Date("2026-05-03T00:00:00.000Z"),
    };
    vi.mocked(prisma.emailMessage.findMany).mockResolvedValueOnce([email]);
    vi.mocked(prisma.emailMessage.updateMany).mockResolvedValueOnce({ count: 1 });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/bulk",
      headers: auth(),
      payload: { ids: ["email-1"], action: "mark-read" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, updatedCount: 1 });
    expect(prisma.emailMessage.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", id: { in: ["email-1"] } },
      data: { isRead: true },
    });
    await app.close();
  });

  it("rejects invalid bulk email priority", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.emailMessage.findMany).mockResolvedValueOnce([
      { id: "email-1", gmailId: "g1" },
    ]);

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/bulk",
      headers: auth(),
      payload: { ids: ["email-1"], action: "set-priority", priority: "NOW" },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Invalid email priority");
    await app.close();
  });

  it("toggles a synced email star from the detail action", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce({
      id: "email-1",
      gmailId: "gmail-1",
      userId: "user-1",
      isStarred: false,
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/email/email-1/star",
      headers: auth(),
      payload: { isStarred: true },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true });
    expect(prisma.emailMessage.update).toHaveBeenCalledWith({
      where: { id: "email-1" },
      data: { isStarred: true },
    });
    await app.close();
  });

  it("returns the next synced email in the same triage queue", async () => {
    const { prisma } = await import("../db.js");
    const current = {
      id: "email-1",
      gmailId: "gmail-1",
      userId: "user-1",
      receivedAt: new Date("2026-05-03T12:00:00.000Z"),
    };
    const next = {
      id: "email-2",
      gmailId: "gmail-2",
      userId: "user-1",
      from: "ops@example.com",
      subject: "Next unread",
      receivedAt: new Date("2026-05-03T11:00:00.000Z"),
      isRead: false,
      priority: "NORMAL",
      category: "business",
      actionItems: JSON.stringify(["follow up"]),
      needsReply: true,
    };
    vi.mocked(prisma.emailMessage.findFirst)
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(next);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/email-1/next?queue=unread",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      queue: "unread",
      next: { id: "email-2", subject: "Next unread", needsReply: true },
    });
    expect(prisma.emailMessage.findFirst).toHaveBeenLastCalledWith({
      where: {
        AND: [
          { userId: "user-1", isRead: false },
          {
            OR: [
              { receivedAt: { lt: current.receivedAt } },
              { receivedAt: current.receivedAt, id: { lt: "email-1" } },
            ],
          },
        ],
      },
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    });
    await app.close();
  });

  it("GET /:id/meeting-context returns the context for meeting mail and an empty shape otherwise", async () => {
    const { getMeetingContext } = await import("../mail/meeting-context.js");
    const { prisma } = await import("../db.js");
    const row = {
      id: "email-1",
      gmailId: "gmail-1",
      userId: "user-1",
      category: "meeting",
      summary: "confirms 4 PM tomorrow",
      keyPoints: null,
      body: "Can we shift tomorrow to 4pm?",
      receivedAt: new Date("2026-08-12T19:58:00Z"),
    };
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce(row as never);
    vi.mocked(getMeetingContext).mockResolvedValueOnce({
      proposed: {
        title: "Meeting",
        startTime: "2026-08-13T16:00:00+09:00",
        endTime: "2026-08-13T17:00:00+09:00",
      },
      conflict: { hasConflicts: false, message: "No conflicts — this time slot is free." },
      nearby: [],
      timeZone: "Asia/Seoul",
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/email-1/meeting-context",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().proposed.startTime).toBe("2026-08-13T16:00:00+09:00");
    expect(res.json().conflict.hasConflicts).toBe(false);
    // receivedAt must reach the parser as the anchor (wire-through check).
    const arg = vi.mocked(getMeetingContext).mock.calls.at(-1)?.[1];
    expect(arg?.receivedAt).toEqual(row.receivedAt);

    // Non-meeting mail: module returns null → route answers the empty shape.
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce({
      ...row,
      category: "newsletter",
    } as never);
    vi.mocked(getMeetingContext).mockResolvedValueOnce(null);
    const empty = await app.inject({
      method: "GET",
      url: "/api/email/email-1/meeting-context",
      headers: auth(),
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({
      proposed: null,
      conflict: null,
      nearby: [],
      timeZone: "Asia/Seoul",
    });

    // Unknown id → 404, user-scoped.
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce(null);
    const missing = await app.inject({
      method: "GET",
      url: "/api/email/nope/meeting-context",
      headers: auth(),
    });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });

  it("GET /:id is side-effect free — legacy ?markRead=true no longer mutates", async () => {
    // The read-flag mutation moved to the existing PATCH /:id/read; a GET
    // must never write (semantic hygiene + link-prefetchers must not mark
    // mail read). Old clients still sending ?markRead=true get it stripped
    // by the querystring schema and see the true DB state.
    const { prisma } = await import("../db.js");
    // This file's mocks are not reset between tests — clear the update spy so
    // earlier mutation tests (star toggle) don't leak into this assertion.
    vi.mocked(prisma.emailMessage.update).mockClear();
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce({
      id: "email-1",
      gmailId: "gmail-1",
      userId: "user-1",
      threadId: null,
      from: "Sender <s@example.com>",
      to: "me@example.com",
      cc: null,
      subject: "Hello",
      snippet: "hi",
      body: "hi",
      htmlBody: null,
      receivedAt: new Date("2026-05-03T12:00:00.000Z"),
      labels: [],
      isRead: false,
      isStarred: false,
      priority: "LATER",
      category: null,
      summary: null,
      keyPoints: null,
      actionItems: null,
      linkedInboxAccountId: null,
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/email-1?markRead=true",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().isRead).toBe(false);
    expect(prisma.emailMessage.update).not.toHaveBeenCalled();
    await app.close();
  });

  it("GET /:id says whether the mailbox can send a reply", async () => {
    const { prisma } = await import("../db.js");
    const mail = (linkedInboxAccountId: string | null) =>
      ({
        id: "email-1",
        gmailId: "gmail-1",
        userId: "user-1",
        threadId: null,
        from: "Sender <s@example.com>",
        to: "me@example.com",
        subject: "Hello",
        snippet: "hi",
        body: "hi",
        htmlBody: null,
        receivedAt: new Date("2026-05-03T12:00:00.000Z"),
        labels: [],
        linkedInboxAccountId,
      }) as never;
    const app = await buildApp();
    const canReply = async (linkedInboxAccountId: string | null) => {
      vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce(mail(linkedInboxAccountId));
      const res = await app.inject({
        method: "GET",
        url: "/api/email/email-1",
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      return res.json().canReply;
    };
    vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce({ id: "google" } as never);
    expect(await canReply(null)).toBe(true);
    // Google never connected, or removed: the old mail is there, no way to send is.
    vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce(null as never);
    expect(await canReply(null)).toBe(false);
    // A mailbox on a server of the user's own: Klorn has no way to send from it.
    vi.mocked(prisma.linkedInboxAccount.findFirst).mockResolvedValue({ provider: "IMAP" } as never);
    try {
      expect(await canReply("li-imap")).toBe(false);
    } finally {
      vi.mocked(prisma.linkedInboxAccount.findFirst).mockResolvedValue(null);
    }
    await app.close();
  });

  it("requires auth for synced email detail mutations", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/email/email-1/star",
      payload: { isStarred: true },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe("Authentication required");
    await app.close();
  });

  it("returns not found for missing synced email detail mutations", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce(null);

    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/email/missing-email/star",
      headers: auth(),
      payload: { isStarred: true },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("Email not found");
    await app.close();
  });

  it("restores an archived Gmail email and resyncs it locally", async () => {
    const gmail = await import("../mail/gmail.js");
    const emailSync = await import("../mail/email-sync.js");
    vi.mocked(gmail.unarchiveEmail).mockClear();
    vi.mocked(emailSync.syncEmailByGmailId).mockClear();

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/email-1/archive/undo",
      headers: auth(),
      payload: { gmailId: "gmail-1" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, gmailId: "gmail-1", emailId: "email-1" });
    expect(gmail.unarchiveEmail).toHaveBeenCalledWith("user-1", "gmail-1", null);
    // Resync must carry the linked-account id (null here = primary) so an undo on
    // a linked inbox re-fetches from that account, not the primary.
    expect(emailSync.syncEmailByGmailId).toHaveBeenCalledWith("user-1", "gmail-1", null);
    await app.close();
  });

  it("restores a trashed Gmail email and resyncs it locally", async () => {
    const gmail = await import("../mail/gmail.js");
    const emailSync = await import("../mail/email-sync.js");
    vi.mocked(gmail.untrashEmail).mockClear();
    vi.mocked(emailSync.syncEmailByGmailId).mockClear();

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/gmail-2/delete/undo",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, gmailId: "gmail-2", emailId: "email-1" });
    expect(gmail.untrashEmail).toHaveBeenCalledWith("user-1", "gmail-2", null);
    expect(emailSync.syncEmailByGmailId).toHaveBeenCalledWith("user-1", "gmail-2", null);
    await app.close();
  });

  it("evaluates user feedback fixtures against the current heuristic", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.emailLabelFeedback.findMany).mockResolvedValueOnce([
      {
        id: "fb-1",
        originalPriority: "LOW",
        correctedPriority: "NORMAL",
        reason: "newsletter_sender",
        signals: ["newsletter@example.com"],
        fromAddress: "newsletter@example.com",
        subject: "Weekly digest",
        labels: ["INBOX"],
        note: null,
        createdAt: new Date("2026-04-28T00:00:00.000Z"),
      },
    ]);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/feedback/eval?limit=10",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      total: 1,
      matched: 0,
      mismatched: 1,
      stillMatchesCapturedHeuristic: 1,
      changedButStillMismatched: 0,
      nowMatchesUser: 0,
    });
    expect(res.json().mismatches[0]).toMatchObject({
      id: "feedback-fb-1",
      expectedPriority: "NORMAL",
      actualPriority: "LOW",
      capturedPriority: "LOW",
      status: "still_matches_captured_heuristic",
    });
    await app.close();
  });

  it("captures reply-needed feedback for synced emails", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce({
      id: "email-1",
      userId: "user-1",
      gmailId: "gmail-1",
      threadId: "thread-1",
      from: "sarah@example.com",
      to: "me@example.com",
      cc: null,
      subject: "Can you send the deck?",
      snippet: "Can you send the deck?",
      body: "Can you send the deck?",
      htmlBody: null,
      labels: ["INBOX"],
      isRead: false,
      isStarred: false,
      priority: "NORMAL",
      category: "conversation",
      summary: "Sarah: deck 요청",
      keyPoints: null,
      actionItems: JSON.stringify(["덱 보내기"]),
      sentiment: "neutral",
      receivedAt: new Date("2026-05-03T00:00:00.000Z"),
      syncedAt: new Date("2026-05-03T00:00:00.000Z"),
      createdAt: new Date("2026-05-03T00:00:00.000Z"),
      updatedAt: new Date("2026-05-03T00:00:00.000Z"),
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/email-1/reply-needed/feedback",
      headers: auth(),
      payload: { choice: "not_needed" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().feedback).toMatchObject({
      emailId: "email-1",
      choice: "not_needed",
      signal: "REJECTED",
      inferredNeedsReply: true,
    });
    expect(prisma.feedbackEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          source: "ATTENTION_ITEM",
          sourceId: "email:email-1:reply_needed",
          signal: "REJECTED",
          toolName: "reply_needed",
        }),
      }),
    );
    await app.close();
  });

  it("returns latest reply-needed feedback", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce({ id: "email-1" });
    vi.mocked(prisma.feedbackEvent.findFirst).mockResolvedValueOnce({
      id: "reply-fb-1",
      signal: "APPROVED",
      evidence: null,
      createdAt: new Date("2026-05-03T00:00:00.000Z"),
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/email-1/reply-needed/feedback",
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().feedback).toMatchObject({
      id: "reply-fb-1",
      choice: "needed",
      signal: "APPROVED",
    });
    await app.close();
  });
});

describe("emailSearchOr — search query builder", () => {
  function collectKeys(node: unknown, keys: Set<string>) {
    if (Array.isArray(node)) {
      for (const item of node) collectKeys(item, keys);
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        keys.add(k);
        collectKeys(v, keys);
      }
    }
  }

  it("searches the scalar text columns and attachment text columns", async () => {
    const { emailSearchOr } = await import("../routes/email.js");
    const keys = new Set<string>();
    collectKeys(emailSearchOr("invoice"), keys);
    for (const col of ["subject", "from", "snippet", "body", "summary", "attachments"]) {
      expect(keys.has(col)).toBe(true);
    }
    for (const col of ["filename", "contentText"]) {
      expect(keys.has(col)).toBe(true);
    }
  });

  it("never filters the JSONB extractedFields column (a String filter there 500s the query)", async () => {
    const { emailSearchOr } = await import("../routes/email.js");
    const keys = new Set<string>();
    collectKeys(emailSearchOr("anything"), keys);
    expect(keys.has("extractedFields")).toBe(false);
  });

  it("threads the search term into a case-insensitive contains filter", async () => {
    const { emailSearchOr } = await import("../routes/email.js");
    const [subjectCond] = emailSearchOr("Q3 report");
    expect(subjectCond).toEqual({ subject: { contains: "Q3 report", mode: "insensitive" } });
  });

  it("matches LIKE's own characters literally (Prisma does not escape them)", async () => {
    const { emailSearchOr } = await import("../routes/email.js");
    const [subjectCond] = emailSearchOr("50%_off\\");
    expect(subjectCond).toEqual({ subject: { contains: "50\\%\\_off\\\\", mode: "insensitive" } });
  });
});

describe("POST /api/email/:id/create-tasks — dedup via createTask", () => {
  it("skips an action item that duplicates an existing open task (no raw create)", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce({
      id: "email-1",
      subject: "Re: Sarah",
      actionItems: JSON.stringify(["Reply to Sarah about the deck"]),
      receivedAt: new Date(),
    } as never);
    // An existing open task with a near-identical title → createTask must dedup.
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([
      {
        id: "task-existing",
        title: "Reply to Sarah about the deck",
        status: "TODO",
        createdAt: new Date(),
      },
    ] as never);

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/email-1/create-tasks",
      headers: auth(),
      payload: { indices: [0] },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.tasks).toEqual([]);
    expect(body.skipped).toHaveLength(1);
    expect(body.skipped[0].reason).toBe("duplicate");
    expect(body.skipped[0].existingTaskId).toBe("task-existing");
    // The dedup short-circuits before any insert — the bug this guards against
    // is the old path calling prisma.task.create directly and flooding dupes.
    expect(prisma.task.create).not.toHaveBeenCalled();
    await app.close();
  });

  it("creates a task for a novel action item", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValueOnce({
      id: "email-2",
      subject: "New ask",
      actionItems: JSON.stringify(["Book the venue for the offsite"]),
      receivedAt: new Date(),
    } as never);
    vi.mocked(prisma.task.findMany).mockResolvedValueOnce([] as never);

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/email-2/create-tasks",
      headers: auth(),
      payload: { indices: [0] },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.tasks).toHaveLength(1);
    expect(body.skipped).toEqual([]);
    expect(prisma.task.create).toHaveBeenCalledTimes(1);
    await app.close();
  });
});

describe("MAIL_V3 — account labels (A2)", () => {
  it("parseInboxLabel: trimmed, collapsed, at most 24 characters, no control characters", async () => {
    const { parseInboxLabel } = await import("../routes/email.js");
    expect(parseInboxLabel("  Side   project ")).toBe("Side project");
    expect(parseInboxLabel("")).toBeNull();
    expect(parseInboxLabel("   ")).toBeNull();
    expect(parseInboxLabel(null)).toBeNull();
    expect(parseInboxLabel("x".repeat(24))).toBe("x".repeat(24));
    expect(parseInboxLabel("x".repeat(25))).toBeUndefined();
    // Counted in characters, not UTF-16 units: 24 Hangul syllables fit.
    expect(parseInboxLabel("회".repeat(24))).toBe("회".repeat(24));
    expect(parseInboxLabel("bad\u0007bell")).toBeUndefined();
    expect(parseInboxLabel(42)).toBeUndefined();
  });

  it("PATCH /inboxes/label is the default 404 while MAIL_V3 is closed", async () => {
    delete process.env.MAIL_V3;
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.user.update).mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/email/inboxes/label",
      headers: auth(),
      payload: { inbox: "primary", label: "Home" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "Not Found" });
    expect(prisma.user.update).not.toHaveBeenCalled();
    await app.close();
  });

  it("PATCH /inboxes/label sets the primary's label and a linked inbox's, owner-scoped", async () => {
    process.env.MAIL_V3 = "true";
    try {
      const { prisma } = await import("../db.js");
      vi.mocked(prisma.user.update).mockClear();
      const app = await buildApp();
      const primary = await app.inject({
        method: "PATCH",
        url: "/api/email/inboxes/label",
        headers: auth(),
        payload: { inbox: "primary", label: " Home " },
      });
      expect(primary.statusCode).toBe(200);
      expect(primary.json()).toEqual({ success: true, inbox: "primary", label: "Home" });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: "user-1" },
        data: { primaryInboxLabel: "Home" },
      });

      const updateMany = vi.fn(async () => ({ count: 1 }));
      (prisma.linkedInboxAccount as unknown as { updateMany: typeof updateMany }).updateMany =
        updateMany;
      const linked = await app.inject({
        method: "PATCH",
        url: "/api/email/inboxes/label",
        headers: auth(),
        payload: { inbox: "li-1", label: null },
      });
      expect(linked.statusCode).toBe(200);
      expect(updateMany).toHaveBeenCalledWith({
        where: { id: "li-1", userId: "user-1" },
        data: { label: null },
      });

      // Another user's inbox: nothing matched under the caller's id → 404.
      updateMany.mockResolvedValueOnce({ count: 0 });
      const foreign = await app.inject({
        method: "PATCH",
        url: "/api/email/inboxes/label",
        headers: auth(),
        payload: { inbox: "li-foreign", label: "Mine" },
      });
      expect(foreign.statusCode).toBe(404);

      const tooLong = await app.inject({
        method: "PATCH",
        url: "/api/email/inboxes/label",
        headers: auth(),
        payload: { inbox: "primary", label: "x".repeat(25) },
      });
      expect(tooLong.statusCode).toBe(400);
      await app.close();
    } finally {
      delete process.env.MAIL_V3;
    }
  });

  it("GET /inboxes returns each account's label", async () => {
    const { prisma } = await import("../db.js");
    const owner = {
      id: "user-1",
      email: "primary@example.com",
      plan: "PRO",
      role: "USER",
      primaryInboxLabel: "Home",
    } as never;
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(owner).mockResolvedValueOnce(owner);
    vi.mocked(prisma.linkedInboxAccount.findMany).mockResolvedValueOnce([
      {
        id: "linked-1",
        email: "me@work.example",
        needsReconnect: false,
        provider: "GOOGLE",
        label: "Work",
      },
    ] as never);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/inboxes", headers: auth() });
    expect(res.json().inboxes.map((i: { label: string | null }) => i.label)).toEqual([
      "Home",
      "Work",
    ]);
    await app.close();
  });

  it("GET /inboxes says when each account last finished syncing", async () => {
    const { prisma } = await import("../db.js");
    const owner = { id: "user-1", email: "me@gmail.com", plan: "PRO", role: "USER" } as never;
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(owner).mockResolvedValueOnce(owner);
    const primaryAt = new Date("2026-12-22T01:00:00.000Z");
    const linkedAt = new Date("2026-12-22T02:00:00.000Z");
    vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce({
      refreshToken: "r",
      lastSyncedAt: primaryAt,
    } as never);
    const linked = { needsReconnect: false, provider: "GOOGLE" };
    vi.mocked(prisma.linkedInboxAccount.findMany).mockResolvedValueOnce([
      { ...linked, id: "l1", email: "a@work.example", lastSyncedAt: linkedAt },
      { ...linked, id: "l2", email: "b@work.example", lastSyncedAt: null },
    ] as never);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/inboxes", headers: auth() });
    expect(res.json().inboxes.map((i: { lastSyncedAt: string | null }) => i.lastSyncedAt)).toEqual([
      primaryAt.toISOString(),
      linkedAt.toISOString(),
      null,
    ]);
    await app.close();
  });
});

describe("MAIL_V3 — list search ?q= (A4)", () => {
  it("refuses q next to the lane-page params instead of dropping either", async () => {
    process.env.MAIL_V3 = "true";
    try {
      const app = await buildApp();
      for (const extra of ["&tier=PUSH", "&search=x", "&filter=unread", "&hideHandled=1"]) {
        const res = await app.inject({
          method: "GET",
          url: `/api/email?q=lane:push${extra}`,
          headers: auth(),
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/^q cannot be combined/);
      }
      await app.close();
    } finally {
      delete process.env.MAIL_V3;
    }
  });

  it("while MAIL_V3 is closed q is ignored, as an undeclared param was", async () => {
    delete process.env.MAIL_V3;
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email?q=lane:push&tier=PUSH",
      headers: auth(),
    });
    expect(res.statusCode).not.toBe(400);
    expect(res.json().searchIgnored).toBeUndefined();
    await app.close();
  });
});
