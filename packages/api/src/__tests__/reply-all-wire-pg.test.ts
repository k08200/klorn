import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Reply all as the web sends it, from the mail's detail to the wire: the people
// the reader is shown are the people the message is addressed to, after the undo
// delay, with one receipt over all of them. Real routes, tables and googleapis;
// only Gmail is on 127.0.0.1. Skipped unless KLORN_TEST_PG_URL points at a
// database with every migration applied.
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

import {
  COMPOSE_PATH,
  replyDraftSendRequest,
  replyWithFilesForm,
} from "../../../web/src/app/email/[id]/reply-draft-send";
import { signToken } from "../auth.js";
import { encryptToken } from "../crypto-tokens.js";
import { prisma } from "../db.js";
import { sendEmailPayloadHash } from "../judge/attention-floor.js";
import { digestAttachments } from "../mail/attachment-digest.js";
import { flushHeldSend } from "../mail/send-queue.js";
import { emailRoutes } from "../routes/email.js";
import { registerEmailMutationsRoutes } from "../routes/email-mutations.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

const created: string[] = [];
const left: string[] = [];
const threads: Array<string | undefined> = [];
let gmail: Server;

async function seed(provider: "GOOGLE" | "NAVER" | "OUTLOOK" | null = null) {
  const address = `me-${randomUUID().slice(0, 8)}@studio.example`;
  const user = await prisma.user.create({ data: { email: address } });
  created.push(user.id);
  const tokens = {
    accessToken: encryptToken("token"),
    refreshToken: encryptToken("r"),
    expiresAt: new Date(Date.now() + 3_600_000),
  };
  await prisma.userToken.create({
    data: { userId: user.id, provider: "google", googleEmail: address, ...tokens },
  });
  const linked = provider
    ? await prisma.linkedInboxAccount.create({
        data: { userId: user.id, provider, email: `second-${address}`, ...tokens },
      })
    : null;
  const mail = await prisma.emailMessage.create({
    data: {
      userId: user.id,
      gmailId: `g-${randomUUID()}`,
      threadId: "t-1",
      linkedInboxAccountId: linked?.id ?? null,
      from: "Seoyeon <seoyeon@partner.example>",
      to: `${linked ? `${address}, second-${address}` : address}, Min <min@partner.example>`,
      cc: "jun@office.example, no-reply@shop.example",
      subject: "계약서 수정본",
      body: "목요일까지 확인해 주세요.",
      receivedAt: new Date(),
    },
  });
  return { user, mail, token: signToken({ userId: user.id, email: user.email }) };
}

async function call(
  routes: (app: FastifyInstance) => Promise<void>,
  token: string,
  path: string,
  payload?: object,
) {
  const app = Fastify();
  await app.register(routes, { prefix: "/api/email" });
  try {
    return await app.inject({
      method: payload ? "POST" : "GET",
      url: path,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });
  } finally {
    await app.close();
  }
}
const detailOf = async (s: Awaited<ReturnType<typeof seed>>) =>
  (await call(emailRoutes, s.token, `/api/email/${s.mail.id}`)).json();
const offerOf = async (s: Awaited<ReturnType<typeof seed>>) => (await detailOf(s)).replyAll;

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");

