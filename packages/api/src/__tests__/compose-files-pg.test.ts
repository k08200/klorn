import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A new mail with files, from the route through the held row to the wire. However
// its files are stored, the message that leaves is byte for byte the one the
// whole-row way gave. Real routes, tables and googleapis; Gmail is on 127.0.0.1.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration.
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

import { signToken } from "../auth.js";
import { encryptToken } from "../crypto-tokens.js";
import { prisma } from "../db.js";
import { LARGE_MAIL_BYTES, type Release, takeAttachmentTurn } from "../mail/attachment-turn.js";
import { heldFileBytes, holdFiles } from "../mail/held-files.js";
import { buildPlainTextMime } from "../mail/outbound-message.js";
import { cancelHeldSend, flushHeldSend } from "../mail/send-queue.js";
import { registerEmailMutationsRoutes } from "../routes/email-mutations.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

const TO = "accountant@office.example";
const SUBJECT = "계약서 수정본 📎 合同";
// CRLF, as every browser sends a form's text.
const BODY = "안녕하세요,\r\n첨부를 확인해 주세요.\r\n谢谢 😀";
const created: string[] = [];
const left: Buffer[] = [];
let gmail: Server;

interface TestFile {
  filename: string;
  mimeType: string;
  content: Buffer;
}
const file = (filename: string, bytes: number): TestFile => ({
  filename,
  mimeType: "application/pdf",
  content: randomBytes(bytes),
});

async function seed() {
  const user = await prisma.user.create({ data: { email: `files-${randomUUID()}@test.local` } });
  created.push(user.id);
  await prisma.userToken.create({
    data: {
      userId: user.id,
      provider: "google",
      accessToken: encryptToken("token"),
      refreshToken: encryptToken("r"),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  return { user, token: signToken({ userId: user.id, email: user.email }) };
}

async function compose(token: string, files: TestFile[]) {
  const app = Fastify();
  await app.register(registerEmailMutationsRoutes);
  const root = await app.listen({ port: 0, host: "127.0.0.1" });
  const form = new FormData();
  form.set("to", TO);
  form.set("subject", SUBJECT);
  form.set("body", BODY);
  for (const f of files) {
    form.append("files", new Blob([new Uint8Array(f.content)], { type: f.mimeType }), f.filename);
  }
  try {
    const res = await fetch(`${root}/compose`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    });
    return { status: res.status, body: await res.json() };
  } finally {
    await app.close();
  }
}

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");

describePg("a new mail with files, from the route to the wire", () => {
  beforeAll(async () => {
    gmail = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const { raw } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { raw: string };
        left.push(Buffer.from(raw, "base64url"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: `sent-${randomUUID()}`, threadId: "t" }));
      });
    });
    await new Promise<void>((resolve) => gmail.listen(0, "127.0.0.1", resolve));
    wire.root = `http://127.0.0.1:${(gmail.address() as AddressInfo).port}/`;
  });
  beforeEach(() => {
    vi.stubEnv("MAIL_V3", "true");
    left.length = 0;
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    if (created.length > 0) await prisma.user.deleteMany({ where: { id: { in: created } } });
    gmail.closeAllConnections();
    await new Promise((resolve) => gmail.close(resolve));
  });

  /** The message the old builder makes of the same mail, with the boundary that left. */
  function expected(files: TestFile[], sent: Buffer): Buffer {
    const boundary = /boundary="([^"]+)"/.exec(sent.toString("latin1"))?.[1];
    const mime = buildPlainTextMime(TO, SUBJECT, BODY, files);
    const own = /boundary="([^"]+)"/.exec(mime)?.[1];
    return Buffer.from(own && boundary ? mime.replaceAll(own, boundary) : mime, "utf8");
  }

  it.each([
    ["no file", []],
    ["a small file", [file("가격표 📎.pdf", 5000)]],
    [
      "several files, one empty",
      [file("a.pdf", 1_000_001), file("empty.pdf", 0), file("b.pdf", 7)],
    ],
    ["a large file", [file("큰 파일.pdf", LARGE_MAIL_BYTES + 12_345)]],
  ])("%s leaves as the same bytes", async (_name, files) => {
    const s = await seed();
    const res = await compose(s.token, files);
    expect([res.status, res.body.attachedCount]).toEqual([202, files.length]);
    expect(await heldFileBytes(res.body.outboxId)).toBe(
      files.reduce((sum, f) => sum + f.content.length, 0),
    );
    const row = await prisma.heldSend.findUniqueOrThrow({ where: { id: res.body.outboxId } });
    // The stored files read the same whichever way they were written.
    expect((row.payload as { attachments: unknown }).attachments).toEqual(
      holdFiles(files).map((f) => ({ ...f })),
    );
    expect(await flushHeldSend(row.id, { force: true })).toBe("sent");
    expect(left).toHaveLength(1);
    expect(left[0].equals(expected(files, left[0]))).toBe(true);
    const after = await prisma.heldSend.findUniqueOrThrow({ where: { id: row.id } });
    expect([after.status, after.payload]).toEqual(["SENT", null]);
  });

  it("sends a mail held before the files' weight was stored", async () => {
    const s = await seed();
    const files = [file("old.pdf", 300_000)];
    const row = await prisma.heldSend.create({
      data: {
        userId: s.user.id,
        kind: "compose",
        status: "HELD",
        sendAt: new Date(),
        payload: { to: TO, subject: SUBJECT, body: BODY, attachments: holdFiles(files) },
      },
    });
    expect(await heldFileBytes(row.id)).toBeGreaterThan(300_000);
    expect(await flushHeldSend(row.id)).toBe("sent");
    expect(left[0].equals(expected(files, left[0]))).toBe(true);
  });

  it("can still be taken back while it waits for its turn", async () => {
    const s = await seed();
    const res = await compose(s.token, [file("a.pdf", LARGE_MAIL_BYTES + 1)]);
    const release = (await takeAttachmentTurn(null)) as Release;
    const flushing = flushHeldSend(res.body.outboxId, { force: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await cancelHeldSend(s.user.id, res.body.outboxId)).toEqual({ kind: "cancelled" });
    release();
    expect(await flushing).toBe("skipped");
    expect(left).toHaveLength(0);
  });
});
