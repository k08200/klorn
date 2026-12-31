/**
 * The rows the bell shows, kept in memory: every open client asks for the same
 * page again and again. Bell rows carry no time of change, so the database
 * compares a digest of the whole page and sends the rows only when it differs.
 * One statement, so the rows and their digest always belong together.
 */

import { Prisma } from "@prisma/client";
import { HIDDEN_CLAIM_TYPE } from "../agentcore/auto-reply-ledger-keys.js";
import { prisma } from "../db.js";
import { drop, dropIdle, keep, keptRow, touch } from "../kept-rows-memory.js";

export interface BellRow {
  id: string;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  link: string | null;
  conversationId: string | null;
  sourceEmailId: string | null;
  pendingActionId: string | null;
  pendingActionStatus: string | null;
  createdAt: Date;
}

interface PageRow extends Omit<BellRow, "id"> {
  /** null: the page is empty, or as it was. */
  id: string | null;
  version: string;
}

/** Newest first. Hidden claims and rows the user cleared are not bell entries. */
export async function bellPage(
  userId: string,
  { unreadOnly, limit }: { unreadOnly: boolean; limit: number },
): Promise<BellRow[]> {
  const now = Date.now();
  dropIdle(now);
  const name = `bell\n${userId}\n${unreadOnly}\n${limit}`;
  const known = keptRow(name);
  const answer = await prisma.$queryRaw<PageRow[]>(Prisma.sql`
    WITH page AS (
      SELECT n."id", n."type", n."title", n."message", n."isRead", n."link", n."conversationId",
        n."sourceEmailId", n."pendingActionId", p."status"::text AS "pendingActionStatus",
        n."createdAt"
      FROM "Notification" n
      LEFT JOIN "PendingAction" p ON p."id" = n."pendingActionId"
      WHERE n."userId" = ${userId} AND n."type" <> ${HIDDEN_CLAIM_TYPE} AND n."clearedAt" IS NULL
        ${unreadOnly ? Prisma.sql`AND NOT n."isRead"` : Prisma.empty}
      ORDER BY n."createdAt" DESC, n."id"
      LIMIT ${limit}
    ), digest AS (
      SELECT md5(COALESCE(string_agg(page::text, ',' ORDER BY page."createdAt" DESC, page."id"), ''))
        AS version
      FROM page
    )
    SELECT digest.version, page.*
    FROM digest LEFT JOIN page ON digest.version <> ${known?.version ?? ""}
    ORDER BY page."createdAt" DESC, page."id"`);
  const version = answer[0]?.version;
  if (known && version === known.version) {
    touch(name, known, now);
    return known.row as BellRow[];
  }
  const rows = answer.flatMap(({ version: _version, id, ...row }) => (id ? [{ ...row, id }] : []));
  if (version === undefined) drop(name);
  else keep(name, version, rows, now);
  return rows;
}
