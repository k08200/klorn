import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A reply and a forward from the route to the wire, with nothing between them
// stubbed: the real routes, the real tables, the real googleapis client. Only
// Gmail itself is a server on 127.0.0.1 that keeps what it was given, so each
// test can compare the mail that left with the receipt that was written for it.
// The mocked suites (forward.test.ts, routes-email-send-receipt.test.ts) check
// each step alone; this is the one place where they have to agree.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL because setup.ts loads db.ts first.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const wire = vi.hoisted(() => ({ root: "" }));

vi.mock("googleapis", async (importOriginal) => {
  const real = await importOriginal<typeof import("googleapis")>();
  return {
    ...real,
    google: {
      auth: real.google.auth,
      calendar: () => ({}),
      gmail: (options: object) => {
        if (!wire.root) throw new Error("no local server: refusing to build a Gmail client");
        return real.google.gmail({ ...options, version: "v1", rootUrl: wire.root });
      },
    },
  };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth.js")>()),
  // The device-session lookup is not under test; getUserId still reads the token.
  requireAuth: async () => {},
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: async () => {},
  requireOwnSend: async () => {},
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));

import { signToken } from "../auth.js";
import { encryptToken } from "../crypto-tokens.js";
import { prisma } from "../db.js";
import { forwardExternalPayloadHash, sendEmailPayloadHash } from "../judge/attention-floor.js";
import { flushHeldSend } from "../mail/send-queue.js";
import { emailForwardRoutes } from "../routes/email-forward.js";
import { registerEmailMutationsRoutes } from "../routes/email-mutations.js";
import { registerEmailRepliesRoutes } from "../routes/email-replies.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

interface SentMail {
  token: string;
  threadId: string | undefined;
  mime: string;
}

const LOCAL = new Set(["127.0.0.1", "localhost", "::1"]);
const FROM = "seoyeon@partner.example";
const SUBJECT = "계약서 수정본";
const ORIGINAL = "수정한 계약서를 보냅니다. 목요일까지 확인해 주세요.";
const FILE = "가격표: 100부 38,000원";
const created: string[] = [];
const left: SentMail[] = [];
const refusedHosts: string[] = [];
let gmailStatus = 200;
let server: Server;

function gmailAnswer(method: string, path: string, body: string, token: string): object | null {
  if (method === "POST" && path === "/gmail/v1/users/me/messages/send") {
    const { raw, threadId } = JSON.parse(body) as { raw: string; threadId?: string };
    left.push({ token, threadId, mime: Buffer.from(raw, "base64url").toString("utf8") });
    return { id: `sent-${left.length}-${randomUUID()}`, threadId: threadId ?? "t-new" };
  }
  if (method === "GET" && /\/messages\/[^/]+\/attachments\/[^/]+$/.test(path)) {
    return { data: Buffer.from(FILE, "utf8").toString("base64url") };
  }
  if (method === "GET" && /\/messages\/[^/]+$/.test(path)) {
    return { payload: { headers: [{ name: "Message-ID", value: "<orig-1@partner.example>" }] } };
  }
  if (method === "GET" && path.endsWith("/profile")) return { emailAddress: "me@test.local" };
  return null;
}

/** Gmail's answer: `gmailStatus` for a send while a test sets one, 404 for an unknown path. */
function respond(method: string, path: string, chunks: Buffer[], token: string) {
  if (path.endsWith("/messages/send") && gmailStatus !== 200) {
    return { status: gmailStatus, answer: null };
  }
  const answer = gmailAnswer(method, path, Buffer.concat(chunks).toString("utf8"), token);
  return { status: answer ? 200 : 404, answer };
}

/** Every base64 part of a MIME message, decoded, plus the message itself. */
function readable(mime: string): string {
  const parts = mime
    .split(/\r?\n\r?\n/)
    .map((block) => block.split(/\r?\n--/)[0].replace(/\s+/g, ""))
    .filter((block) => block.length > 0 && /^[A-Za-z0-9+/]+=*$/.test(block));
  return [mime, ...parts.map((part) => Buffer.from(part, "base64").toString("utf8"))].join("\n");
}

