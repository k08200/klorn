import { describe, expect, it } from "vitest";
import { valueShot } from "../app/requests";
import { SHARE_MAX_AGE_MS, SHARE_MAX_BODY, SHARE_MAX_SUBJECT, sharedContent } from "./share-intake";

describe("sharedContent", () => {
  it("puts the link under the text", () => {
    expect(sharedContent({ text: "Look", url: "https://a.example/x", subject: " Title " })).toEqual(
      {
        subject: "Title",
        body: "Look\n\nhttps://a.example/x",
      },
    );
  });

  it("does not repeat a link the text already carries", () => {
    expect(sharedContent({ text: "See https://a.example/x", url: "https://a.example/x" })).toEqual({
      subject: "",
      body: "See https://a.example/x",
    });
  });

  it("takes a link alone", () => {
    expect(sharedContent({ url: "https://a.example/" })?.body).toBe("https://a.example/");
  });

  it("drops links that are not web links", () => {
    expect(sharedContent({ url: "javascript:alert(1)" })).toBeNull();
    expect(sharedContent({ text: "hi", url: "file:///etc/passwd" })?.body).toBe("hi");
  });

  it("returns null for nothing to write", () => {
    expect(sharedContent(null)).toBeNull();
    expect(sharedContent("text")).toBeNull();
    expect(sharedContent({ text: "  ", subject: "\n" })).toBeNull();
    expect(sharedContent({ text: 42 })).toBeNull();
  });

  it("folds the subject onto one line and clamps both fields", () => {
    const c = sharedContent({
      subject: `a\nb${"s".repeat(SHARE_MAX_SUBJECT)}`,
      text: "t".repeat(SHARE_MAX_BODY + 10),
    });
    expect(c?.subject.startsWith("a b")).toBe(true);
    expect(c?.subject).toHaveLength(SHARE_MAX_SUBJECT);
    expect(c?.body).toHaveLength(SHARE_MAX_BODY);
  });

  it("drops a share older than a day", () => {
    const now = 10 * SHARE_MAX_AGE_MS;
    expect(sharedContent({ text: "x", at: now - SHARE_MAX_AGE_MS - 1 }, now)).toBeNull();
    expect(sharedContent({ text: "x", at: now - 1000 }, now)?.body).toBe("x");
  });
});

describe("valueShot", () => {
  it("hands the value over once and tells listeners", () => {
    const shot = valueShot<string>();
    let heard = 0;
    const off = shot.on(() => heard++);
    shot.request("a");
    expect(heard).toBe(1);
    expect(shot.take()).toBe("a");
    expect(shot.take()).toBeNull();
    off();
    shot.request("b");
    expect(heard).toBe(1);
    expect(shot.take()).toBe("b");
  });
});
