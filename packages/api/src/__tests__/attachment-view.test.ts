/** What may be shown on screen, by the file's own first bytes (mail/attachment-view.ts). */

import { describe, expect, it } from "vitest";
import {
  isPdf,
  looksLikePdf,
  looksViewable,
  MAX_VIEW_BYTES,
  readPicture,
} from "../mail/attachment-view.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const GIF = Buffer.from("R0lGODlhAgADAIAAAAAAAP///yH5BAEAAAAALAAAAAACAAMAAAIDhH8FADs=", "base64");

/** SOI, an APP0 segment, a DHT (not a frame header), then the frame header. */
function jpeg(width: number, height: number, sof = 0xc0): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]);
  const dht = Buffer.from([0xff, 0xc4, 0x00, 0x03, 0x00]);
  const frame = Buffer.from([0xff, 0xff, sof, 0x00, 0x0b, 0x08, 0, 0, 0, 0, 0x01, 0x01, 0x11, 0]);
  frame.writeUInt16BE(height, 6);
  frame.writeUInt16BE(width, 8);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, dht, frame]);
}

function webp(chunk: string, body: number[]): Buffer {
  const head = Buffer.alloc(20);
  head.write("RIFF", 0, "latin1");
  head.write(`WEBP${chunk}`, 8, "latin1");
  return Buffer.concat([head, Buffer.from(body)]);
}

describe("readPicture", () => {
  it("reads type and size from each of the four formats", () => {
    expect(readPicture(PNG)).toEqual({ type: "image/png", width: 1, height: 1 });
    expect(readPicture(GIF)).toEqual({ type: "image/gif", width: 2, height: 3 });
    expect(readPicture(jpeg(640, 480))).toEqual({ type: "image/jpeg", width: 640, height: 480 });
    expect(readPicture(jpeg(9, 8, 0xc2))).toEqual({ type: "image/jpeg", width: 9, height: 8 });
    const vp8x = webp("VP8X", [0, 0, 0, 0, 0xff, 0x03, 0, 0xff, 0x01, 0]);
    expect(readPicture(vp8x)).toEqual({ type: "image/webp", width: 1024, height: 512 });
    const vp8l = webp("VP8L", [0x2f, 0x09, 0x40, 0x01, 0x00]);
    expect(readPicture(vp8l)).toEqual({ type: "image/webp", width: 10, height: 6 });
    const vp8 = webp("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x40, 0x01, 0xf0, 0x00]);
    expect(readPicture(vp8)).toEqual({ type: "image/webp", width: 320, height: 240 });
  });

  it("refuses documents that can carry script, whatever they are called", () => {
    for (const text of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      "<!doctype html><script>alert(1)</script>",
      '<?xml version="1.0"?><svg/>',
      "%PDF-1.7",
      "BM",
      "",
    ]) {
      expect(readPicture(Buffer.from(text))).toBeNull();
    }
  });

  it("refuses a header cut short at any byte, without throwing", () => {
    for (const whole of [PNG.subarray(0, 24), GIF.subarray(0, 10), jpeg(640, 480)]) {
      for (let end = 0; end < whole.length - 4; end += 1) {
        expect(readPicture(whole.subarray(0, end))).toBeNull();
      }
    }
  });

  it("refuses a picture without a size, and JPEG data with no frame header", () => {
    const empty = Buffer.from(PNG);
    empty.writeUInt32BE(0, 16);
    expect(readPicture(empty)).toBeNull();
    expect(readPicture(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeNull();
    // A segment of length 0 must not loop for ever.
    expect(readPicture(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBeNull();
  });
});

describe("looksViewable", () => {
  const file = (filename: string, mimeType: string, size: number | null = 1000) => ({
    filename,
    mimeType,
    size,
  });

  it("offers pictures of the four formats", () => {
    expect(looksViewable(file("a.png", "image/png"))).toBe(true);
    expect(looksViewable(file("사진", "image/jpeg; name=x"))).toBe(true);
    expect(looksViewable(file("a.JPG", "application/octet-stream"))).toBe(true);
    expect(looksViewable(file("a.webp", "image/webp", null))).toBe(true);
  });

  it("does not offer anything else", () => {
    expect(looksViewable(file("a.svg", "image/svg+xml"))).toBe(false);
    expect(looksViewable(file("a.png", "text/html"))).toBe(false);
    expect(looksViewable(file("a.heic", "image/heic"))).toBe(false);
    expect(looksViewable(file("a.pdf", "application/pdf"))).toBe(false);
    expect(looksViewable(file("a.png", "image/png", MAX_VIEW_BYTES + 1))).toBe(false);
  });
});

describe("PDF files", () => {
  const file = (filename: string, mimeType: string, size: number | null = 1000) => ({
    filename,
    mimeType,
    size,
  });

  it("are offered by type, or by name when the type says nothing", () => {
    expect(looksLikePdf(file("계약서", "application/pdf; name=x"))).toBe(true);
    expect(looksLikePdf(file("a.PDF", "application/octet-stream"))).toBe(true);
    expect(looksLikePdf(file("a.pdf", "text/html"))).toBe(false);
    expect(looksLikePdf(file("a.png", "image/png"))).toBe(false);
    expect(looksLikePdf(file("a.pdf", "application/pdf", MAX_VIEW_BYTES + 1))).toBe(false);
  });

  it("are known by their header near the start", () => {
    expect(isPdf(Buffer.from("%PDF-1.7\n"))).toBe(true);
    expect(isPdf(Buffer.concat([Buffer.alloc(900), Buffer.from("%PDF-1.4")]))).toBe(true);
    expect(isPdf(Buffer.concat([Buffer.alloc(1024), Buffer.from("%PDF-1.4")]))).toBe(false);
    expect(isPdf(Buffer.from("<html>"))).toBe(false);
  });
});
