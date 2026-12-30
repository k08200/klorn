/**
 * What the server does with an uploaded photo: read its container, never its
 * pixels. The browser crops, resizes and re-encodes; here the bytes must BE a
 * JPEG or a WebP (the declared type is not believed), square and small, and
 * everything that is not needed to draw the picture is left out: camera data,
 * place, thumbnails, comments, colour profiles and anything after the image.
 * One linear pass over at most MAX_PHOTO_BYTES.
 */

import { ProfilePhotoError } from "./errors.js";

export const MAX_PHOTO_BYTES = 64 * 1024;
export const MAX_PHOTO_SIDE = 256;
export const MIN_PHOTO_SIDE = 32;

export interface CheckedPhoto {
  bytes: Buffer;
  contentType: "image/jpeg" | "image/webp";
  sidePx: number;
}

interface Parsed {
  bytes: Buffer;
  width: number;
  height: number;
}

const invalid = () =>
  new ProfilePhotoError(
    400,
    "PHOTO_INVALID",
    `Send a square JPEG or WebP picture of ${MIN_PHOTO_SIDE} to ${MAX_PHOTO_SIDE} pixels.`,
  );

const MARKER = 0xff;
const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
/** Adobe's segment says how the colours are stored; without it some files turn green. */
const APP14 = 0xee;
const COMMENT = 0xfe;

/** Baseline, extended and progressive frames; C4, C8 and CC are not frames. */
const isFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
const isMetadata = (marker: number) =>
  (marker >= 0xe0 && marker <= 0xef && marker !== APP14) || marker === COMMENT;

/** The end of the entropy-coded data that starts at `from`: the next real marker. */
function scanEnd(input: Buffer, from: number): number {
  for (let i = from; i + 1 < input.length; i++) {
    if (input[i] !== MARKER) continue;
    const next = input[i + 1] ?? 0;
    // FF00 is a stuffed byte, D0-D7 restart markers, FFFF fill.
    if (next !== 0 && next !== MARKER && !(next >= 0xd0 && next <= 0xd7)) return i;
  }
  return -1;
}

function parseJpeg(input: Buffer): Parsed | null {
  const kept: Buffer[] = [input.subarray(0, 2)];
  let width = 0;
  let height = 0;
  let scans = 0;
  let at = 2;
  while (at + 1 < input.length) {
    if (input[at] !== MARKER) return null;
    const marker = input[at + 1] ?? 0;
    if (marker === MARKER) {
      at += 1;
      continue;
    }
    if (marker === EOI) {
      kept.push(input.subarray(at, at + 2));
      return width > 0 && scans > 0 ? { bytes: Buffer.concat(kept), width, height } : null;
    }
    if (marker === SOI || at + 4 > input.length) return null;
    const length = input.readUInt16BE(at + 2);
    let end = at + 2 + length;
    if (length < 2 || end > input.length) return null;
    if (isFrame(marker)) {
      // One picture has one frame header.
      if (length < 8 || width > 0) return null;
      height = input.readUInt16BE(at + 5);
      width = input.readUInt16BE(at + 7);
      if (width === 0 || height === 0) return null;
    }
    if (marker === SOS) {
      if (width === 0) return null;
      scans += 1;
      end = scanEnd(input, end);
      if (end < 0) return null;
    }
    if (!isMetadata(marker)) kept.push(input.subarray(at, end));
    at = end;
  }
  return null;
}

const VP8X_ALPHA = 0x10;
const VP8X_ANIMATED = 0x02;

function lossySize(data: Buffer): { width: number; height: number } | null {
  // Key frame, then the start code 9D 01 2A, then two 14-bit sizes.
  if (data.length < 10 || ((data[0] ?? 1) & 1) !== 0) return null;
  if (data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) return null;
  return { width: data.readUInt16LE(6) & 0x3fff, height: data.readUInt16LE(8) & 0x3fff };
}

function losslessSize(data: Buffer): { width: number; height: number } | null {
  if (data.length < 5 || data[0] !== 0x2f) return null;
  const bits = data.readUInt32LE(1);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

function parseWebp(input: Buffer): Parsed | null {
  const end = 8 + input.readUInt32LE(4);
  if (end > input.length || end < 20) return null;
  const kept: Buffer[] = [];
  let canvas: { width: number; height: number } | null = null;
  let image: { width: number; height: number } | null = null;
  let at = 12;
  while (at + 8 <= end) {
    const name = input.toString("latin1", at, at + 4);
    const size = input.readUInt32LE(at + 4);
    const next = at + 8 + size + (size % 2);
    if (at + 8 + size > end || next > input.length) return null;
    const data = input.subarray(at + 8, at + 8 + size);
    if (name === "VP8X") {
      if (canvas || image || kept.length > 0 || size !== 10) return null;
      const flags = data[0] ?? 0;
      if (flags & VP8X_ANIMATED) return null;
      canvas = { width: data.readUIntLE(4, 3) + 1, height: data.readUIntLE(7, 3) + 1 };
      const header = Buffer.from(input.subarray(at, next));
      header[8] = flags & VP8X_ALPHA;
      kept.push(header);
    } else if (name === "ALPH") {
      if (!canvas || image) return null;
      kept.push(input.subarray(at, next));
    } else if (name === "VP8 " || name === "VP8L") {
      if (image) return null;
      image = name === "VP8 " ? lossySize(data) : losslessSize(data);
      if (!image) return null;
      kept.push(input.subarray(at, next));
    } else if (name === "ANIM" || name === "ANMF") return null;
    // Every other chunk (EXIF, XMP, ICCP, unknown) is left out.
    at = next;
  }
  if (!image) return null;
  if (canvas && (canvas.width !== image.width || canvas.height !== image.height)) return null;
  const body = Buffer.concat(kept);
  const header = Buffer.from(input.subarray(0, 12));
  header.writeUInt32LE(body.length + 4, 4);
  return { bytes: Buffer.concat([header, body]), ...image };
}

/** The photo as it is stored, or a refusal. */
export function checkPhoto(input: unknown): CheckedPhoto {
  if (!Buffer.isBuffer(input) || input.length < 20) throw invalid();
  if (input.length > MAX_PHOTO_BYTES) {
    throw new ProfilePhotoError(413, "PHOTO_TOO_LARGE", "The picture is over 64 KB.");
  }
  const jpeg = input[0] === MARKER && input[1] === SOI && input[2] === MARKER;
  const webp =
    input.toString("latin1", 0, 4) === "RIFF" && input.toString("latin1", 8, 12) === "WEBP";
  const parsed = jpeg ? parseJpeg(input) : webp ? parseWebp(input) : null;
  if (!parsed || parsed.width !== parsed.height) throw invalid();
  if (parsed.width < MIN_PHOTO_SIDE || parsed.width > MAX_PHOTO_SIDE) throw invalid();
  return {
    bytes: parsed.bytes,
    contentType: jpeg ? "image/jpeg" : "image/webp",
    sidePx: parsed.width,
  };
}
