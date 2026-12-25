import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LARGE_MAIL_BYTES,
  type Release,
  SHARED_ROOM_BYTES,
  SMALL_MAILS_AT_ONCE,
  TURN_LIMIT_MS,
  takeAttachmentTurn,
} from "../mail/attachment-turn.js";

const MB = 1024 * 1024;

describe("takeAttachmentTurn", () => {
  const open: Release[] = [];
  beforeEach(() => vi.useFakeTimers());
  afterEach(async () => {
    // Giving one turn back may start another.
    while (open.length > 0) {
      for (const release of open.splice(0)) release();
      await vi.advanceTimersByTimeAsync(0);
    }
    vi.useRealTimers();
  });

  /** Ask for a turn; `state` says where it stands, `end` gives the turn back. */
  async function ask(bytes: number | null, options?: { waitMs?: number; limitMs?: number }) {
    const turn = { state: "waiting", end: () => {} };
    void takeAttachmentTurn(bytes, options).then((release) => {
      turn.state = release ? "started" : "refused";
      if (!release) return;
      turn.end = release;
      open.push(release);
    });
    await vi.advanceTimersByTimeAsync(0);
    return turn;
  }
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("lets a large mail go alone, and an unknown size counts as large", async () => {
    for (const size of [LARGE_MAIL_BYTES + 1, null, Number.NaN]) {
      const first = await ask(size);
      const second = await ask(MB);
      expect([first.state, second.state]).toEqual(["started", "waiting"]);
      first.end();
      await settle();
      expect(second.state).toBe("started");
      second.end();
    }
  });

  it("lets smaller ones share the room, and no more than the room", async () => {
    const size = 4.9 * MB;
    const turns = [await ask(size), await ask(size), await ask(size), await ask(size)];
    expect(2 * size).toBeLessThanOrEqual(SHARED_ROOM_BYTES);
    expect(turns.map((t) => t.state)).toEqual(["started", "started", "waiting", "waiting"]);
    turns[0].end();
    await settle();
    expect(turns.map((t) => t.state)).toEqual(["started", "started", "started", "waiting"]);
  });

  it("keeps the order, so a large mail is not passed over", async () => {
    const small = await ask(MB);
    const large = await ask(20 * MB);
    const later = await ask(MB);
    expect([large.state, later.state]).toEqual(["waiting", "waiting"]);
    small.end();
    await settle();
    expect([large.state, later.state]).toEqual(["started", "waiting"]);
  });

  it("never holds back a mail without files to speak of", async () => {
    await ask(20 * MB);
    expect((await ask(2000)).state).toBe("started");
    expect((await ask(0)).state).toBe("started");
  });

  it("holds back the small ones only when there are very many", async () => {
    const turns = [];
    for (let i = 0; i <= SMALL_MAILS_AT_ONCE; i += 1) turns.push(await ask(2000));
    expect(turns.filter((t) => t.state === "started")).toHaveLength(SMALL_MAILS_AT_ONCE);
    turns[0].end();
    await settle();
    expect(turns.at(-1)?.state).toBe("started");
  });

  it("refuses the one that waited too long and lets those behind it go on", async () => {
    const small = await ask(MB);
    const large = await ask(20 * MB, { waitMs: 1000 });
    const later = await ask(MB);
    await vi.advanceTimersByTimeAsync(1000);
    expect([small.state, large.state, later.state]).toEqual(["started", "refused", "started"]);
  });

  it("takes the turn back from a mail that hangs, and counts its late end once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const hung = await ask(20 * MB);
    const next = await ask(20 * MB);
    await vi.advanceTimersByTimeAsync(TURN_LIMIT_MS);
    expect(next.state).toBe("started");
    hung.end();
    const third = await ask(20 * MB);
    expect(third.state).toBe("waiting");
    warn.mockRestore();
  });
});

describe("a request that brings files", () => {
  afterEach(() => vi.doUnmock("../mail/attachment-turn.js"));

  /** A real server whose limits are short; `read` counts the bodies it began to read. */
  async function server() {
    vi.resetModules();
    vi.doMock("../mail/attachment-turn.js", async (original) => ({
      ...(await original<typeof import("../mail/attachment-turn.js")>()),
      TURN_WAIT_MS: 150,
      UPLOAD_LIMIT_MS: 300,
    }));
    const { inUploadTurn, readInTime, UPLOAD_TOO_SLOW, UploadTooSlowError } = await import(
      "../mail/mail-upload.js"
    );
    const app = Fastify();
    let read = 0;
    app.addContentTypeParser("multipart/form-data", (_request, _body, done) => done(null));
    app.post("/", (request, reply) =>
      inUploadTurn(request, reply, async () => {
        read += 1;
        try {
          const bytes = await readInTime(request, async () => {
            let total = 0;
            for await (const chunk of request.raw) total += (chunk as Buffer).length;
            return total;
          });
          return { bytes };
        } catch (err) {
          if (err instanceof UploadTooSlowError) return reply.code(408).send(UPLOAD_TOO_SLOW);
          throw err;
        }
      }),
    );
    const root = await app.listen({ port: 0, host: "127.0.0.1" });
    const post = (body: BodyInit, length?: number) =>
      fetch(root, {
        method: "POST",
        headers: {
          "content-type": "multipart/form-data; boundary=x",
          ...(length === undefined ? {} : { "content-length": String(length) }),
        },
        body,
        ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
      } as RequestInit);
    return { app, post, reads: () => read };
  }
  /** A client that sends a little and then nothing more. */
  const stalled = () =>
    new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(1000)) }, { highWaterMark: 1 });

  it("cuts off a client that stalls, and the next one goes on", async () => {
    const { app, post } = await server();
    const slow = post(stalled());
    await new Promise((r) => setTimeout(r, 200));
    const next = post(new Uint8Array(6 * MB));
    const res = await slow;
    expect([res.status, (await res.json()).code]).toEqual([408, "ATTACHMENTS_TOO_SLOW"]);
    expect(await (await next).json()).toEqual({ bytes: 6 * MB });
    app.server.closeAllConnections();
    await app.close();
  });

  it("answers the one that waited too long without reading its files", async () => {
    const { app, post, reads } = await server();
    const slow = post(stalled());
    await new Promise((r) => setTimeout(r, 20));
    const res = await post(new Uint8Array(6 * MB));
    expect([res.status, res.headers.get("retry-after"), (await res.json()).code]).toEqual([
      503,
      "60",
      "ATTACHMENTS_BUSY",
    ]);
    expect(reads()).toBe(1);
    await slow;
    app.server.closeAllConnections();
    await app.close();
  });

  it("refuses more than a mail may carry before reading it", async () => {
    const { app, post, reads } = await server();
    const res = await post(new Uint8Array(25 * MB));
    expect([res.status, (await res.json()).code]).toEqual([413, "ATTACHMENTS_TOO_LARGE"]);
    expect(reads()).toBe(0);
    app.server.closeAllConnections();
    await app.close();
  });
});
