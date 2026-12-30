import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import {
  mailboxItems,
  moveErrorKey,
  moveOutcome,
  refusalKey,
  StarSync,
  starErrorKey,
} from "./mailbox-actions";

const t = (key: string) => key;

const OFF = { star: false, move: false, spam: false, block: false };

describe("mailboxItems", () => {
  it("offers nothing while the build flag is off", () => {
    expect(mailboxItems(OFF, false, t, { star: vi.fn(), move: vi.fn(), block: vi.fn() })).toEqual(
      [],
    );
  });

  it("offers star, archive and trash, and runs the one picked", () => {
    const star = vi.fn();
    const move = vi.fn();
    const items = mailboxItems({ ...OFF, star: true, move: true }, false, t, {
      star,
      move,
      block: vi.fn(),
    });
    expect(items.map((i) => i.key)).toEqual(["star", "archive", "trash"]);
    for (const item of items) item.run();
    expect(star).toHaveBeenCalledWith(true);
    expect(move.mock.calls).toEqual([["archive"], ["trash"]]);
  });

  it("a starred mail offers to remove the star", () => {
    const star = vi.fn();
    const [item] = mailboxItems({ ...OFF, star: true, move: true }, true, t, {
      star,
      move: vi.fn(),
      block: vi.fn(),
    });
    expect(item?.label).toBe("mail.action.unstar");
    item?.run();
    expect(star).toHaveBeenCalledWith(false);
  });
});

describe("spam and block", () => {
  it("each shows on its own switch and runs its own action", () => {
    const move = vi.fn();
    const block = vi.fn();
    const on = { star: vi.fn(), move, block };
    const [spam] = mailboxItems({ ...OFF, spam: true }, false, t, on);
    expect(spam?.key).toBe("spam");
    spam?.run();
    expect(move).toHaveBeenCalledWith("spam");
    const items = mailboxItems({ ...OFF, block: true }, false, t, on);
    expect(items.map((i) => i.key)).toEqual(["block"]);
    items[0]?.run();
    expect(block).toHaveBeenCalledOnce();
  });
});

describe("without the server's recorded actions", () => {
  it("offers the star only", () => {
    const items = mailboxItems({ ...OFF, star: true }, false, t, {
      star: vi.fn(),
      move: vi.fn(),
      block: vi.fn(),
    });
    expect(items.map((i) => i.key)).toEqual(["star"]);
  });
});

describe("moveOutcome", () => {
  const answer = (batchId: string | null, status: "DONE" | "FAILED" | "RUNNING", code?: string) =>
    moveOutcome({
      success: true,
      data: {
        batchId,
        status,
        succeeded: status === "DONE" ? 1 : 0,
        failed: code ? [{ id: "m1", code }] : [],
      },
    });

  it("is moved only when the server says one mail went", () => {
    expect(answer("b1", "DONE")).toEqual({ kind: "moved", batchId: "b1" });
    expect(answer("b1", "RUNNING")).toEqual({ kind: "pending" });
    expect(answer(null, "FAILED", "NOT_FOUND")).toEqual({ kind: "refused", code: "NOT_FOUND" });
    expect(answer("b1", "FAILED", "NOT_CONNECTED")).toEqual({
      kind: "refused",
      code: "NOT_CONNECTED",
    });
    expect(moveOutcome({ success: true })).toEqual({ kind: "refused", code: null });
  });
});

describe("what the user is told", () => {
  const http = (status: number) => new ApiError("http", status, "x", null);

  it("a refusal names its reason", () => {
    expect(refusalKey("NOT_FOUND", "trash")).toBe("mail.error.mailboxChanged");
    expect(refusalKey("NOT_CONNECTED", "trash")).toBe("mail.error.mailboxReconnect");
    expect(refusalKey("UNSUPPORTED", "archive")).toBe("mail.error.mailboxUnsupported");
    expect(refusalKey("SOMETHING_NEW", "archive")).toBe("mail.error.archive");
  });

  it("no answer to a move is unknown, never 'nothing changed'", () => {
    expect(moveErrorKey(new ApiError("timeout", 0, "x", null), "trash")).toBe(
      "mail.error.mailboxUnknown",
    );
    expect(moveErrorKey(http(404), "trash")).toBe("mail.error.mailboxChanged");
    expect(moveErrorKey(http(502), "trash")).toBe("mail.error.trash");
  });

  it("a star says when the account cannot do it", () => {
    expect(starErrorKey(http(501))).toBe("mail.error.mailboxUnsupported");
    expect(starErrorKey(http(502))).toBe("mail.error.star");
  });
});

describe("StarSync", () => {
  function setup() {
    const calls: Array<{ starred: boolean; ok: () => void; fail: () => void }> = [];
    const shown: boolean[] = [];
    const sync = new StarSync(
      (_id, starred) =>
        new Promise<void>((ok, reject) => {
          calls.push({ starred, ok, fail: () => reject(new Error("refused")) });
        }),
      (_id, starred) => shown.push(starred),
    );
    return { sync, calls, shown };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("sends one request at a time and ends on the last tap", async () => {
    const { sync, calls, shown } = setup();
    const first = sync.set("m1", true);
    void sync.set("m1", false);
    void sync.set("m1", true);
    void sync.set("m1", false);
    expect(calls.map((c) => c.starred)).toEqual([true]);
    calls[0]?.ok();
    await tick();
    expect(calls.map((c) => c.starred)).toEqual([true, false]);
    calls[1]?.ok();
    await first;
    expect(shown.at(-1)).toBe(false);
  });

  it("a failed later tap shows what the server really has", async () => {
    const { sync, calls, shown } = setup();
    const first = sync.set("m1", true);
    void sync.set("m1", false);
    calls[0]?.ok();
    await tick();
    calls[1]?.fail();
    await expect(first).rejects.toThrow("refused");
    expect(shown.at(-1)).toBe(true);
  });

  it("a failed tap that was already taken back is no error", async () => {
    const { sync, calls, shown } = setup();
    const first = sync.set("m1", true);
    void sync.set("m1", false);
    calls[0]?.fail();
    await expect(first).resolves.toBeUndefined();
    expect(shown.at(-1)).toBe(false);
  });
});