async function seed(opts: { linked?: boolean } = {}) {
  const user = await prisma.user.create({ data: { email: `wire-${randomUUID()}@test.local` } });
  created.push(user.id);
  const expiresAt = new Date(Date.now() + 3_600_000);
  await prisma.userToken.create({
    data: {
      userId: user.id,
      provider: "google",
      accessToken: encryptToken("primary-token"),
      refreshToken: encryptToken("r"),
      expiresAt,
    },
  });
  const linked = opts.linked
    ? await prisma.linkedInboxAccount.create({
        data: {
          userId: user.id,
          provider: "GOOGLE",
          email: `second-${randomUUID()}@test.local`,
          accessToken: encryptToken("linked-token"),
          refreshToken: encryptToken("r"),
          expiresAt,
        },
      })
    : null;
  const mail = await prisma.emailMessage.create({
    data: {
      userId: user.id,
      gmailId: `g-${randomUUID()}`,
      threadId: "t-1",
      linkedInboxAccountId: linked?.id ?? null,
      from: `Seoyeon <${FROM}>`,
      to: "me@test.local",
      subject: SUBJECT,
      body: ORIGINAL,
      receivedAt: new Date(),
    },
  });
  const file = await prisma.emailAttachment.create({
    data: {
      userId: user.id,
      emailId: mail.id,
      gmailAttachmentId: "att-1",
      partKey: "1",
      filename: "price.txt",
      mimeType: "text/plain",
      size: Buffer.byteLength(FILE),
    },
  });
  return { user, mail, file, linked, token: signToken({ userId: user.id, email: user.email }) };
}

async function post(token: string, path: string, payload: object) {
  const app = Fastify();
  await app.register(
    async (scope) => {
      await registerEmailMutationsRoutes(scope);
      await registerEmailRepliesRoutes(scope);
      await scope.register(emailForwardRoutes({ gate: () => true }));
    },
    { prefix: "/api/email" },
  );
  try {
    return await app.inject({
      method: "POST",
      url: `/api/email${path}`,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      payload: JSON.stringify(payload),
    });
  } finally {
    await app.close();
  }
}

const receiptsOf = (userId: string) =>
  prisma.sendReceipt.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");