describePg("a reply to everyone from the web, from the detail to the wire", () => {
  beforeAll(async () => {
    gmail = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const path = (req.url ?? "").split("?")[0];
        let answer: object = {};
        if (req.method === "POST" && path.endsWith("/messages/send")) {
          const { raw, threadId } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            raw: string;
            threadId?: string;
          };
          threads.push(threadId);
          left.push(Buffer.from(raw, "base64url").toString("utf8"));
          answer = { id: `sent-${randomUUID()}`, threadId: "t-1" };
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((resolve) => gmail.listen(0, "127.0.0.1", resolve));
    wire.root = `http://127.0.0.1:${(gmail.address() as AddressInfo).port}/`;
  });

  beforeEach(() => {
    vi.stubEnv("COMPOSE_V2_ENABLED", "true");
    vi.stubEnv("REPLY_ALL_ENABLED", "true");
    vi.stubEnv("REPLY_FILES_ENABLED", "true");
    vi.stubEnv("IMAP_SEND_ENABLED", "true");
    vi.stubEnv("MAIL_V3", "true");
    vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "true");
    left.length = 0;
    threads.length = 0;
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    if (created.length > 0) await prisma.user.deleteMany({ where: { id: { in: created } } });
    gmail.closeAllConnections();
    await new Promise((resolve) => gmail.close(resolve));
  });

  it("goes to the people shown, once, in the same thread, with one receipt", async () => {
    const s = await seed("GOOGLE");
    const offer = await offerOf(s);
    expect(offer).toEqual({
      people: [
        { address: "min@partner.example", name: "Min", list: false },
        { address: "jun@office.example", name: null, list: false },
      ],
      noReply: ["no-reply@shop.example"],
      ownLeftOut: true,
      incomplete: false,
    });

    const draft = {
      to: "seoyeon@partner.example",
      subject: "Re: 계약서 수정본",
      body: "확인했습니다.",
    };
    const cc = offer.people.map((p: { address: string }) => p.address);
    const request = replyDraftSendRequest(s.mail.id, draft, { cc, bcc: ["boss@office.example"] });
    const res = await call(registerEmailMutationsRoutes, s.token, request.path, request.body);
    expect(res.statusCode).toBe(202);
    expect(left).toHaveLength(0);

    const held = await prisma.heldSend.findFirstOrThrow({ where: { userId: s.user.id } });
    await prisma.heldSend.update({
      where: { id: held.id },
      data: { sendAt: new Date(Date.now() - 1000) },
    });
    expect(await flushHeldSend(held.id)).toBe("sent");
    expect(await flushHeldSend(held.id)).toBe("skipped");

    expect(left).toHaveLength(1);
    const header = (name: string) =>
      new RegExp(`^${name}: (.*(?:\\r?\\n[ \\t].*)*)`, "im").exec(left[0])?.[1];
    expect(header("To")).toContain("seoyeon@partner.example");
    expect(header("Cc")?.match(/[^\s,<>]+@[^\s,<>]+/g)).toEqual(cc);
    expect(left[0]).not.toContain(s.user.email);
    expect(threads).toEqual(["t-1"]);
    const receipts = await prisma.sendReceipt.findMany({ where: { userId: s.user.id } });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ status: "SENT", emailId: s.mail.id });
    expect(receipts[0].payloadHash).toBe(
      sendEmailPayloadHash({ ...draft, cc, bcc: ["boss@office.example"] }),
    );
  });

  it("is offered on the primary Gmail, and not where the row lost addresses", async () => {
    expect((await offerOf(await seed())).people).toHaveLength(2);
    expect(await offerOf(await seed("NAVER"))).toBeNull();
    expect(await offerOf(await seed("OUTLOOK"))).toBeNull();
  });

  it("is not offered while either switch is off", async () => {
    const s = await seed();
    vi.stubEnv("REPLY_ALL_ENABLED", "false");
    expect(await offerOf(s)).toBeNull();
    vi.stubEnv("REPLY_ALL_ENABLED", "true");
    vi.stubEnv("COMPOSE_V2_ENABLED", "false");
    expect(await offerOf(s)).toBeNull();
  });

  it("carries its files to everyone, in the thread, with one receipt over them", async () => {
    const s = await seed("GOOGLE");
    const draft = {
      to: "seoyeon@partner.example",
      subject: "Re: 계약서 수정본",
      body: "첨부합니다.",
    };
    const extra = { cc: ["min@partner.example"], bcc: ["boss@office.example"] };
    const text = "가격표: 100부 38,000원";
    const form = replyWithFilesForm(replyDraftSendRequest(s.mail.id, draft, extra), [
      new File([text], "가격표.txt", { type: "text/plain" }),
    ]);
    const res = await call(registerEmailMutationsRoutes, s.token, COMPOSE_PATH, form);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ held: true, attachedCount: 1 });
    expect(left).toHaveLength(0);

    const held = await prisma.heldSend.findFirstOrThrow({ where: { userId: s.user.id } });
    await prisma.heldSend.update({
      where: { id: held.id },
      data: { sendAt: new Date(Date.now() - 1000) },
    });
    expect(await flushHeldSend(held.id)).toBe("sent");
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/^Cc: .*min@partner\.example/im);
    expect(left[0].replace(/\s+/g, "")).toContain(Buffer.from(text).toString("base64"));
    expect(threads).toEqual(["t-1"]);
    const receipts = await prisma.sendReceipt.findMany({ where: { userId: s.user.id } });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ status: "SENT", emailId: s.mail.id });
    expect(receipts[0].payloadHash).toBe(
      sendEmailPayloadHash({
        ...draft,
        ...extra,
        attachments: digestAttachments([
          { filename: "가격표.txt", mimeType: "text/plain", content: Buffer.from(text) },
        ]),
      }),
    );
  });

  it("offers files on Gmail and Naver, not on Outlook, and not while its switch is off", async () => {
    const offered = async (provider: Parameters<typeof seed>[0]) =>
      (await detailOf(await seed(provider))).canAttachToReply;
    expect([await offered(null), await offered("NAVER"), await offered("OUTLOOK")]).toEqual([
      true,
      true,
      false,
    ]);
    vi.stubEnv("REPLY_FILES_ENABLED", "false");
    expect(await offered(null)).toBe(false);
  });
});
