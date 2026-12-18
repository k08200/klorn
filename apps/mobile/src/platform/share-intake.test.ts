import { Capacitor } from "@capacitor/core";
import { describe, expect, it, vi } from "vitest";
import { valueShot } from "../app/requests";
import {
  SHARE_MAX_AGE_MS,
  SHARE_MAX_BODY,
  SHARE_MAX_FILES,
  SHARE_MAX_SUBJECT,
  sharedContent,
  sharedFileSource,
} from "./share-intake";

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

describe("shared files", () => {
  const file = (n: number) => ({
    name: `f${n}.pdf`,
    type: "application/pdf",
    path: `/tmp/f${n}.pdf`,
  });

  it("takes files alone, with no text", () => {
    expect(sharedContent({ files: [file(1)] })).toEqual({
      subject: "",
      body: "",
      files: [file(1)],
    });
  });

  it("keeps text and files together", () => {
    const shared = sharedContent({ text: "Here", files: [file(1), file(2)] });
    expect(shared?.body).toBe("Here");
    expect(shared?.files).toHaveLength(2);
  });

  it("leaves `files` off when none came", () => {
    expect(sharedContent({ text: "hi", files: [] })).not.toHaveProperty("files");
  });

  it("drops entries without a path and caps the count", () => {
    const many = Array.from({ length: SHARE_MAX_FILES + 3 }, (_, i) => file(i));
    const shared = sharedContent({ files: [{ name: "x" }, null, "junk", ...many] });
    expect(shared?.files).toHaveLength(SHARE_MAX_FILES);
    expect(shared?.files?.[0]).toEqual(file(0));
    expect(sharedContent({ files: [{ name: "x", path: "  " }] })).toBeNull();
  });

  it("carries the shell's cap note, even when no file fit", () => {
    expect(sharedContent({ skipped: "size" })).toEqual({ subject: "", body: "", skipped: "size" });
    expect(sharedContent({ files: [file(1)], skipped: "count" })?.skipped).toBe("count");
    expect(sharedContent({ text: "hi", skipped: "other" })).not.toHaveProperty("skipped");
    expect(sharedContent({ skipped: "other" })).toBeNull();
  });

  it("clamps the name and tolerates a missing type", () => {
    const shared = sharedContent({ files: [{ name: "a".repeat(400), path: "/tmp/a" }] });
    expect(shared?.files?.[0]?.name).toHaveLength(255);
    expect(shared?.files?.[0]?.type).toBe("");
  });
});

describe("sharedFileSource", () => {
  it("serves an app-local path through Capacitor on native", () => {
    const convert = vi
      .spyOn(Capacitor, "convertFileSrc")
      .mockImplementation(
        (p) => `capacitor://localhost/_capacitor_file_${p.replace("file://", "")}`,
      );
    expect(sharedFileSource("/data/cache/klorn-share/a.pdf", true)).toBe(
      "capacitor://localhost/_capacitor_file_/data/cache/klorn-share/a.pdf",
    );
    expect(convert).toHaveBeenLastCalledWith("file:///data/cache/klorn-share/a.pdf");
    expect(sharedFileSource("file:///tmp/b.png", true)).not.toBeNull();
    convert.mockRestore();
  });

  it("refuses relative paths and other schemes on native", () => {
    expect(sharedFileSource("tmp/a.pdf", true)).toBeNull();
    expect(sharedFileSource("https://a.example/a.pdf", true)).toBeNull();
    expect(sharedFileSource("data:text/plain,hi", true)).toBeNull();
  });

  it("takes only data: URLs in a browser", () => {
    expect(sharedFileSource("data:text/plain,hi", false)).toBe("data:text/plain,hi");
    expect(sharedFileSource("/tmp/a.pdf", false)).toBeNull();
    expect(sharedFileSource("https://a.example/a.pdf", false)).toBeNull();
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
