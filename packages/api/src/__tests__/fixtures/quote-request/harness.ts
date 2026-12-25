/**
 * Benchmark harness for quote REQUEST detection: does an inbound mail reach
 * "Customers to reply" as a quote request? A mail must pass two stages, as in
 * mail/today-customer-replies.ts: the database shortlist (a search term in the
 * subject, the snippet or the body) and the reader (classifyCustomerRequest).
 *
 * Fixtures, all synthetic:
 *   dev.json       the set the rules were written against
 *   heldout.json   written blind by a separate pass; its failures were read
 *                  once and the rules generalised from them
 *   blind2.json    a second blind set, written after that; only ever scored
 *   reported.json  the sentences the problem was first reported with
 *   inbox.json     ordinary non-bulk mail of a shop owner, none a request:
 *                  measures how much a wider shortlist floods
 *
 * Print the tables: pnpm --filter @klorn/api bench:quote-request
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type RequestCaseSet = "dev" | "heldout" | "blind2" | "blind3" | "reported" | "inbox";
export type RequestCaseLanguage = "en" | "ko";

export interface RequestCase {
  id: string;
  lang: RequestCaseLanguage;
  request: boolean;
  form: string;
  subject: string;
  body: string;
}

const here = dirname(fileURLToPath(import.meta.url));

export function loadRequestCases(set: RequestCaseSet): RequestCase[] {
  return JSON.parse(readFileSync(join(here, `${set}.json`), "utf-8")) as RequestCase[];
}

/** Gmail's snippet: the start of the body on one line. */
export function snippetOf(body: string): string {
  return body.replace(/\s+/g, " ").trim().slice(0, 200);
}

/** The database shortlist: a case-insensitive substring match, as the query does it. */
export function shortlisted(
  item: Pick<RequestCase, "subject" | "body">,
  bodyTerms: readonly string[],
  shortTerms: readonly string[],
): boolean {
  const has = (text: string, terms: readonly string[]) => {
    const lower = text.toLowerCase();
    return terms.some((term) => lower.includes(term.toLowerCase()));
  };
  return (
    has(item.body, bodyTerms) ||
    has(item.subject, shortTerms) ||
    has(snippetOf(item.body), shortTerms)
  );
}

export interface RequestScore {
  set: RequestCaseSet;
  lang: RequestCaseLanguage;
  requests: number;
  /** Requests that pass the shortlist, the reader, and both. */
  shortlistedRequests: number;
  readRequests: number;
  found: number;
  others: number;
  /** Non-requests the shortlist lets through, and those then listed as a request. */
  shortlistedOthers: number;
  listedOthers: number;
  missed: string[];
  wronglyListed: string[];
}

export interface RequestPipeline {
  shortlist: (item: RequestCase) => boolean;
  reads: (item: RequestCase) => boolean;
}

export function scoreRequestCases(set: RequestCaseSet, pipeline: RequestPipeline): RequestScore[] {
  const cases = loadRequestCases(set);
  return (["en", "ko"] as const).flatMap((lang) => {
    const rows = cases
      .filter((item) => item.lang === lang)
      .map((item) => ({
        item,
        short: pipeline.shortlist(item),
        read: pipeline.reads(item),
      }));
    if (!rows.length) return [];
    const requests = rows.filter(({ item }) => item.request);
    const others = rows.filter(({ item }) => !item.request);
    const both = ({ short, read }: { short: boolean; read: boolean }) => short && read;
    return {
      set,
      lang,
      requests: requests.length,
      shortlistedRequests: requests.filter(({ short }) => short).length,
      readRequests: requests.filter(({ read }) => read).length,
      found: requests.filter(both).length,
      others: others.length,
      shortlistedOthers: others.filter(({ short }) => short).length,
      listedOthers: others.filter(both).length,
      missed: requests.filter((row) => !both(row)).map(({ item }) => item.id),
      wronglyListed: others.filter(both).map(({ item }) => item.id),
    };
  });
}

export function requestScoreTable(scores: readonly RequestScore[]): string {
  const pct = (part: number, whole: number) =>
    whole ? `${((100 * part) / whole).toFixed(0)}%` : "n/a";
  const cell = (part: number, whole: number) =>
    whole ? `${part}/${whole} (${pct(part, whole)})` : "none";
  const lines = [
    "| set | language | requests found | pass shortlist | pass reader | non-requests shortlisted | non-requests listed |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const s of scores) {
    lines.push(
      `| ${s.set} | ${s.lang} | ${cell(s.found, s.requests)} | ${cell(s.shortlistedRequests, s.requests)} | ${cell(s.readRequests, s.requests)} | ${cell(s.shortlistedOthers, s.others)} | ${cell(s.listedOthers, s.others)} |`,
    );
  }
  return lines.join("\n");
}
