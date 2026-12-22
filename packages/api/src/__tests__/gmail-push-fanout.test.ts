/**
 * One pushed address can be the login address of one account and a linked
 * Gmail inbox of another. Every matching mailbox with a usable connection gets
 * the sync; a disconnected one is skipped without starving the others, and the
 * route still acks with 204 (or 500 for a database failure, as before).
 */
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../config.js")>()),
  MULTI_INBOX_SYNC_ENABLED: true,
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthedInboxClient: vi.fn(),
  registerGmailWatch: vi.fn(),
  stopGmailWatch: vi.fn(),
}));
vi.mock("../mail/email-sync.js", () => ({
  syncEmails: vi.fn(async () => ({ synced: 0, newCount: 0, source: "gmail" })),
}));
vi.mock("../google-oidc.js", () => ({ verifyGoogleOidcToken: vi.fn(async () => null) }));
vi.mock("../notify/conversations-updated.js", () => ({ notifyConversationsUpdated: vi.fn() }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", () => {
  const prisma = {
    user: { findFirst: vi.fn() },
    userToken: { findFirst: vi.fn() },
    linkedInboxAccount: { findMany: vi.fn() },
  };
  return { prisma, db: prisma };
});

const { prisma } = await import("../db.js");
const { syncEmails } = await import("../mail/email-sync.js");
const { getAuthedInboxClient } = await import("../mail/gmail.js");
const { captureError } = await import("../sentry.js");

const ADDRESS = "shared@example.com";
const CLIENT_B = { name: "client-b" } as never;
const CLIENT_C = { name: "client-c" } as never;

function mailboxes(opts: {
  primary?: { id: string; usable: boolean };
  linked?: Array<{ id: string; userId: string; client: unknown }>;
}) {
  vi.mocked(prisma.user.findFirst).mockResolvedValue(
    (opts.primary ? { id: opts.primary.id } : null) as never,
  );
  vi.mocked(prisma.userToken.findFirst).mockResolvedValue(
    (opts.primary?.usable ? { userId: opts.primary.id } : null) as never,
  );
  const linked = opts.linked ?? [];
  vi.mocked(prisma.linkedInboxAccount.findMany).mockResolvedValue(
    linked.map(({ id, userId }) => ({ id, userId })) as never,
  );
  vi.mocked(getAuthedInboxClient).mockImplementation(
    async (_userId, id) => (linked.find((row) => row.id === id)?.client ?? null) as never,
  );
}

async function push() {
  const { gmailPushRoutes } = await import("../routes/gmail-push.js");
  const app = Fastify();
  await app.register(gmailPushRoutes, { prefix: "/api/gmail" });
  const data = Buffer.from(JSON.stringify({ emailAddress: "Shared@Example.com", historyId: 7 }));
  const res = await app.inject({
    method: "POST",
    url: "/api/gmail/push",
    headers: { authorization: "Bearer secret" },
    payload: { message: { data: data.toString("base64") } },
  });
  await app.close();
  return res;
}

/** The syncs started, as "user:<id>" or "linked:<id>@<userId>". */
async function startedSyncs(): Promise<string[]> {
  await new Promise((r) => setTimeout(r, 0));
  return vi
    .mocked(syncEmails)
    .mock.calls.map(([userId, , , linked]) =>
      linked ? `linked:${linked.id}@${userId}` : `user:${userId}`,
    );
}

describe("gmail push fan-out", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    process.env.GMAIL_PUSH_TOKEN = "secret";
    vi.mocked(syncEmails).mockClear();
    vi.mocked(captureError).mockClear();
    vi.mocked(getAuthedInboxClient).mockReset();
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    delete process.env.GMAIL_PUSH_TOKEN;
    warn.mockRestore();
  });

  it("primary only: syncs that user's own mailbox", async () => {
    mailboxes({ primary: { id: "u-a", usable: true } });
    expect((await push()).statusCode).toBe(204);
    expect(await startedSyncs()).toEqual(["user:u-a"]);
    expect(prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: ADDRESS } }),
    );
  });

  it("linked only: syncs every account the address is linked to", async () => {
    mailboxes({
      linked: [
        { id: "l-b", userId: "u-b", client: CLIENT_B },
        { id: "l-c", userId: "u-c", client: CLIENT_C },
      ],
    });
    expect((await push()).statusCode).toBe(204);
    expect(await startedSyncs()).toEqual(["linked:l-b@u-b", "linked:l-c@u-c"]);
    const [, , , linked] = vi.mocked(syncEmails).mock.calls[0];
    expect(linked).toEqual({ id: "l-b", email: ADDRESS, client: CLIENT_B });
  });

  it("both: the login account and the other account's linked inbox each sync", async () => {
    mailboxes({
      primary: { id: "u-a", usable: true },
      linked: [{ id: "l-b", userId: "u-b", client: CLIENT_B }],
    });
    expect((await push()).statusCode).toBe(204);
    expect(await startedSyncs()).toEqual(["user:u-a", "linked:l-b@u-b"]);
  });

  it("disconnected primary: skipped, and the linked inbox still syncs", async () => {
    mailboxes({
      primary: { id: "u-a", usable: false },
      linked: [{ id: "l-b", userId: "u-b", client: CLIENT_B }],
    });
    expect((await push()).statusCode).toBe(204);
    expect(await startedSyncs()).toEqual(["linked:l-b@u-b"]);
    const lines = warn.mock.calls.map((args) => args.join(" "));
    expect(lines.some((l) => l.includes("user u-a") && l.includes("no usable Google token"))).toBe(
      true,
    );
  });

  it("disconnected primary and no linked inbox: no sync, still acked", async () => {
    mailboxes({ primary: { id: "u-a", usable: false } });
    expect((await push()).statusCode).toBe(204);
    expect(await startedSyncs()).toEqual([]);
  });

  it("a linked inbox with no usable client is skipped and reported; the others sync", async () => {
    mailboxes({
      linked: [
        { id: "l-b", userId: "u-b", client: null },
        { id: "l-c", userId: "u-c", client: CLIENT_C },
      ],
    });
    expect((await push()).statusCode).toBe(204);
    expect(await startedSyncs()).toEqual(["linked:l-c@u-c"]);
    expect(captureError).toHaveBeenCalledTimes(1);
  });

  it("the same user is synced once even if the address is also linked to it", async () => {
    mailboxes({
      primary: { id: "u-a", usable: true },
      linked: [
        { id: "l-a", userId: "u-a", client: CLIENT_B },
        { id: "l-b", userId: "u-b", client: CLIENT_B },
        { id: "l-b2", userId: "u-b", client: CLIENT_C },
      ],
    });
    expect((await push()).statusCode).toBe(204);
    expect(await startedSyncs()).toEqual(["user:u-a", "linked:l-b@u-b"]);
  });

  it("a failed lookup for one inbox answers 500 after the healthy ones started", async () => {
    mailboxes({
      linked: [
        { id: "l-b", userId: "u-b", client: CLIENT_B },
        { id: "l-c", userId: "u-c", client: CLIENT_C },
      ],
    });
    vi.mocked(getAuthedInboxClient).mockImplementation(async (_userId, id) => {
      if (id === "l-b") throw new Error("database down");
      return CLIENT_C;
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await push()).statusCode).toBe(500);
      expect(await startedSyncs()).toEqual(["linked:l-c@u-c"]);
    } finally {
      err.mockRestore();
    }
  });

  it("an address nobody has is drained with 204 and no sync", async () => {
    mailboxes({});
    expect((await push()).statusCode).toBe(204);
    expect(await startedSyncs()).toEqual([]);
  });
});
