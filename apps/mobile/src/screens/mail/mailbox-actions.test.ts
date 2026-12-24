import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { mailboxErrorKey, mailboxItems } from "./mailbox-actions";

const t = (key: string) => key;

describe("mailboxItems", () => {
  it("offers nothing while the build flag is off", () => {
    expect(mailboxItems(false, false, t, { star: vi.fn(), move: vi.fn() })).toEqual([]);
  });

  it("offers star, archive and trash, and runs the one picked", () => {
    const star = vi.fn();
    const move = vi.fn();
    const items = mailboxItems(true, false, t, { star, move });
    expect(items.map((i) => i.key)).toEqual(["star", "archive", "trash"]);
    for (const item of items) item.run();
    expect(star).toHaveBeenCalledWith(true);
    expect(move.mock.calls).toEqual([["archive"], ["trash"]]);
  });

  it("a starred mail offers to remove the star", () => {
    const star = vi.fn();
    const [item] = mailboxItems(true, true, t, { star, move: vi.fn() });
    expect(item?.label).toBe("mail.action.unstar");
    item?.run();
    expect(star).toHaveBeenCalledWith(false);
  });
});

describe("mailboxErrorKey", () => {
  it("says when the account cannot do it, and otherwise names the action", () => {
    const err = (status: number) => new ApiError("http", status, "x", null);
    expect(mailboxErrorKey(err(501), "archive")).toBe("mail.error.mailboxUnsupported");
    expect(mailboxErrorKey(err(502), "archive")).toBe("mail.error.archive");
    expect(mailboxErrorKey(err(502), "trash")).toBe("mail.error.trash");
    expect(mailboxErrorKey(new Error("x"), "star")).toBe("mail.error.star");
  });
});
