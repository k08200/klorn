/**
 * The files of a held send, as its row stores them: base64 inside the payload
 * JSON. A large set goes to and from the database in pieces, because one 20 MB
 * value crosses the client and the query engine as five or more full copies. The
 * stored row is the same either way, so a row written before this is read alike.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import type { MailAttachment } from "./providers/types.js";

/** Files as a held row stores them (cleared once the row is terminal). */
export type HeldFiles = Array<{ filename: string; mimeType: string; contentBase64: string }>;

/** Raw bytes per piece: a multiple of 3, so every piece but the last is whole base64. */
const PIECE_BYTES = 3 * 512 * 1024;
const PIECE_CHARS = (PIECE_BYTES / 3) * 4;
/** A large file set may take longer to write than Prisma's 5 s default. */
const WRITE_TIMEOUT_MS = 60_000;

export function holdFiles(files: readonly MailAttachment[]): HeldFiles {
  return files.map((f) => ({
    filename: f.filename,
    mimeType: f.mimeType,
    contentBase64: f.content.toString("base64"),
  }));
}

/**
 * Create the row (its payload's `attachments` empty of bytes), then fill the
 * bytes in one statement from a temporary table, all in one transaction: the row
 * is never seen, or left, without its files.
 */
export async function createHeldWithPieces(
  data: Prisma.HeldSendUncheckedCreateInput & { id: string },
  files: readonly MailAttachment[],
): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      await tx.heldSend.create({ data, select: { id: true } });
      await tx.$executeRaw`CREATE TEMP TABLE held_piece (file int, part int, chars text) ON COMMIT DROP`;
      for (const [index, file] of files.entries()) {
        for (let part = 0; part * PIECE_BYTES < file.content.length; part += 1) {
          const start = part * PIECE_BYTES;
          const chars = file.content.toString("base64", start, start + PIECE_BYTES);
          await tx.$executeRaw`INSERT INTO held_piece VALUES (${index}, ${part}, ${chars})`;
        }
      }
      await tx.$executeRaw`
        UPDATE "HeldSend" SET payload = jsonb_set(payload, '{attachments}', (
          SELECT jsonb_agg(f.item || jsonb_build_object('contentBase64', COALESCE(
            (SELECT string_agg(p.chars, '' ORDER BY p.part) FROM held_piece p WHERE p.file = f.n - 1), ''
          )) ORDER BY f.n)
          FROM jsonb_array_elements(payload->'attachments') WITH ORDINALITY f(item, n)
        )) WHERE id = ${data.id}`;
    },
    { timeout: WRITE_TIMEOUT_MS, maxWait: 10_000 },
  );
}

/** A held mail's file bytes, or 0 when it carries none; a row from before `fileBytes` is measured. */
export async function heldFileBytes(id: string): Promise<number> {
  const [row] = await prisma.$queryRaw<Array<{ bytes: number | null }>>`
    SELECT COALESCE((payload->>'fileBytes')::float8, octet_length(payload::text)::float8) AS bytes
    FROM "HeldSend" WHERE id = ${id} AND kind IN ('compose', 'forward')`;
  return row?.bytes ?? 0;
}

/**
 * A large row's payload with its files as bytes, read piece by piece; null when it
 * is gone, or when its files went while they were read (a mail given up as cut off):
 * it must never leave without them.
 */
export async function readHeldPieces<T extends { attachments: HeldFiles }>(
  id: string,
): Promise<{ payload: Omit<T, "attachments">; attachments: MailAttachment[] } | null> {
  const [row] = await prisma.$queryRaw<Array<{ payload: Omit<T, "attachments"> | null }>>`
    SELECT payload - 'attachments' AS payload FROM "HeldSend"
    WHERE id = ${id} AND payload ? 'attachments'`;
  if (!row?.payload) return null;
  const files = await prisma.$queryRaw<
    Array<{ filename: string; mimeType: string; chars: number }>
  >`SELECT f.item->>'filename' AS filename, f.item->>'mimeType' AS "mimeType",
           length(f.item->>'contentBase64') AS chars
    FROM "HeldSend" h, jsonb_array_elements(h.payload->'attachments') WITH ORDINALITY f(item, n)
    WHERE h.id = ${id} ORDER BY f.n`;
  const attachments: MailAttachment[] = [];
  for (const [index, file] of files.entries()) {
    const content = Buffer.alloc(Math.ceil((file.chars / 4) * 3));
    let end = 0;
    for (let from = 0; from < file.chars; from += PIECE_CHARS) {
      const [piece] = await prisma.$queryRaw<Array<{ chars: string }>>`
        SELECT substr(payload->'attachments'->${index}::int->>'contentBase64', ${from + 1}::int, ${PIECE_CHARS}::int) AS chars
        FROM "HeldSend" WHERE id = ${id}`;
      end += content.write(piece?.chars ?? "", end, "base64");
    }
    attachments.push({
      filename: file.filename,
      mimeType: file.mimeType,
      content: content.subarray(0, end),
    });
  }
  const [still] = await prisma.$queryRaw<Array<{ there: boolean }>>`
    SELECT payload ? 'attachments' AS there FROM "HeldSend" WHERE id = ${id}`;
  return still?.there ? { payload: row.payload, attachments } : null;
}