describePg("a user's reply and forward, from the route to the wire", () => {
  beforeAll(async () => {
    const connect = net.Socket.prototype.connect;
    vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (
      this: net.Socket,
      ...args: unknown[]
    ) {
      // node passes [options, callback] as one array, the options, or (port, host).
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      const host =
        typeof first === "object"
          ? ((first as { host?: string } | null)?.host ?? "localhost")
          : typeof args[1] === "string"
            ? args[1]
            : "localhost";
      if (!LOCAL.has(host)) {
        refusedHosts.push(host);
        throw new Error(`this test may only talk to this machine, not ${host}`);
      }
      return Reflect.apply(connect, this, args);
    } as never);
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const path = (req.url ?? "").split("?")[0];
        const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
        const { status, answer } = respond(req.method ?? "", path, chunks, token);
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer ?? { error: { code: status, message: "refused" } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    wire.root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  beforeEach(() => {
    vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "true");
    vi.stubEnv("COMPOSE_V2_ENABLED", "true");
    vi.stubEnv("MAIL_V3", "false");
    left.length = 0;
    refusedHosts.length = 0;
    gmailStatus = 200;
  });

  afterEach(() => {
    expect(refusedHosts).toEqual([]);
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    if (created.length > 0) await prisma.user.deleteMany({ where: { id: { in: created } } });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    vi.restoreAllMocks();
  });

  it("a reply leaves once, in its thread, under a receipt for exactly those bytes", async () => {
    const { user, mail, token } = await seed();
    const body = "확인했습니다. 목요일에 서명하겠습니다.";

    const res = await post(token, `/${mail.id}/reply`, { body });

    expect(res.statusCode).toBe(200);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ token: "primary-token", threadId: "t-1" });
    expect(left[0].mime).toMatch(new RegExp(`^To: .*${FROM}`, "m"));
    expect(left[0].mime).toContain("In-Reply-To: <orig-1@partner.example>");
    expect(readable(left[0].mime)).toContain(body);
    const receipts = await receiptsOf(user.id);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      route: "reply",
      action: "send_email",
      status: "SENT",
      inbox: "primary",
      emailId: mail.id,
      payloadHash: sendEmailPayloadHash({ to: FROM, subject: `Re: ${SUBJECT}`, body }),
      providerMessageId: res.json().messageId,
    });
    expect(receipts[0].completedAt).not.toBeNull();
  });

  it("the web reply (POST /send naming the mail) held for undo leaves once, when it is due", async () => {
    vi.stubEnv("MAIL_V3", "true");
    const { user, mail, token } = await seed();
    const draft = { to: FROM, subject: `Re: ${SUBJECT}`, body: "네, 확인했습니다." };

    const res = await post(token, "/send", { ...draft, inReplyToEmailId: mail.id });

    expect(res.statusCode).toBe(202);
    expect(left).toHaveLength(0);
    expect(await receiptsOf(user.id)).toEqual([]);

    const held = await prisma.heldSend.findFirstOrThrow({ where: { userId: user.id } });
    await prisma.heldSend.update({
      where: { id: held.id },
      data: { sendAt: new Date(Date.now() - 1000) },
    });
    await flushHeldSend(held.id);
    await flushHeldSend(held.id);

    expect(left).toHaveLength(1);
    expect(left[0].threadId).toBe("t-1");
    const receipts = await receiptsOf(user.id);
    expect(receipts.map((r) => [r.route, r.status, r.payloadHash, r.emailId])).toEqual([
      ["send", "SENT", sendEmailPayloadHash(draft), mail.id],
    ]);
    const after = await prisma.heldSend.findUniqueOrThrow({ where: { id: held.id } });
    expect(after.status).toBe("SENT");
  });

  it("a forward carries the note, the original and the picked file, under its own receipt", async () => {
    const { user, mail, file, token } = await seed();
    const to = "accountant@office.example";
    const note = "검토 부탁드립니다.";

    const res = await post(token, `/${mail.id}/forward`, { to, note, attachmentIds: [file.id] });

    expect(res.statusCode).toBe(200);
    expect(left).toHaveLength(1);
    expect(left[0].token).toBe("primary-token");
    // A forward starts a conversation of its own.
    expect(left[0].threadId).toBeUndefined();
    expect(left[0].mime).toMatch(new RegExp(`^To: .*${to}`, "m"));
    const text = readable(left[0].mime);
    for (const piece of [note, ORIGINAL, FILE]) expect(text).toContain(piece);
    const receipts = await receiptsOf(user.id);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      route: "forward",
      action: "forward_external",
      status: "SENT",
      inbox: "primary",
      emailId: mail.id,
      payloadHash: forwardExternalPayloadHash({
        gmailId: mail.gmailId,
        to,
        note,
        attachmentIds: [file.id],
      }),
    });
    expect(receipts[0].providerMessageId).toMatch(/^sent-1-/);
  });

  it("a mail from a linked inbox is answered and forwarded from that inbox", async () => {
    const { user, mail, linked, token } = await seed({ linked: true });

    expect((await post(token, `/${mail.id}/reply`, { body: "네." })).statusCode).toBe(200);
    expect((await post(token, `/${mail.id}/forward`, { to: "a@office.example" })).statusCode).toBe(
      200,
    );

    expect(left.map((sent) => sent.token)).toEqual(["linked-token", "linked-token"]);
    expect((await receiptsOf(user.id)).map((r) => [r.route, r.status, r.inbox])).toEqual([
      ["reply", "SENT", linked?.id],
      ["forward", "SENT", linked?.id],
    ]);
  });

  it("a send Gmail answers with an error is never recorded as SENT", async () => {
    gmailStatus = 400;
    const { user, mail, token } = await seed();

    const reply = await post(token, `/${mail.id}/reply`, { body: "네." });
    const forward = await post(token, `/${mail.id}/forward`, { to: "a@office.example" });

    expect(reply.statusCode).toBeGreaterThanOrEqual(400);
    expect(forward.statusCode).toBeGreaterThanOrEqual(400);
    expect(left).toHaveLength(0);
    const receipts = await receiptsOf(user.id);
    expect(receipts.map((r) => r.route)).toEqual(["reply", "forward"]);
    // A thrown send may have left, so the receipt says "unknown" (reply-send.ts).
    expect(receipts.map((r) => [r.status, r.providerMessageId])).toEqual([
      ["UNKNOWN", null],
      ["UNKNOWN", null],
    ]);
  });
});
