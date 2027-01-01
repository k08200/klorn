import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Forward as the web sends it, from the route to the wire: the text GET shows is
// the text that leaves, the undo delay holds the finished message, and the receipt
// is for exactly those bytes. Real routes, tables, googleapis and nodemailer; only
// the mail servers are on 127.0.0.1 (and the IMAP client is a stub).
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL because setup.ts loads db.ts first.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const wire = vi.hoisted(() => ({ root: "", imapPart: null as Buffer | null }));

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
vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = { path: "INBOX", uidValidity: 7n };
    on() {}
    async connect() {}
    async logout() {}
    close() {}
    async list() {
      return [];
    }
    async search() {
      return [];
    }
    async append() {
      return { uid: 1 };
    }
    async getMailboxLock() {
      return { release() {} };
    }
    async download() {
      return { content: wire.imapPart ? Readable.from([wire.imapPart]) : null };
    }
  },
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth.js")>()),
  requireAuth: async () => {},
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: async () => {},
  requireOwnSend: async () => {},
  requireAppAccess: async () => {},
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));

import { signToken } from "../auth.js";
import { webForwardOpenTo } from "../config.js";
import { encryptToken } from "../crypto-tokens.js";
import { prisma } from "../db.js";
import { takeAttachmentTurn } from "../mail/attachment-turn.js";
import { canForwardFrom, type ForwardPayload, forwardPayloadHash } from "../mail/forward.js";
import { IMAP_PROVIDERS } from "../mail/imap-providers.js";
import { cancelHeldSend, flushHeldSend } from "../mail/send-queue.js";
import { emailRoutes } from "../routes/email.js";
import { emailForwardRoutes } from "../routes/email-forward.js";
import { registerEmailMutationsRoutes } from "../routes/email-mutations.js";
import { registerEmailRepliesRoutes } from "../routes/email-replies.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";
import { type LocalSmtp, startLocalSmtp } from "./helpers/starttls-smtp.js";

const SUBJECT = "계약서 수정본";
const ORIGINAL = "수정한 계약서를 보냅니다. 목요일까지 확인해 주세요.";
const NOTE = "검토 부탁드립니다.";
const FILE = "가격표: 100부 38,000원";
const TO = "accountant@office.example";
const created: string[] = [];
const left: string[] = [];
let fileStatus = 200;
let fileBytes = Buffer.alloc(0);
let gmail: Server;

function gmailAnswer(method: string, path: string, body: string): object | null {
  if (method === "POST" && path === "/gmail/v1/users/me/messages/send") {
    const { raw } = JSON.parse(body) as { raw: string };
    left.push(Buffer.from(raw, "base64url").toString("utf8"));
    return { id: `sent-${randomUUID()}`, threadId: "t-new" };
  }
  if (path.includes("/attachments/") && fileStatus === 200) {
    return { data: fileBytes.toString("base64url") };
  }
  if (path.endsWith("/profile")) return { emailAddress: "me@test.local" };
  return null;
}

/** The MIME parts of a message, decoded. */
function partsOf(mime: string): Array<{ head: string; text: string }> {
  const boundary = /boundary="?([^"\r\n;]+)/.exec(mime)?.[1];
  const raw = boundary ? mime.split(`--${boundary}`).slice(1, -1) : [mime];
  return raw.map((part) => {
    const [head, ...rest] = part.replace(/^\r?\n/, "").split(/\r?\n\r?\n/);
    const body = rest.join("\n\n");
    const text = /base64/i.test(head)
      ? Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8")
      : body;
    return { head, text };
  });
}
const lines = (text: string) => text.replace(/\r\n/g, "\n").trim();

type Provider = "GOOGLE" | "NAVER" | "ICLOUD" | "OUTLOOK";

