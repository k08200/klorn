/**
 * Benchmark harness for the quote-delivery detector (mail/gmail-quote-delivery.ts).
 *
 * `dev.json` is the set the rules were written against; `heldout.json` was
 * written separately, without sight of the rules, and is only ever scored.
 * `reported.json` is the small set the problem was first measured on (short
 * one-line replies, partly picked to fail); it is scored, not tuned to.
 * `adversarial.json` and `stress.json` were each written blind by a separate
 * pass after a review found false removals: replies that carry a price, a
 * file, a link or a quote word and still leave the customer waiting. Their
 * first-pass scores are in the PR; the failures found were then fixed.
 * Every case is synthetic. A case is the shop's reply in a thread where the
 * customer asked for a quote: `delivers` says whether that reply hands over the
 * quote (so the customer may leave Today) or the customer is still waiting.
 *
 * Print the table: pnpm --filter @klorn/api bench:quote-delivery
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { gmail_v1 } from "googleapis";

export type QuoteCaseLanguage = "en" | "ko" | "zh";
export type QuoteCaseSet = "dev" | "heldout" | "reported" | "adversarial" | "stress";

export interface QuoteCase {
  id: string;
  lang: QuoteCaseLanguage;
  delivers: boolean;
  form: string;
  subject: string;
  /** Plain-text body, including any quoted earlier message. */
  text?: string;
  /** HTML-only body (no text/plain part), as some clients send. */
  html?: string;
  attachments: Array<{ filename: string; mimeType: string; inline: boolean }>;
}

const here = dirname(fileURLToPath(import.meta.url));

export function loadQuoteCases(set: QuoteCaseSet): QuoteCase[] {
  return JSON.parse(readFileSync(join(here, `${set}.json`), "utf-8")) as QuoteCase[];
}

function textPart(mimeType: string, text: string, partId: string): gmail_v1.Schema$MessagePart {
  return {
    partId,
    mimeType,
    filename: "",
    headers: [{ name: "Content-Type", value: `${mimeType}; charset="UTF-8"` }],
    body: { size: Buffer.byteLength(text), data: Buffer.from(text).toString("base64url") },
  };
}

/** The single-message projection Gmail returns for the SENT reply (QUOTE_MESSAGE_FIELDS). */
export function quoteCaseMessage(item: QuoteCase): gmail_v1.Schema$Message {
  const body = item.html
    ? textPart("text/html", item.html, "0")
    : textPart("text/plain", item.text ?? "", "0");
  return {
    id: item.id,
    threadId: "thread",
    labelIds: ["SENT"],
    internalDate: "1793750400000",
    payload: {
      mimeType: "multipart/mixed",
      headers: [{ name: "Subject", value: item.subject }],
      parts: [
        body,
        ...item.attachments.map(({ filename, mimeType, inline }, index) => ({
          partId: String(index + 1),
          mimeType,
          filename,
          headers: [
            {
              name: "Content-Disposition",
              value: `${inline ? "inline" : "attachment"}; filename="${filename}"`,
            },
            ...(inline ? [{ name: "Content-ID", value: `<part${index + 1}@example.com>` }] : []),
          ],
          body: { size: inline ? 6_200 : 48_000 },
        })),
      ],
    },
  };
}

export interface QuoteScore {
  set: QuoteCaseSet;
  lang: QuoteCaseLanguage;
  delivering: number;
  recognised: number;
  waiting: number;
  wronglyRemoved: number;
  /** Ids of delivering replies the detector did not recognise. */
  missed: string[];
  /** Ids of non-delivering replies the detector would remove from Today. */
  falseRemovals: string[];
}

export function scoreQuoteCases(
  set: QuoteCaseSet,
  detect: (message: gmail_v1.Schema$Message) => boolean,
): QuoteScore[] {
  const cases = loadQuoteCases(set);
  return (["en", "ko", "zh"] as const).flatMap((lang) => {
    const rows = cases
      .filter((item) => item.lang === lang)
      .map((item) => ({ item, detected: detect(quoteCaseMessage(item)) }));
    const delivering = rows.filter(({ item }) => item.delivers);
    const waiting = rows.filter(({ item }) => !item.delivers);
    if (!rows.length) return [];
    return {
      set,
      lang,
      delivering: delivering.length,
      recognised: delivering.filter(({ detected }) => detected).length,
      waiting: waiting.length,
      wronglyRemoved: waiting.filter(({ detected }) => detected).length,
      missed: delivering.filter(({ detected }) => !detected).map(({ item }) => item.id),
      falseRemovals: waiting.filter(({ detected }) => detected).map(({ item }) => item.id),
    };
  });
}

export function quoteScoreTable(scores: readonly QuoteScore[]): string {
  const pct = (part: number, whole: number) =>
    whole ? `${((100 * part) / whole).toFixed(1)}%` : "n/a";
  const lines = [
    "| set | language | delivering recognised | recall | waiting wrongly removed | false-removal rate |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const s of scores) {
    lines.push(
      `| ${s.set} | ${s.lang} | ${s.recognised}/${s.delivering} | ${pct(s.recognised, s.delivering)} | ${s.wronglyRemoved}/${s.waiting} | ${pct(s.wronglyRemoved, s.waiting)} |`,
    );
  }
  return lines.join("\n");
}
