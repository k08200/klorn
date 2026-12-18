import { describe, expect, it } from "vitest";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from "./model";
import { loadSharedFiles } from "./shared-files";

const dataUrl = (text: string, type = "text/plain") =>
  `data:${type};base64,${Buffer.from(text).toString("base64")}`;
const ref = (name: string, text: string, type = "text/plain") => ({
  name,
  type,
  path: dataUrl(text, type),
});

describe("loadSharedFiles", () => {
  it("reads and digests each file like a device pick", async () => {
    const { files, refused } = await loadSharedFiles([ref("a.txt", "hello")], {
      native: false,
      now: 1,
    });
    expect(refused).toBeNull();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ name: "a.txt", type: "text/plain", size: 5 });
    // sha256("hello")
    expect(files[0]?.sha256).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });

  it("falls back to the blob's type and the path's name", async () => {
    const { files } = await loadSharedFiles(
      [{ name: "", type: "", path: dataUrl("x", "image/png") }],
      {
        native: false,
      },
    );
    expect(files[0]?.type).toBe("image/png");
    expect(files[0]?.name).toBeTruthy();
  });

  it("names a refused type and keeps what came before it", async () => {
    const { files, refused } = await loadSharedFiles(
      [ref("a.txt", "ok"), ref("run.exe", "MZ", "application/x-msdownload")],
      { native: false },
    );
    expect(files.map((f) => f.name)).toEqual(["a.txt"]);
    expect(refused).toBe("type");
  });

  it("holds the count cap", async () => {
    const refs = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => ref(`f${i}.txt`, "x"));
    const { files, refused } = await loadSharedFiles(refs, { native: false });
    expect(files).toHaveLength(MAX_ATTACHMENTS);
    expect(refused).toBe("count");
  });

  it("holds the size cap on the bytes that came", async () => {
    const big = new Blob([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)]);
    const { files, refused } = await loadSharedFiles(
      [{ name: "big.pdf", type: "application/pdf", path: "data:application/pdf,x" }],
      { native: false, fetch: async () => new Response(big) },
    );
    expect(files).toEqual([]);
    expect(refused).toBe("size");
  });

  it("says a file could not be read, and still brings the rest", async () => {
    const { files, refused } = await loadSharedFiles(
      [ref("a.txt", "ok"), { name: "gone.txt", type: "text/plain", path: "/not/served" }],
      { native: false },
    );
    expect(files.map((f) => f.name)).toEqual(["a.txt"]);
    expect(refused).toBe("read");
  });

  it("names the shell's cap when the files that came were fine", async () => {
    const { files, refused } = await loadSharedFiles([ref("a.txt", "ok")], {
      native: false,
      skipped: "size",
    });
    expect(files).toHaveLength(1);
    expect(refused).toBe("size");
  });

  it("decodes a percent-encoded data: URL", async () => {
    const { files } = await loadSharedFiles(
      [{ name: "n.txt", type: "text/plain", path: "data:text/plain,a%20b" }],
      { native: false },
    );
    expect(files[0]?.size).toBe(3);
  });

  it("treats a failed fetch as a read failure", async () => {
    const { files, refused } = await loadSharedFiles([ref("a.txt", "ok")], {
      native: false,
      fetch: async () => new Response(null, { status: 404 }),
    });
    expect(files).toEqual([]);
    expect(refused).toBe("read");
  });
});