async function seed(provider: Provider | null = null) {
  const user = await prisma.user.create({ data: { email: `fwd-${randomUUID()}@test.local` } });
  created.push(user.id);
  const expiresAt = new Date(Date.now() + 3_600_000);
  const tokens = {
    accessToken: encryptToken("token"),
    refreshToken: encryptToken("r"),
    expiresAt,
  };
  await prisma.userToken.create({ data: { userId: user.id, provider: "google", ...tokens } });
  const imap = provider === "NAVER" || provider === "ICLOUD" ? IMAP_PROVIDERS[provider] : null;
  const address = `me-${randomUUID().slice(0, 8)}@${provider === "ICLOUD" ? "icloud.com" : "naver.com"}`;
  const linked = provider
    ? await prisma.linkedInboxAccount.create({
        data: {
          userId: user.id,
          provider,
          email: address,
          ...(imap
            ? {
                imapHost: imap.defaultHost,
                imapPasswordCipher: encryptToken("app-password"),
                inboxUidValidity: "7",
              }
            : tokens),
        },
      })
    : null;
  const mail = await prisma.emailMessage.create({
    data: {
      userId: user.id,
      gmailId: imap ? `${imap.idPrefix}:${address}:101` : `g-${randomUUID()}`,
      threadId: "t-1",
      linkedInboxAccountId: linked?.id ?? null,
      from: "Seoyeon <seoyeon@partner.example>",
      to: address,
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
      partKey: "2",
      filename: "가격표.txt",
      mimeType: "text/plain",
      size: Buffer.byteLength(FILE),
    },
  });
  const token = signToken({ userId: user.id, email: user.email });
  return { user, mail, file, linked, address, token };
}

async function call(token: string, mailId: string, payload?: object) {
  const app = Fastify();
  await app.register(emailForwardRoutes({ gate: () => true }), { prefix: "/api/email" });
  try {
    return await app.inject({
      method: payload ? "POST" : "GET",
      url: `/api/email/${mailId}/forward`,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(payload ? { payload: JSON.stringify(payload) } : {}),
    });
  } finally {
    await app.close();
  }
}

async function callRoute(
  routes: (app: FastifyInstance) => Promise<void>,
  token: string,
  method: "GET" | "POST",
  path: string,
  payload?: object,
) {
  const app = Fastify();
  await app.register(routes, { prefix: "/api/email" });
  try {
    return await app.inject({
      method,
      url: `/api/email${path}`,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });
  } finally {
    await app.close();
  }
}

const receiptsOf = (userId: string) => prisma.sendReceipt.findMany({ where: { userId } });

/** Ask for the text, then forward it as the web does. */
async function forwardShown(s: Awaited<ReturnType<typeof seed>>) {
  const shown = (await call(s.token, s.mail.id)).json();
  const request = { to: TO, note: NOTE, attachmentIds: [s.file.id] };
  const res = await call(s.token, s.mail.id, { ...request, confirmedTextHash: shown.textHash });
  return { shown, res };
}

async function makeDue(userId: string) {
  const held = await prisma.heldSend.findFirstOrThrow({ where: { userId } });
  await prisma.heldSend.update({
    where: { id: held.id },
    data: { sendAt: new Date(Date.now() - 1000) },
  });
  return held;
}

/** The receipt a forward of `s` must carry, computed from the bytes the server took. */
function hashOfWire(s: Awaited<ReturnType<typeof seed>>, subject: string, mime: string): string {
  const [text, file] = partsOf(mime);
  const request: ForwardPayload = {
    gmailId: s.mail.gmailId,
    to: TO,
    note: NOTE,
    cc: [],
    bcc: [],
    attachmentIds: [s.file.id],
  };
  return forwardPayloadHash(request, {
    subject,
    body: `${lines(text.text)}\n`,
    attachments: [
      { filename: "가격표.txt", mimeType: "text/plain", content: Buffer.from(lines(file.text)) },
    ],
  });
}

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");

