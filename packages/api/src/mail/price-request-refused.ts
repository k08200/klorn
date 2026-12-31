/**
 * Mails a model has already read and found to ask for no price: for those
 * price-request-words.ts is not believed. Only answers stored before are looked
 * at, none is asked for: the quote read's (quote-request-model-queue.ts, held
 * in memory) and the v3 facts (AttentionFacts), one query for all the mails.
 */

import { prisma } from "../db.js";
import { FACTS_VERSION } from "../judge/v3/facts-schema.js";
import { parseStoredFacts, type StoredFactsRow } from "../judge/v3/facts-store.js";
import { logDbFailure } from "../report-db-failure.js";
import { priceRequestWordsOpen } from "./price-request-read.js";
import { loadModelReads, modelReadSaidNo } from "./quote-request-model-queue.js";

/**
 * The facts name no price as such, only what the mail asks of its reader. So
 * they say no where they hold no ask at all, expect no reply, and were not in
 * doubt (`escalate`: a dropped quote, a bad field, an ambiguous mail).
 */
export function factsSayNoRequest(row: StoredFactsRow & { escalate: boolean }): boolean {
  const { facts } = parseStoredFacts(row);
  return (
    facts !== null && !row.escalate && !facts.asks.length && facts.threadTurn !== "mine_to_reply"
  );
}

/** Empty, without a query, while PRICE_REQUEST_WORDS_ENABLED is off. */
export async function priceRequestsRefused(
  userId: string,
  mails: ReadonlyArray<{ id: string; gmailQuoteManualDueAt: Date | null }>,
): Promise<ReadonlySet<string>> {
  // Where the user set a deadline for the quote, they have said what it is.
  const ids = mails.filter((mail) => !mail.gmailQuoteManualDueAt).map(({ id }) => id);
  if (!priceRequestWordsOpen() || !ids.length) return new Set();
  const [, facts] = await Promise.all([
    loadModelReads(userId),
    prisma.attentionFacts
      .findMany({
        where: {
          userId,
          source: "EMAIL",
          sourceId: { in: ids },
          factsSource: "llm",
          factsVersion: FACTS_VERSION,
        },
        select: {
          sourceId: true,
          factsVersion: true,
          factsSource: true,
          facts: true,
          certainFields: true,
          signals: true,
          relationship: true,
          escalate: true,
        },
      })
      .catch((err: unknown) => {
        // The words alone decide then, as before.
        logDbFailure("[price-request-words] stored facts not read", err);
        return [];
      }),
  ]);
  return new Set([
    ...ids.filter((id) => modelReadSaidNo(userId, id)),
    ...facts.filter(factsSayNoRequest).map(({ sourceId }) => sourceId),
  ]);
}
