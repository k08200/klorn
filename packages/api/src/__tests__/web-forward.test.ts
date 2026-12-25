/**
 * The web reader's Forward (app/email/[id]/_v2/forward-*): what it asks the server
 * for, what it refuses by itself, which sentence a refusal shows, and where the
 * text goes when a forward is taken back. The server half is forward-wire-pg.test.ts.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  badAddress,
  filesProblem,
  forwardErrorKey,
  forwardRequest,
} from "../../../web/src/app/email/[id]/_v2/forward-model.js";
import {
  EMPTY_FORWARD,
  forgetForwardDraft,
  forwardDraft,
  forwardRequestId,
  keepForwardDraft,
  renewForwardRequest,
  resetForwardDrafts,
  restoreForwardDraft,
  subscribeForwardReopen,
  takeForwardReopen,
} from "../../../web/src/components/mail/forward-draft-store.js";
import { hotkeyBlockReason } from "../../../web/src/lib/hotkeys.js";
import en from "../../../web/src/lib/locales/en.js";
import { clearSensitiveStorage } from "../../../web/src/lib/logout-cleanup.js";
import { MAX_FORWARD_ATTACHMENT_BYTES, MAX_FORWARD_ATTACHMENTS } from "../mail/forward.js";

const MB = 1024 * 1024;
const FILES = [
  { id: "a", size: 10 },
  { id: "b", size: 20 },
];
const DRAFT = { to: "min@office.example", cc: "", note: "FYI", leftOut: [] };

beforeEach(resetForwardDrafts);

describe("the request", () => {
  it("names every file that was not unticked, and the text that was shown", () => {
    expect(forwardRequest(DRAFT, FILES, "hash", "r")).toEqual({
      to: "min@office.example",
      note: "FYI",
      cc: [],
      attachmentIds: ["a", "b"],
      confirmedTextHash: "hash",
      requestId: "r",
    });
    expect(forwardRequest({ ...DRAFT, leftOut: ["a"] }, FILES, "h", "r").attachmentIds).toEqual([
      "b",
    ]);
  });

  it("sends further addresses as Cc, so none is lost", () => {
    const request = forwardRequest(
      { ...DRAFT, to: "a@x.example, b@x.example", cc: "c@x.example;d@x.example" },
      [],
      "h",
      "r",
    );
    expect([request.to, request.cc]).toEqual([
      "a@x.example",
      ["b@x.example", "c@x.example", "d@x.example"],
    ]);
  });
});

describe("what stops a send before it is asked for", () => {
  it("an address that cannot be one, in either field", () => {
    expect(badAddress(DRAFT)).toBeNull();
    expect(badAddress({ to: "min@office.example, kim", cc: "" })).toBe("kim");
    expect(badAddress({ to: "min@office.example", cc: "kim@office" })).toBe("kim@office");
  });

  it("the server's own file limits", () => {
    const many = Array.from({ length: MAX_FORWARD_ATTACHMENTS + 1 }, (_, i) => ({
      id: `${i}`,
      size: 1,
    }));
    expect(filesProblem(many)).toBe("tooMany");
    expect(filesProblem(many.slice(1))).toBeNull();
    expect(filesProblem([{ id: "a", size: MAX_FORWARD_ATTACHMENT_BYTES }])).toBeNull();
    expect(
      filesProblem([
        { id: "a", size: 25 * MB },
        { id: "b", size: 1 },
      ]),
    ).toBe("tooLarge");
  });
});

describe("the sentence for a refusal", () => {
  const refusal = (status: number, code?: string) =>
    new Error(`API ${status}: ${JSON.stringify({ error: "x", code })}`);

  it.each([
    [409, "FORWARD_CHANGED", "forward.error.changed"],
    [422, "FORWARD_FILE_UNREADABLE", "forward.error.file"],
    [413, "FORWARD_FILES_TOO_LARGE", "forward.error.tooLarge"],
    [502, "SEND_OUTCOME_UNKNOWN", "chat.action.sendUnknown"],
    [501, "FORWARD_UNSUPPORTED", "forward.error.unsupported"],
    [503, "FORWARD_NOT_RECORDED", "forward.error.failed"],
    [503, "FORWARD_BUSY", "forward.error.busy"],
    [400, "toString", "forward.error.failed"],
    [500, undefined, "forward.error.unclear"],
    [504, undefined, "forward.error.unclear"],
  ])("%s %s", (status, code, key) => {
    expect(forwardErrorKey(refusal(status, code))).toBe(key);
    expect((en as Record<string, string>)[key]).toBeTruthy();
  });
});

it("names the file that could not be read, when the server does", () => {
  const body = { error: "x", code: "FORWARD_FILE_UNREADABLE", file: "a.pdf" };
  const err = new Error(`API 422: ${JSON.stringify(body)}`);
  expect(forwardErrorKey(err)).toBe("forward.error.fileNamed");
});

it("says a send without any answer may have gone out", () => {
  expect(forwardErrorKey(new TypeError("Failed to fetch"))).toBe("forward.error.unclear");
});

describe("the id a forward is sent under", () => {
  it("stays the same until the outcome is known, then is a new one", () => {
    const first = forwardRequestId("m1");
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    keepForwardDraft("m1", DRAFT);
    expect(forwardRequestId("m1")).toBe(first);
    expect(forwardRequestId("m2")).not.toBe(first);
    const ends = [
      () => forgetForwardDraft("m1"),
      () => restoreForwardDraft("m1", DRAFT),
      () => renewForwardRequest("m1"),
      resetForwardDrafts,
    ];
    for (const end of ends) {
      const before = forwardRequestId("m1");
      end();
      expect(forwardRequestId("m1")).not.toBe(before);
    }
  });
});

it("signing out drops the kept text", () => {
  vi.stubGlobal("window", { localStorage: undefined });
  const storage = { length: 0, key: () => null, getItem: () => null, removeItem: () => {} };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("sessionStorage", storage);
  try {
    keepForwardDraft("m1", DRAFT);
    clearSensitiveStorage();
    expect(forwardDraft("m1")).toEqual(EMPTY_FORWARD);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("the F key", () => {
  const press = { key: "f", code: "KeyF" } as Parameters<typeof hotkeyBlockReason>[0];

  it("does nothing while typing or with the sheet open", () => {
    expect(hotkeyBlockReason(press, { tagName: "INPUT", type: "text" }, false)).toBe("typing");
    expect(hotkeyBlockReason(press, { tagName: "TEXTAREA" }, false)).toBe("typing");
    expect(hotkeyBlockReason(press, { tagName: "BODY" }, true)).toBe("modal");
    expect(hotkeyBlockReason(press, { tagName: "BODY" }, false)).toBeNull();
  });
});

describe("the kept text", () => {
  it("is kept per mail until it is sent or cancelled", () => {
    keepForwardDraft("m1", DRAFT);
    expect(forwardDraft("m1")).toEqual(DRAFT);
    expect(forwardDraft("m2")).toEqual(EMPTY_FORWARD);
    forgetForwardDraft("m1");
    expect(forwardDraft("m1")).toEqual(EMPTY_FORWARD);
  });

  it("comes back after an undo and opens its own mail's sheet once", () => {
    const heard = vi.fn();
    const stop = subscribeForwardReopen(heard);
    restoreForwardDraft("m1", DRAFT);
    stop();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(takeForwardReopen("m2")).toBe(false);
    expect(takeForwardReopen("m1")).toBe(true);
    expect(takeForwardReopen("m1")).toBe(false);
    expect(forwardDraft("m1")).toEqual(DRAFT);
  });
});