describePg("a forward from the web, from the route to the wire", () => {
  beforeAll(async () => {
    gmail = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const path = (req.url ?? "").split("?")[0];
        const answer = gmailAnswer(req.method ?? "", path, Buffer.concat(chunks).toString("utf8"));
        res.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify(answer ?? { error: { code: 404, message: "refused" } }));
      });
    });
    await new Promise<void>((resolve) => gmail.listen(0, "127.0.0.1", resolve));
    wire.root = `http://127.0.0.1:${(gmail.address() as AddressInfo).port}/`;
  });

  beforeEach(() => {
    vi.stubEnv("COMPOSE_V2_ENABLED", "true");
    vi.stubEnv("WEB_FORWARD_ENABLED", "true");
    vi.stubEnv("MAIL_V3", "true");
    vi.stubEnv("IMAP_SEND_ENABLED", "true");
    vi.stubEnv("ICLOUD_INBOX_ENABLED", "true");
    left.length = 0;
    fileStatus = 200;
    fileBytes = Buffer.from(FILE, "utf8");
    wire.imapPart = Buffer.from(FILE, "utf8");
  });

  afterEach(() => vi.unstubAllEnvs());

  afterAll(async () => {
    if (created.length > 0) await prisma.user.deleteMany({ where: { id: { in: created } } });
    gmail.closeAllConnections();
    await new Promise((resolve) => gmail.close(resolve));
  });

  it("waits out the undo delay, then leaves once with the text and file that were shown", async () => {
    const s = await seed();
    const { shown, res } = await forwardShown(s);

    expect(res.statusCode).toBe(202);
    expect(left).toHaveLength(0);
    expect(await receiptsOf(s.user.id)).toEqual([]);

    // The mail and its file change while it waits: what was shown still leaves.
    await prisma.emailMessage.update({ where: { id: s.mail.id }, data: { body: "changed" } });
    fileStatus = 404;
    const held = await makeDue(s.user.id);
    expect(await flushHeldSend(held.id)).toBe("sent");
    expect(await flushHeldSend(held.id)).toBe("skipped");

    expect(left).toHaveLength(1);
    const [text, file] = partsOf(left[0]);
    expect(lines(text.text)).toBe(lines(`${NOTE}\n\n${shown.text}`));
    expect(shown.text).toContain(ORIGINAL);
    expect(lines(file.text)).toBe(FILE);
    expect(decodeURIComponent(file.head)).toContain("filename*=UTF-8''가격표.txt");
    const receipts = await receiptsOf(s.user.id);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      route: "forward",
      action: "forward_external",
      status: "SENT",
      inbox: "primary",
      emailId: s.mail.id,
      payloadHash: hashOfWire(s, shown.subject, left[0]),
    });
    const after = await prisma.heldSend.findUniqueOrThrow({ where: { id: held.id } });
    expect([after.status, after.payload]).toEqual(["SENT", null]);
  });

  it("a cancelled forward never leaves and has no receipt", async () => {
    const s = await seed();
    const { res } = await forwardShown(s);

    expect(await cancelHeldSend(s.user.id, res.json().outboxId)).toEqual({ kind: "cancelled" });
    const held = await prisma.heldSend.findFirstOrThrow({ where: { userId: s.user.id } });
    expect(await flushHeldSend(held.id, { force: true })).toBe("skipped");

    expect(left).toHaveLength(0);
    expect(await receiptsOf(s.user.id)).toEqual([]);
    expect([held.status, held.payload]).toEqual(["CANCELLED", null]);
  });

  it("is refused when the mail's text changed since it was shown", async () => {
    const s = await seed();
    const { textHash } = (await call(s.token, s.mail.id)).json();
    await prisma.emailMessage.update({ where: { id: s.mail.id }, data: { body: "changed" } });

    const res = await call(s.token, s.mail.id, { to: TO, confirmedTextHash: textHash });

    expect(res.statusCode).toBe(409);
    expect(await prisma.heldSend.count({ where: { userId: s.user.id } })).toBe(0);
  });

  it("stops with an error, holding nothing, when a file cannot be read", async () => {
    fileStatus = 404;
    const s = await seed();
    const { res } = await forwardShown(s);

    expect(res.statusCode).toBe(422);
    expect(res.json().error).toContain("Nothing was sent");
    expect(res.json()).toMatchObject({ code: "FORWARD_FILE_UNREADABLE", file: "가격표.txt" });
    expect(await prisma.heldSend.count({ where: { userId: s.user.id } })).toBe(0);
    expect(left).toHaveLength(0);
  });

  it.each([
    "NAVER",
    "ICLOUD",
  ] as const)("%s: leaves from that mailbox over its own server", async (key) => {
    const provider = IMAP_PROVIDERS[key];
    const registered = provider.smtp;
    const smtp: LocalSmtp = await startLocalSmtp();
    provider.smtp = { host: "127.0.0.1", port: smtp.port, security: "starttls" };
    try {
      const s = await seed(key);
      expect(await canForwardFrom(s.user.id, s.linked?.id ?? null)).toBe(true);
      const { shown, res } = await forwardShown(s);
      expect(res.statusCode).toBe(202);
      expect(smtp.taken).toHaveLength(0);
      expect(await flushHeldSend((await makeDue(s.user.id)).id)).toBe("sent");

      expect(left).toHaveLength(0);
      expect(smtp.taken).toHaveLength(1);
      expect(smtp.taken[0]).toMatchObject({ from: s.address, to: [TO] });
      const [text, file] = partsOf(smtp.taken[0].mime);
      expect(lines(text.text)).toBe(lines(`${NOTE}\n\n${shown.text}`));
      expect(lines(file.text)).toBe(FILE);
      expect((await receiptsOf(s.user.id)).map((r) => [r.status, r.inbox, r.payloadHash])).toEqual([
        ["SENT", s.linked?.id, hashOfWire(s, shown.subject, smtp.taken[0].mime)],
      ]);
    } finally {
      provider.smtp = registered;
      await smtp.stop();
    }
  });

  it("the web's own switch is off by default and can open to a cohort; a forward sent without it still waits", async () => {
    const s = await seed();
    vi.stubEnv("WEB_FORWARD_ENABLED", "");
    expect(webForwardOpenTo(s.user.id)).toBe(false);
    expect((await call(s.token, s.mail.id)).statusCode).toBe(404);
    // The mobile app sends without the text hash and by COMPOSE_V2 alone: held as well.
    const mobile = await call(s.token, s.mail.id, { to: TO, note: NOTE });
    expect([mobile.statusCode, mobile.json().held]).toEqual([202, true]);
    expect(left).toHaveLength(0);

    vi.stubEnv("WEB_FORWARD_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", s.user.id);
    expect(webForwardOpenTo(s.user.id)).toBe(true);
    expect(webForwardOpenTo("someone-else")).toBe(false);
    vi.stubEnv("COMPOSE_V2_ENABLED", "false");
    expect(webForwardOpenTo(s.user.id)).toBe(false);
  });

  it("is not offered for Outlook, for Naver while its send is off, or for a lost inbox", async () => {
    const outlook = await seed("OUTLOOK");
    expect(await canForwardFrom(outlook.user.id, outlook.linked?.id ?? null)).toBe(false);
    expect((await call(outlook.token, outlook.mail.id)).statusCode).toBe(501);
    const naver = await seed("NAVER");
    vi.stubEnv("IMAP_SEND_ENABLED", "false");
    expect(await canForwardFrom(naver.user.id, naver.linked?.id ?? null)).toBe(false);
    expect(await canForwardFrom(naver.user.id, "gone")).toBe(false);
  });

  it("the mail's canForward follows the switch, not only the mailbox", async () => {
    const s = await seed();
    const canForward = async () =>
      (await callRoute(emailRoutes, s.token, "GET", `/${s.mail.id}`)).json().canForward;
    expect(await canForward()).toBe(true);
    vi.stubEnv("WEB_FORWARD_ENABLED", "");
    expect(await canForward()).toBe(false);
  });

  it("still forwards from Outlook for the mobile app, up to what Graph takes", async () => {
    const s = await seed("OUTLOOK");
    const graph = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(null, { status: 202 }),
    );
    vi.stubGlobal("fetch", graph);
    try {
      const res = await call(s.token, s.mail.id, { to: TO, note: NOTE });
      expect(res.statusCode).toBe(202);
      const held = await makeDue(s.user.id);
      expect(await flushHeldSend(held.id)).toBe("sent");
      const sent = graph.mock.calls.filter(([to]) => String(to).endsWith("/me/sendMail"));
      expect(sent).toHaveLength(1);
      const { message } = JSON.parse(String(sent[0][1]?.body));
      expect(message.toRecipients[0].emailAddress.address).toBe(TO);
      expect(message.body.content).toContain(ORIGINAL);

      const size = 3 * 1024 * 1024 + 1;
      await prisma.emailAttachment.update({ where: { id: s.file.id }, data: { size } });
      const large = await call(s.token, s.mail.id, { to: TO, attachmentIds: [s.file.id] });
      expect([large.statusCode, large.json().code]).toEqual([413, "FORWARD_FILES_TOO_LARGE"]);
      expect(await prisma.heldSend.count({ where: { userId: s.user.id } })).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses what can never leave instead of holding it", async () => {
    const naver = await seed("NAVER");
    vi.stubEnv("IMAP_SEND_ENABLED", "false");
    const res = await call(naver.token, naver.mail.id, { to: TO, note: NOTE });
    expect([res.statusCode, res.json().code]).toEqual([501, "FORWARD_UNSUPPORTED"]);
    expect(await prisma.heldSend.count({ where: { userId: naver.user.id } })).toBe(0);
    const send = await callRoute(registerEmailMutationsRoutes, naver.token, "POST", "/send", {
      to: TO,
      subject: "s",
      body: "b",
      linkedInboxAccountId: naver.linked?.id,
    });
    const answer = await callRoute(
      registerEmailRepliesRoutes,
      naver.token,
      "POST",
      `/${naver.mail.id}/reply`,
      { body: "b" },
    );
    const form = new FormData();
    for (const [name, value] of Object.entries({ to: TO, subject: "s", body: "b" })) {
      form.set(name, value);
    }
    form.set("linkedInboxAccountId", naver.linked?.id ?? "");
    const composed = await callRoute(
      registerEmailMutationsRoutes,
      naver.token,
      "POST",
      "/compose",
      form,
    );
    expect([send.statusCode, answer.statusCode, composed.statusCode]).toEqual([501, 501, 501]);
    expect(await prisma.heldSend.count({ where: { userId: naver.user.id } })).toBe(0);
  });

  describe("the same request sent again after a lost answer", () => {
    const ask = async (s: Awaited<ReturnType<typeof seed>>, over: object = {}) =>
      call(s.token, s.mail.id, { to: TO, note: NOTE, requestId: "request-0001", ...over });

    it("is the first held mail, before and after it left, and leaves once", async () => {
      const s = await seed();
      const [first, second] = await Promise.all([ask(s), ask(s)]);
      expect([first.statusCode, second.statusCode]).toEqual([202, 202]);
      expect(second.json()).toEqual(first.json());
      expect(await prisma.heldSend.count({ where: { userId: s.user.id } })).toBe(1);

      expect(await flushHeldSend(first.json().outboxId, { force: true })).toBe("sent");
      // Even when the mail's text or file could no longer be read.
      fileStatus = 404;
      expect((await ask(s)).json().outboxId).toBe(first.json().outboxId);
      expect(left).toHaveLength(1);
    });

    it("is another mail once anything in it changed, and never another user's", async () => {
      const s = await seed();
      const other = await seed();
      const ids = [await ask(s), await ask(s, { note: "other" }), await ask(other)].map(
        (res) => res.json().outboxId,
      );
      expect(new Set(ids).size).toBe(3);
    });

    it("can be tried again when it left at once and was refused", async () => {
      vi.stubEnv("MAIL_V3", "false");
      const s = await seed();
      const where = { userId: s.user.id };
      const [{ refreshToken, expiresAt }] = await prisma.userToken.findMany({ where });
      // Connected, but run out: a removed connection is refused before the send.
      const data = { refreshToken: null, expiresAt: new Date(0) };
      await prisma.userToken.updateMany({ where, data });
      expect((await ask(s)).statusCode).toBe(400);
      await prisma.userToken.updateMany({ where, data: { refreshToken, expiresAt } });
      expect((await ask(s)).statusCode).toBe(200);
      expect(left).toHaveLength(1);
    });

    it("answers the first result when it left at once", async () => {
      vi.stubEnv("MAIL_V3", "false");
      const s = await seed();
      const first = await ask(s);
      const second = await ask(s);
      expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
      expect(second.json()).toEqual(first.json());
      expect(left).toHaveLength(1);
    });

    it("refuses an id of the wrong shape", async () => {
      const s = await seed();
      expect((await ask(s, { requestId: "a b" })).statusCode).toBe(400);
    });
  });

  it("a large file is stored in pieces and arrives whole, one large forward at a time", async () => {
    const s = await seed();
    fileBytes = randomBytes(5 * 1024 * 1024 + 1);
    await prisma.emailAttachment.update({
      where: { id: s.file.id },
      data: { size: fileBytes.length },
    });
    const inFront = await takeAttachmentTurn(null);
    const waiting = call(s.token, s.mail.id, { to: TO, attachmentIds: [s.file.id] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await prisma.heldSend.count({ where: { userId: s.user.id } })).toBe(0);
    inFront?.();
    expect((await waiting).statusCode).toBe(202);

    expect(await flushHeldSend((await makeDue(s.user.id)).id)).toBe("sent");
    const encoded = left[0].split("\r\n\r\n").at(-1)?.split("\r\n--")[0] ?? "";
    expect(Buffer.from(encoded, "base64").equals(fileBytes)).toBe(true);
  }, 30_000);

  it("a held row of an unknown kind is refused, never sent as a reply", async () => {
    const s = await seed();
    const row = await prisma.heldSend.create({
      data: {
        userId: s.user.id,
        kind: "newer",
        payload: { emailId: s.mail.id, body: "not a reply" },
        sendAt: new Date(Date.now() - 1000),
      },
    });
    expect(await flushHeldSend(row.id)).toBe("failed");
    const after = await prisma.heldSend.findUniqueOrThrow({ where: { id: row.id } });
    expect([after.status, after.errorCode]).toEqual(["FAILED", "UNSUPPORTED"]);
    expect(left).toHaveLength(0);
  });
});
