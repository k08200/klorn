import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ComposeDraft,
  forgetComposeDraft,
  hasContent,
  keepComposeDraft,
  markComposeDraftSending,
  openComposeDraft,
  resetComposeDrafts,
} from "../../../web/src/components/mail/compose-draft-store";
import { clearSensitiveStorage } from "../../../web/src/lib/logout-cleanup";

const mail = (over: Partial<ComposeDraft> = {}): ComposeDraft => ({
  from: null,
  to: "",
  subject: "",
  body: "",
  files: [],
  ...over,
});

describe("compose draft store (#2114)", () => {
  beforeEach(resetComposeDrafts);
  afterEach(() => vi.unstubAllGlobals());

  it("counts any field or an attachment as content, but not a From or blanks", () => {
    expect(hasContent(mail({ from: "linked-1", to: "  ", body: "\n" }))).toBe(false);
    expect(hasContent(mail({ to: "a@example.com" }))).toBe(true);
    expect(hasContent(mail({ subject: "Hi" }))).toBe(true);
    expect(hasContent(mail({ body: "Hello" }))).toBe(true);
    expect(hasContent(mail({ files: [new File(["x"], "x.txt")] }))).toBe(true);
  });

  it("reopens a closed mail as it was, attachments included", () => {
    const file = new File(["x"], "x.txt");
    const { id } = openComposeDraft();
    keepComposeDraft(id, mail({ body: "Hel" }));
    keepComposeDraft(id, mail({ body: "Hello", files: [file] }));
    expect(openComposeDraft()).toEqual({ id, draft: mail({ body: "Hello", files: [file] }) });
  });

  it("starts empty after the mail is sent, discarded or emptied by hand", () => {
    const { id } = openComposeDraft();
    keepComposeDraft(id, mail({ body: "Hello" }));
    forgetComposeDraft(id);
    expect(openComposeDraft().draft).toEqual(mail());
    keepComposeDraft(id, mail({ body: "Hello" }));
    keepComposeDraft(id, mail());
    expect(openComposeDraft().draft).toEqual(mail());
  });

  it("an undone send opens first and does not replace the mail being written", () => {
    const sent = openComposeDraft().id;
    const writing = openComposeDraft().id;
    expect(writing).not.toBe(sent);
    keepComposeDraft(writing, mail({ body: "second" }));
    keepComposeDraft(sent, mail({ body: "undone" }));
    keepComposeDraft(writing, mail({ body: "second, edited" }));
    expect(openComposeDraft().draft.body).toBe("undone");
    forgetComposeDraft(sent);
    expect(openComposeDraft().draft.body).toBe("second, edited");
  });

  it("does not reopen a mail while it is being sent, but keeps it if the send fails", () => {
    const { id } = openComposeDraft();
    keepComposeDraft(id, mail({ body: "Hello" }));
    markComposeDraftSending(id, true);
    expect(openComposeDraft().draft).toEqual(mail());
    markComposeDraftSending(id, false);
    expect(openComposeDraft()).toEqual({ id, draft: mail({ body: "Hello" }) });
  });

  it("sign-out drops every unsent mail", () => {
    const storage = { length: 0, key: () => null, removeItem: () => {} };
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    const { id } = openComposeDraft();
    keepComposeDraft(id, mail({ body: "Hello" }));
    clearSensitiveStorage();
    expect(openComposeDraft().draft).toEqual(mail());
  });
});
