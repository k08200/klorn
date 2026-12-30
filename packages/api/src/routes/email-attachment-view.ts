/**
 * GET /api/email/:id/attachments/:attachmentId/view — one picture or PDF from a
 * mail, to be drawn on screen in the web reader (ATTACHMENT_VIEW_ENABLED; dark
 * while off; PDF files need PDF_VIEW_ENABLED too). The download route stays as it is and serves every file.
 *
 * The answer is checked bytes or a refusal, never a file of another kind: the
 * type is read from the bytes (mail/attachment-view.ts), not taken from the mail.
 * It still says `attachment`, so opening the address by itself saves a file and
 * shows nothing. The file takes a turn behind mail being sent (takePictureTurn) and
 * keeps it until the answer has left; a reader too slow for that is cut off, and
 * the web offers Try again.
 */

import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { ATTACHMENT_VIEW_FLAGS, attachmentViewEnabled, pdfViewOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { fetchStoredAttachmentBytes } from "../mail/attachment-bytes.js";
import { TURN_WAIT_MS, takePictureTurn } from "../mail/attachment-turn.js";
import {
  isPdf,
  looksLikePdf,
  looksViewable,
  MAX_VIEW_BYTES,
  MAX_VIEW_PIXELS,
  readPicture,
} from "../mail/attachment-view.js";
import { attachmentDisposition } from "../storage/download-name.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";
import { safeAttachmentFilename } from "./email.js";

const VIEW_RATE_LIMIT = { max: 60, timeWindow: "1 minute" } as const;

const PIECE_BYTES = 64 * 1024;

const NOT_VIEWABLE = {
  error: "This file cannot be shown here. Download it instead.",
  code: "NOT_VIEWABLE",
};
const TOO_LARGE = {
  error: "This file is too large to show here. Download it instead.",
  code: "TOO_LARGE_TO_VIEW",
};
const BUSY = { error: "Other files are being handled. Try again shortly.", code: "VIEW_BUSY" };

export function registerAttachmentViewRoute(app: FastifyInstance): void {
  app.get(
    "/:id/attachments/:attachmentId/view",
    {
      onRequest: darkRouteGate(attachmentViewEnabled),
      preHandler: [requireAuth, cohortGate(ATTACHMENT_VIEW_FLAGS)],
      config: { rateLimit: VIEW_RATE_LIMIT },
    },
    async (request, reply) => {
      const { id, attachmentId } = request.params as { id: string; attachmentId: string };
      const userId = getUserId(request);
      const row = await prisma.emailAttachment.findFirst({
        where: { id: attachmentId, userId, email: { OR: [{ id }, { gmailId: id }] } },
        include: {
          email: { select: { gmailId: true, linkedInboxAccountId: true, messageIdHeader: true } },
        },
      });
      if (!row) return reply.code(404).send({ error: "Attachment not found" });
      if (row.size !== null && row.size > MAX_VIEW_BYTES) return reply.code(413).send(TOO_LARGE);
      const pdf = pdfViewOpenTo(userId) && looksLikePdf(row);
      if (!pdf && !looksViewable(row)) return reply.code(415).send(NOT_VIEWABLE);

      // The turn is over, or nobody waits for the file any more: stop reading it.
      const late = new AbortController();
      const release = await turnFor(reply, userId, row.size, () => {
        late.abort();
        // Already on its way: a reader this slow gets no more of it.
        if (reply.raw.headersSent) reply.raw.destroy();
      });
      if (!release) return sendBusy(reply);
      reply.raw.once("close", () => late.abort());
      try {
        const { signal } = late;
        const fetched = await untilLate(
          fetchStoredAttachmentBytes(userId, row, { signal }),
          signal,
        );
        if (!fetched) return sendBusy(reply);
        if (!fetched.ok) return reply.code(fetched.status).send({ error: fetched.error });
        const { bytes } = fetched;
        if (bytes.length > MAX_VIEW_BYTES) return reply.code(413).send(TOO_LARGE);
        const picture = pdf ? null : readPicture(bytes);
        if (!picture && !(pdf && isPdf(bytes))) return reply.code(415).send(NOT_VIEWABLE);
        if (picture && picture.width * picture.height > MAX_VIEW_PIXELS) {
          return reply.code(413).send(TOO_LARGE);
        }
        return reply
          .header("Content-Type", picture?.type ?? "application/pdf")
          .header("Content-Length", String(bytes.length))
          .header("X-Content-Type-Options", "nosniff")
          .header(
            "Content-Disposition",
            attachmentDisposition(safeAttachmentFilename(row.filename)),
          )
          .send(Readable.from(inPieces(bytes)));
      } finally {
        releaseWhenSent(reply, release);
      }
    },
  );
}

/**
 * Piece by piece, so that the turn lasts as long as the reader needs: handed over
 * whole, a large answer can count as sent while the system still holds all of it.
 */
function* inPieces(bytes: Buffer): Generator<Buffer> {
  for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
    yield bytes.subarray(at, at + PIECE_BYTES);
  }
}

function sendBusy(reply: FastifyReply) {
  return reply.code(503).header("retry-after", "20").send(BUSY);
}

/** What the mailbox answered, or null when the turn ended first. */
function untilLate<T>(work: Promise<T>, late: AbortSignal): Promise<T | null> {
  return new Promise((resolve, reject) => {
    late.addEventListener("abort", () => resolve(null), { once: true });
    work.then(resolve, reject);
  });
}

/** A turn for the picture; null when it stayed busy, or when the reader closed it. */
async function turnFor(
  reply: FastifyReply,
  userId: string,
  size: number | null,
  onLimit: () => void,
) {
  const gone = new AbortController();
  const leave = () => gone.abort();
  reply.raw.once("close", leave);
  try {
    return await takePictureTurn(userId, size, {
      waitMs: TURN_WAIT_MS,
      signal: gone.signal,
      onLimit,
    });
  } finally {
    reply.raw.off("close", leave);
  }
}

/** The bytes are in memory until they have left, or until the reader has. */
function releaseWhenSent(reply: FastifyReply, release: () => void): void {
  if (reply.raw.destroyed || reply.raw.writableFinished) release();
  else reply.raw.once("close", release);
}
