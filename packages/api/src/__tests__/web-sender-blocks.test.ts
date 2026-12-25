/**
 * Web side of sender block (packages/web/src/lib/sender-blocks.ts, PR4): shown
 * only when the server opened it to this user, addresses in bodies (never the
 * URL), each refusal mapped to its copy, and the toast saying what happened to
 * the mail already in Klorn.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BlockCreated,
  blockedToast,
  blockedToastTone,
  blockMovedExisting,
  blockSender,
  blockTarget,
  blockWarningKeys,
  offersRestore,
  previewSenderBlock,
  senderBlockFailureKey,
  senderBlockVisible,
  unblockSender,
} from "../../../web/src/lib/sender-blocks";

const BLOCK = {
  id: "blk-1",
  scope: "SENDER" as const,
  value: "news@shop.example",
  mode: "SPAM" as const,
  source: "UI",
  appliedCount: 0,
  lastAppliedAt: null,
  createdAt: "2026-12-05T00:00:00.000Z",
};

describe("senderBlockVisible", () => {
  it("is true only when /me says the feature is open to this user", () => {
    expect(senderBlockVisible({ senderBlock: true })).toBe(true);
    expect(senderBlockVisible({ senderBlock: false })).toBe(false);
    expect(senderBlockVisible({})).toBe(false);
    expect(senderBlockVisible(null)).toBe(false);
  });
});

describe("requests", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: { ok: 1 } }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the mail id in the body, never an address in the URL", async () => {
    await previewSenderBlock("e1");
    await blockSender({ scope: "DOMAIN", emailId: "e1", mode: "ARCHIVE", applyToExisting: false });
    const [previewUrl, previewInit] = fetchMock.mock.calls[0];
    expect(String(previewUrl)).toMatch(/\/api\/email\/senders\/blocks\/preview$/);
    expect(JSON.parse(previewInit.body)).toEqual({ emailId: "e1" });
    const [blockUrl, blockInit] = fetchMock.mock.calls[1];
    expect(String(blockUrl)).toMatch(/\/api\/email\/senders\/blocks$/);
    expect(blockInit.method).toBe("POST");
    expect(JSON.parse(blockInit.body)).toEqual({
      scope: "DOMAIN",
      emailId: "e1",
      mode: "ARCHIVE",
      applyToExisting: false,
    });
  });

  it("unblocks by id, asking for the restore only when ticked", async () => {
    await unblockSender("blk-1", false);
    await unblockSender("blk-1", true);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/blocks\/blk-1$/);
    expect(String(fetchMock.mock.calls[1][0])).toMatch(/\/blocks\/blk-1\?restoreMoved=true$/);
    expect(fetchMock.mock.calls[1][1].method).toBe("DELETE");
  });

  it("answers the server's fixed code on a refusal", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, code: "PUBLIC_DOMAIN" }), { status: 400 }),
    );
    expect(await previewSenderBlock("e1")).toEqual({
      ok: false,
      status: 400,
      code: "PUBLIC_DOMAIN",
    });
  });
});

describe("senderBlockFailureKey", () => {
  it.each([
    [{ status: 400, code: "PUBLIC_DOMAIN" }, "senderBlock.error.publicDomain"],
    [{ status: 400, code: "OWN_ADDRESS" }, "senderBlock.error.ownAddress"],
    [{ status: 409, code: "TOO_MANY_BLOCKS" }, "senderBlock.error.tooMany"],
    [{ status: 404, code: "NOT_FOUND" }, "senderBlock.error.notFound"],
    [{ status: 429, code: null }, "senderBlock.error.rateLimited"],
    [{ status: 404, code: null }, "senderBlock.error.failed"],
    [{ status: 500, code: "SOMETHING_NEW" }, "senderBlock.error.failed"],
  ])("maps %o to %s", (reply, key) => {
    expect(senderBlockFailureKey(reply)).toBe(key);
  });
});

describe("blockedToast", () => {
  it("says what happened to the mail already in Klorn", () => {
    expect(blockedToast({ block: BLOCK, existing: null })).toEqual({
      key: "senderBlock.done",
      vars: { target: "news@shop.example" },
    });
    expect(
      blockedToast({
        block: BLOCK,
        existing: { status: "DONE", requested: 3, succeeded: 3 },
      }),
    ).toEqual({ key: "senderBlock.done.moved", vars: { target: "news@shop.example", count: "3" } });
    expect(
      blockedToast({
        block: { ...BLOCK, scope: "DOMAIN", value: "shop.example" },
        existing: { status: "RUNNING", requested: 340, succeeded: 0 },
      }),
    ).toEqual({ key: "senderBlock.done.running", vars: { target: "@shop.example", count: "340" } });
    expect(blockedToast({ block: BLOCK, existing: { status: "BUSY" } }).key).toBe(
      "senderBlock.done.busy",
    );
    expect(blockedToast({ block: BLOCK, existing: { status: "ERROR" } }).key).toBe(
      "senderBlock.done.existingFailed",
    );
  });

  it("shows a domain block as @domain", () => {
    expect(blockTarget({ scope: "DOMAIN", value: "shop.example" })).toBe("@shop.example");
    expect(blockTarget({ scope: "SENDER", value: "a@shop.example" })).toBe("a@shop.example");
  });
});

describe("blockMovedExisting (the reader goes back to the list)", () => {
  it("is true only when the mail already here moved or is moving", () => {
    const with_ = (existing: Parameters<typeof blockMovedExisting>[0]["existing"]) =>
      blockMovedExisting({ block: BLOCK, existing });
    expect(with_({ status: "DONE", requested: 2, succeeded: 2 })).toBe(true);
    expect(with_({ status: "PARTIAL", requested: 2, succeeded: 1 })).toBe(true);
    expect(with_({ status: "RUNNING", requested: 150, succeeded: 0 })).toBe(true);
    expect(with_({ status: "FAILED", requested: 2, succeeded: 0 })).toBe(false);
    expect(with_({ status: "NONE" })).toBe(false);
    expect(with_({ status: "BUSY" })).toBe(false);
    expect(with_(null)).toBe(false);
  });
});

describe("blockWarningKeys", () => {
  const side = (customer?: boolean) => ({
    value: "a@b.example",
    count: 1,
    truncated: false,
    blockId: null,
    ...(customer === undefined ? {} : { customer }),
  });

  it("warns for the side that is chosen, and for a shared address", () => {
    const preview = { sender: side(false), domain: side(true), sharedAddress: false };
    expect(blockWarningKeys(preview, preview.sender)).toEqual([]);
    expect(blockWarningKeys(preview, preview.domain)).toEqual(["senderBlock.sheet.warn.customer"]);
    expect(blockWarningKeys({ ...preview, sharedAddress: true }, preview.sender)).toEqual([
      "senderBlock.sheet.warn.shared",
    ]);
  });

  it("says nothing before the preview, or for an older API", () => {
    expect(blockWarningKeys(null, null)).toEqual([]);
    const old = { sender: side(), domain: null };
    expect(blockWarningKeys(old, old.sender)).toEqual([]);
  });
});

describe("blockedToastTone", () => {
  it("is a success only when nothing was left behind", () => {
    const tone = (existing: BlockCreated["existing"]) =>
      blockedToastTone({ block: BLOCK, existing });
    expect(tone(null)).toBe("success");
    expect(tone({ status: "NONE" })).toBe("success");
    expect(tone({ status: "DONE", requested: 1, succeeded: 1 })).toBe("success");
    expect(tone({ status: "RUNNING", requested: 200, succeeded: 0 })).toBe("info");
    expect(tone({ status: "BUSY" })).toBe("info");
    expect(tone({ status: "FAILED", requested: 1, succeeded: 0 })).toBe("error");
    expect(tone({ status: "ERROR" })).toBe("error");
  });
});

describe("offersRestore", () => {
  it("offers the way back unless there is nothing to bring back", () => {
    const blockWith = (restorable?: number) => ({ ...BLOCK, restorable }) as BlockCreated["block"];
    expect(offersRestore(blockWith(3))).toBe(true);
    expect(offersRestore(blockWith(0))).toBe(false);
    expect(offersRestore(blockWith(undefined))).toBe(true);
    expect(offersRestore(null)).toBe(false);
  });
});
