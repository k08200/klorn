/**
 * A request that brings files: its turn is taken from the Content-Length, before
 * any of its body is read (attachment-turn.ts), and the reading has a time limit.
 */

import type { FastifyReply, FastifyRequest } from "fastify";
import {
  MAX_MAIL_FILES_BYTES,
  TURN_WAIT_MS,
  takeAttachmentTurn,
  UPLOAD_LIMIT_MS,
} from "./attachment-turn.js";

/** Room in the Content-Length for the text fields, boundaries and part headers. */
const FORM_OVERHEAD_BYTES = 4 * 1024 * 1024;

const TOO_LARGE = {
  error: `Attachments exceed the ${MAX_MAIL_FILES_BYTES / (1024 * 1024)} MB total limit.`,
  code: "ATTACHMENTS_TOO_LARGE",
};
export const ATTACHMENTS_BUSY = {
  error: "Other mail with attachments is being sent. Nothing was sent; try again in a minute.",
  code: "ATTACHMENTS_BUSY",
};
export const UPLOAD_TOO_SLOW = {
  error: "The files took too long to arrive. Nothing was sent; try again.",
  code: "ATTACHMENTS_TOO_SLOW",
};

export class UploadTooSlowError extends Error {}

/** Read the rest of a refused body and drop it, so the client gets its answer. */
function dropBody(request: FastifyRequest): void {
  request.raw.unpipe();
  request.raw.resume();
}

/** Run `handle` in the request's turn, or answer that it is too large or has to wait. */
export async function inUploadTurn(
  request: FastifyRequest,
  reply: FastifyReply,
  handle: () => Promise<unknown>,
): Promise<unknown> {
  const header = request.headers["content-length"];
  const length = header === undefined ? null : Number(header);
  if (length !== null && length > MAX_MAIL_FILES_BYTES + FORM_OVERHEAD_BYTES) {
    dropBody(request);
    return reply.code(413).send(TOO_LARGE);
  }
  const release = await takeAttachmentTurn(length, { waitMs: TURN_WAIT_MS });
  if (!release) {
    dropBody(request);
    return reply.code(503).header("retry-after", "60").send(ATTACHMENTS_BUSY);
  }
  try {
    return await handle();
  } finally {
    release();
  }
}

/** Read the body; after the limit the rest is dropped and `UploadTooSlowError` thrown. */
export async function readInTime<T>(request: FastifyRequest, read: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      dropBody(request);
      reject(new UploadTooSlowError("upload too slow"));
    }, UPLOAD_LIMIT_MS);
  });
  const reading = read();
  // Once the limit has answered, a late failure of the abandoned reading is nobody's.
  reading.catch(() => {});
  try {
    return await Promise.race([reading, limit]);
  } finally {
    clearTimeout(timer);
  }
}
