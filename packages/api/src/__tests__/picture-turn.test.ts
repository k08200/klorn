/** Pictures on screen rank behind mail in the shared room (mail/attachment-turn.ts). */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PICTURE_LIMIT_MS,
  type Release,
  SMALL_MAILS_AT_ONCE,
  takeAttachmentTurn,
  takePictureTurn,
} from "../mail/attachment-turn.js";

const MB = 1024 * 1024;

describe("takePictureTurn", () => {
  const open: Release[] = [];
  beforeEach(() => vi.useFakeTimers());
  afterEach(async () => {
    while (open.length > 0) {
      for (const release of open.splice(0)) release();
      await vi.advanceTimersByTimeAsync(0);
    }
    vi.useRealTimers();
  });

  async function watch(turn: Promise<Release | null>) {
    const seen = { state: "waiting", end: () => {} };
    void turn.then((release) => {
      seen.state = release ? "started" : "refused";
      if (!release) return;
      seen.end = release;
      open.push(release);
    });
    await vi.advanceTimersByTimeAsync(0);
    return seen;
  }
  const picture = (user: string, bytes: number | null, options = {}) =>
    watch(takePictureTurn(user, bytes, options));
  const mail = (bytes: number | null) => watch(takeAttachmentTurn(bytes));
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("one at a time for each person, in both rooms, without holding up others", async () => {
    const first = await picture("a", MB);
    const second = await picture("a", 1000);
    const third = await picture("a", MB);
    const other = await picture("b", MB);
    expect([first.state, second.state, third.state, other.state]).toEqual([
      "started",
      "waiting",
      "waiting",
      "started",
    ]);
    first.end();
    await settle();
    expect([second.state, third.state].sort()).toEqual(["started", "waiting"]);
    for (const turn of [second, third]) turn.end();
    await settle();
    expect([second.state, third.state]).toEqual(["started", "started"]);
  });

  it("pictures together fill at most half of the room", async () => {
    const turns = [];
    for (const user of ["a", "b", "c", "d", "e"]) turns.push(await picture(user, 2 * MB));
    expect(turns.map((t) => t.state)).toEqual([
      "started",
      "started",
      "waiting",
      "waiting",
      "waiting",
    ]);
    // The other half is free for mail.
    expect((await mail(5 * MB)).state).toBe("started");
    turns[0].end();
    await settle();
    expect(turns[2].state).toBe("started");
  });

  it("small pictures leave half of the places of small mail", async () => {
    const turns = [];
    for (let i = 0; i < SMALL_MAILS_AT_ONCE; i += 1) turns.push(await picture(`u${i}`, 1000));
    expect(turns.filter((t) => t.state === "started")).toHaveLength(SMALL_MAILS_AT_ONCE / 2);
    expect((await mail(1000)).state).toBe("started");
  });

  it("mail that waits goes before every waiting picture", async () => {
    const sending = await mail(null);
    const waiting = await picture("a", MB);
    const next = await mail(null);
    expect([waiting.state, next.state]).toEqual(["waiting", "waiting"]);
    sending.end();
    await settle();
    expect([waiting.state, next.state]).toEqual(["waiting", "started"]);
    next.end();
    await settle();
    expect(waiting.state).toBe("started");
  });

  it("a large picture goes only when nothing else is there", async () => {
    const sending = await mail(MB);
    const large = await picture("a", 6 * MB);
    expect(large.state).toBe("waiting");
    // Mail that comes later is not held up by it.
    const later = await mail(MB);
    expect(later.state).toBe("started");
    sending.end();
    await settle();
    expect(large.state).toBe("waiting");
    later.end();
    await settle();
    expect(large.state).toBe("started");
  });

  it("ends after the limit and tells the caller, once", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const onLimit = vi.fn();
    const slow = await picture("a", null, { onLimit });
    const sending = await mail(null);
    await vi.advanceTimersByTimeAsync(PICTURE_LIMIT_MS - 1);
    expect([sending.state, onLimit.mock.calls.length]).toEqual(["waiting", 0]);
    await vi.advanceTimersByTimeAsync(1);
    expect([sending.state, onLimit.mock.calls.length]).toEqual(["started", 1]);
    slow.end();
    // Given back only once: the room still counts the mail.
    expect((await mail(null)).state).toBe("waiting");
    expect((await picture("a", 1000)).state).toBe("started");
  });

  it("leaves the line when the wait is over or the reader closed it", async () => {
    const sending = await mail(null);
    const gone = new AbortController();
    const closed = await picture("a", MB, { signal: gone.signal });
    const late = await picture("b", MB, { waitMs: 1000 });
    gone.abort();
    await vi.advanceTimersByTimeAsync(1000);
    expect([closed.state, late.state]).toEqual(["refused", "refused"]);
    sending.end();
    expect((await picture("a", MB)).state).toBe("started");
  });
});
