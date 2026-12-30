/**
 * GET /api/email/:id/attachments/:attachmentId/view: dark while off, the
 * caller's own row only, checked bytes only, and one turn that is given back
 * however the request ends.
 */

import { get, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchStoredAttachmentBytes = vi.hoisted(() => vi.fn());
const findFirst = vi.hoisted(() => vi.fn());
const takePictureTurn = vi.hoisted(() => vi.fn());
const release = vi.hoisted(() => vi.fn());

vi.mock("../mail/attachment-bytes.js", () => ({ fetchStoredAttachmentBytes }));
vi.mock("../mail/attachment-turn.js", () => ({ takePictureTurn, TURN_WAIT_MS: 20_000 }));
vi.mock("../auth.js", () => ({ requireAuth: async () => {}, getUserId: () => "user-1" }));
vi.mock("../db.js", () => ({ prisma: { emailAttachment: { findFirst } } }));
vi.mock("../routes/email.js", () => ({ safeAttachmentFilename: (name: string) => name }));

import { registerAttachmentViewRoute } from "../routes/email-attachment-view.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const ROW = {
  id: "a1",
  filename: "사진.png",
  mimeType: "image/png",
  size: PNG.length,
  gmailAttachmentId: "2",
  partKey: "2",
  email: { gmailId: "g1", linkedInboxAccountId: null, messageIdHeader: null },
};

async function view() {
  const app = Fastify();
  await app.register(async (scope) => registerAttachmentViewRoute(scope), { prefix: "/api/email" });
  const res = await app.inject({ method: "GET", url: "/api/email/e1/attachments/a1/view" });
  await app.close();
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ATTACHMENT_VIEW_ENABLED = "true";
  findFirst.mockResolvedValue(ROW);
  takePictureTurn.mockResolvedValue(release);
  fetchStoredAttachmentBytes.mockResolvedValue({ ok: true, bytes: PNG });
});
afterEach(() => {
  delete process.env.ATTACHMENT_VIEW_ENABLED;
  delete process.env.PDF_VIEW_ENABLED;
  delete process.env.ROLLOUT_COHORT_USER_IDS;
});

