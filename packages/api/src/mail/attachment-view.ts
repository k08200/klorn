/**
 * Which attachments Klorn shows on screen (ATTACHMENT_VIEW_ENABLED), and the
 * check their bytes must pass first. Pictures in the four formats every browser
 * draws in an <img>, where nothing inside a file can run, and PDF files
 * (PDF_VIEW_ENABLED), which the web draws page by page on a canvas. SVG and HTML
 * are documents that can carry script: they are never shown, only downloaded.
 *
 * What a sender calls a file (name, type) only decides whether the button is
 * offered. The bytes decide what is served: the type comes from the file's first
 * bytes, and the pixel count from its header, because a small file can unpack to
 * a picture that takes all of the browser's memory.
 */

const MB = 1024 * 1024;

/** The largest picture shown on screen; a larger one is only downloaded. */
export const MAX_VIEW_BYTES = 15 * MB;
/** Width times height, 4 bytes each once drawn: a 48-megapixel phone photo passes. */
export const MAX_VIEW_PIXELS = 50_000_000;

export type PictureType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

const PICTURE_NAME = /\.(png|jpe?g|gif|webp)$/i;
const PICTURE_MIME = /^image\/(png|jpe?g|pjpeg|gif|webp)\b/i;
/** A type that says nothing: the name decides. */
const UNKNOWN_MIME = /^(application\/octet-stream|binary\/octet-stream|)$/i;

/** Whether the button is offered, from what the mail says about the file. */
export function looksViewable(file: {
  filename: string;
  mimeType: string;
  size: number | null;
}): boolean {
  if (file.size !== null && file.size > MAX_VIEW_BYTES) return false;
  const mime = file.mimeType.trim();
  return PICTURE_MIME.test(mime) || (UNKNOWN_MIME.test(mime) && PICTURE_NAME.test(file.filename));
}

const PDF_NAME = /\.pdf$/i;
const PDF_MIME = /^application\/(x-)?pdf\b/i;

/** Like looksViewable, for a PDF. */
export function looksLikePdf(file: {
  filename: string;
  mimeType: string;
  size: number | null;
}): boolean {
  if (file.size !== null && file.size > MAX_VIEW_BYTES) return false;
  const mime = file.mimeType.trim();
  return PDF_MIME.test(mime) || (UNKNOWN_MIME.test(mime) && PDF_NAME.test(file.filename));
}

/** Readers accept some bytes before the header; so does this, within the first 1024. */
export function isPdf(bytes: Buffer): boolean {
  return bytes.subarray(0, 1024).includes("%PDF-", 0, "latin1");
}

export interface PictureFacts {
  type: PictureType;
  width: number;
  height: number;
}

/** What the bytes are, or null when they are not a whole header of one of the four. */
export function readPicture(bytes: Buffer): PictureFacts | null {
  try {
    return readPng(bytes) ?? readGif(bytes) ?? readWebp(bytes) ?? readJpeg(bytes);
  } catch (err) {
    // Buffer reads past the end: a header cut short.
    if (err instanceof RangeError) return null;
    throw err;
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPng(bytes: Buffer): PictureFacts | null {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return sized("image/png", bytes.readUInt32BE(16), bytes.readUInt32BE(20));
}

function readGif(bytes: Buffer): PictureFacts | null {
  if (!/^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) return null;
  return sized("image/gif", bytes.readUInt16LE(6), bytes.readUInt16LE(8));
}

function readWebp(bytes: Buffer): PictureFacts | null {
  if (bytes.toString("latin1", 0, 4) !== "RIFF") return null;
  if (bytes.toString("latin1", 8, 12) !== "WEBP") return null;
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk === "VP8X") {
    return sized("image/webp", bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
  }
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits = bytes.readUInt32LE(21);
    return sized("image/webp", (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (chunk === "VP8 ") {
    if (bytes.readUIntBE(23, 3) !== 0x9d012a) return null;
    return sized("image/webp", bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
  }
  return null;
}

/** JPEG: walk the segments to the frame header, which holds the size. */
function readJpeg(bytes: Buffer): PictureFacts | null {
  if (bytes.readUInt16BE(0) !== 0xffd8) return null;
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes.readUInt8(at + 1);
    if (marker === 0xff) {
      // A fill byte before the marker.
      at += 1;
      continue;
    }
    // SOF0 to SOF15, without DHT (C4), JPG (C8) and DAC (CC).
    const frame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) return sized("image/jpeg", bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5));
    // Picture data or the end before any frame header.
    if (marker === 0xda || marker === 0xd9) return null;
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

function sized(type: PictureType, width: number, height: number): PictureFacts | null {
  return width > 0 && height > 0 ? { type, width, height } : null;
}
