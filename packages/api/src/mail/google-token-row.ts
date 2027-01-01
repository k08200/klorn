/**
 * The user's Google grant as stored, for building a client. Every poll of every
 * mailbox needs it and the encrypted tokens are long, so the row stays in memory
 * while its tokens are unchanged. Encrypted, as in the database: whoever uses a
 * token decrypts it then. A grant that is gone or replaced is seen at once.
 */

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { CheckedRows } from "../kept-rows.js";

const PROVIDER = "google";
const SELECT = {
  id: true,
  userId: true,
  accessToken: true,
  refreshToken: true,
  expiresAt: true,
  gmailWatchExpiresAt: true,
} satisfies Prisma.UserTokenSelect;

export type GoogleTokenRow = Prisma.UserTokenGetPayload<{ select: typeof SELECT }>;

const millis = (at: Date | null) => at?.getTime() ?? "";

/** `updatedAt` moves with every sync, so the version is made of the columns read. */
function versionOf(row: GoogleTokenRow): string {
  const { id, accessToken, refreshToken, expiresAt, gmailWatchExpiresAt } = row;
  return createHash("md5")
    .update(
      [id, accessToken, refreshToken ?? "", millis(expiresAt), millis(gmailWatchExpiresAt)].join(
        "|",
      ),
    )
    .digest("hex");
}

const rows = new CheckedRows<GoogleTokenRow>({
  name: "google-token",
  table: Prisma.sql`"UserToken"`,
  match: Prisma.sql`t."provider" = k."key"`,
  version: Prisma.sql`md5(t."id" || '|' || t."accessToken" || '|' || COALESCE(t."refreshToken", '')
        || '|' || COALESCE((extract(epoch FROM t."expiresAt") * 1000)::bigint::text, '')
        || '|' || COALESCE((extract(epoch FROM t."gmailWatchExpiresAt") * 1000)::bigint::text, ''))`,
  load: async (userId) => {
    const row = await prisma.userToken.findFirst({
      where: { userId, provider: PROVIDER },
      select: SELECT,
    });
    return row ? [row] : [];
  },
  keyOf: () => PROVIDER,
  versionOf,
});

export async function googleTokenRow(userId: string): Promise<GoogleTokenRow | null> {
  return (await rows.read(userId, [PROVIDER])).get(PROVIDER) ?? null;
}