describe("the switch", () => {
  it("is off by default: no route, no read", async () => {
    delete process.env.ATTACHMENT_VIEW_ENABLED;
    expect((await view()).statusCode).toBe(404);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("in cohort mode answers only the cohort", async () => {
    process.env.ATTACHMENT_VIEW_ENABLED = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
    expect((await view()).statusCode).toBe(404);
    process.env.ROLLOUT_COHORT_USER_IDS = "user-1";
    expect((await view()).statusCode).toBe(200);
  });
});

describe("a picture", () => {
  it("is served by what its bytes are, and never as a page", async () => {
    findFirst.mockResolvedValue({ ...ROW, mimeType: "image/jpeg" });
    const res = await view();
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-disposition"]).toMatch(/^attachment/);
    expect(res.rawPayload.equals(PNG)).toBe(true);
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ id: "a1", userId: "user-1" });
    expect(takePictureTurn).toHaveBeenCalledWith("user-1", PNG.length, expect.anything());
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("another user's file is not found", async () => {
    findFirst.mockResolvedValue(null);
    expect((await view()).statusCode).toBe(404);
    expect(takePictureTurn).not.toHaveBeenCalled();
  });
});

describe("a PDF", () => {
  const PDF_ROW = { ...ROW, filename: "계약서.pdf", mimeType: "application/pdf", size: 9 };
  beforeEach(() => {
    findFirst.mockResolvedValue(PDF_ROW);
    fetchStoredAttachmentBytes.mockResolvedValue({ ok: true, bytes: Buffer.from("%PDF-1.7\n") });
  });

  it("needs its own switch, and the one for pictures", async () => {
    expect((await view()).statusCode).toBe(415);
    expect(fetchStoredAttachmentBytes).not.toHaveBeenCalled();
    process.env.PDF_VIEW_ENABLED = "true";
    delete process.env.ATTACHMENT_VIEW_ENABLED;
    expect((await view()).statusCode).toBe(404);
  });

  it("is served as a PDF to save, not to open", async () => {
    process.env.PDF_VIEW_ENABLED = "true";
    const res = await view();
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toMatch(/^attachment/);
  });

  it("another kind of file with a PDF name is refused, a picture too", async () => {
    process.env.PDF_VIEW_ENABLED = "true";
    for (const bytes of [Buffer.from("<html>"), PNG]) {
      fetchStoredAttachmentBytes.mockResolvedValue({ ok: true, bytes });
      expect((await view()).statusCode).toBe(415);
    }
  });
});

describe("a refusal", () => {
  it("a page or an SVG that calls itself a picture is not served", async () => {
    for (const text of ["<html><script>1</script>", "<svg onload='1'/>"]) {
      fetchStoredAttachmentBytes.mockResolvedValue({ ok: true, bytes: Buffer.from(text) });
      const res = await view();
      expect(res.statusCode).toBe(415);
      expect(res.json().code).toBe("NOT_VIEWABLE");
    }
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("a file of another kind is refused before it is fetched", async () => {
    findFirst.mockResolvedValue({ ...ROW, filename: "a.svg", mimeType: "image/svg+xml" });
    expect((await view()).statusCode).toBe(415);
    expect(fetchStoredAttachmentBytes).not.toHaveBeenCalled();
  });

  it("too many bytes, stated or found, and too many pixels", async () => {
    findFirst.mockResolvedValue({ ...ROW, size: 16 * 1024 * 1024 });
    expect((await view()).statusCode).toBe(413);
    expect(fetchStoredAttachmentBytes).not.toHaveBeenCalled();

    findFirst.mockResolvedValue({ ...ROW, size: null });
    const bytes = Buffer.concat([PNG, Buffer.alloc(16 * 1024 * 1024)]);
    fetchStoredAttachmentBytes.mockResolvedValue({ ok: true, bytes });
    expect((await view()).statusCode).toBe(413);

    const huge = Buffer.from(PNG);
    huge.writeUInt32BE(50_000, 16);
    huge.writeUInt32BE(50_000, 20);
    fetchStoredAttachmentBytes.mockResolvedValue({ ok: true, bytes: huge });
    const res = await view();
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe("TOO_LARGE_TO_VIEW");
  });

  it("busy: says so and fetches nothing", async () => {
    takePictureTurn.mockResolvedValue(null);
    const res = await view();
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("VIEW_BUSY");
    expect(fetchStoredAttachmentBytes).not.toHaveBeenCalled();
  });

  it("the turn ends while the mailbox is slow: busy, at once", async () => {
    takePictureTurn.mockImplementation(async (_user, _size, { onLimit }) => {
      setTimeout(onLimit, 10);
      return release;
    });
    fetchStoredAttachmentBytes.mockReturnValue(new Promise(() => {}));
    const res = await view();
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("VIEW_BUSY");
    // The read is told to stop, not left running.
    expect(fetchStoredAttachmentBytes.mock.calls[0][2].signal.aborted).toBe(true);
  });

  it("a reader too slow for the turn is cut off, and holds it until then", async () => {
    let onLimit = () => {};
    takePictureTurn.mockImplementation(async (_user, _size, options) => {
      onLimit = options.onLimit;
      return release;
    });
    findFirst.mockResolvedValue({ ...ROW, size: null });
    const bytes = Buffer.concat([PNG, Buffer.alloc(14 * 1024 * 1024)]);
    fetchStoredAttachmentBytes.mockResolvedValue({ ok: true, bytes });
    const app = Fastify();
    await app.register(async (scope) => registerAttachmentViewRoute(scope), {
      prefix: "/api/email",
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      get({ port, host: "127.0.0.1", path: "/api/email/e1/attachments/a1/view" }, resolve).on(
        "error",
        reject,
      );
    });
    res.pause();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(release).not.toHaveBeenCalled();

    const ended = new Promise((resolve) => res.once("error", resolve));
    onLimit();
    res.resume();
    await ended;
    expect(res.complete).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("gives the turn back when the mailbox refuses or throws", async () => {
    fetchStoredAttachmentBytes.mockResolvedValue({ ok: false, status: 409, error: "x" });
    expect((await view()).statusCode).toBe(409);
    fetchStoredAttachmentBytes.mockRejectedValue(new Error("gone"));
    expect((await view()).statusCode).toBe(500);
    expect(release).toHaveBeenCalledTimes(2);
  });
});
