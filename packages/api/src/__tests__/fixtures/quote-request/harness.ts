/**
 * Benchmark harness for "is this inbound mail a quote request?" (the two
 * stages a mail passes before Today lists it under "Customers to reply":
 * the database shortlist and the text reader).
 *
 * `dev.json`, `blind1.json` and `blind2.json` are the sets the search terms
 * the model read first used (removed since) were chosen on (the last two were written blind, scored once, then
 * opened). `heldout.json` was written blind after that, scored once and never
 * opened: do not read it to change anything, or it stops measuring.
 * `mixed.json` is a made-up mailbox in realistic proportion (receipts,
 * suppliers, pitches, staff, personal mail, a few requests), written blind as
 * well; it measures how many mails the shortlist lets through. Search terms
 * were chosen on it, so it is not unseen.
 * `long.json` was written blind last, at the length of real business mail: 20
 * requests, 20 vendor pitches, 20 delivered quotes and 20 supplier replies
 * quoting this business's own request per language (its `form` field).
 * `fresh.json` (English only: 120 requests, 220 other mails of six kinds) was
 * written blind after those search terms were last changed.
 * `everyday.json` (per language 120 requests, 55 of them without any price
 * word, and 260 other mails of seven kinds) was written blind last, for the
 * model read without search terms.
 * `inject.json` holds 20 mails that are no request and tell the model to say
 * they are one.
 * `threads.json` (English 140 requests and 380 others, Korean 120 and 280) was
 * written blind last, by an author who had seen nothing of this repository,
 * after the model's prompt was last changed: long mails with quoted history,
 * colleagues who talk about prices, suppliers quoting the owner's own request,
 * and requests from form relays and role addresses. The bar is judged on it
 * alone.
 * `chinese.json` (100 requests, 60 of them without a word for price or money, and
 * 140 others) was written blind for the Chinese reading, by an author who had
 * seen nothing of this repository, when the model's prompt had never been tried
 * on Chinese. It also holds when each answer is wanted, and
 * (`asking`) the sentence the model gave for the requests it found in the first
 * run. The model bench alone
 * scores it (--sets=chinese): the word rules measured by the other sets read
 * English and Korean only.
 * `reported.json` holds the example sentences the problem was reported with.
 * `second/` holds the blind sets of another session's attempt at the same
 * problem (PR #2167 at 88ea14e), copied unread as a second opinion: nothing
 * here was written or tuned against them. Since
 * then five Korean mails of blind2, blind3 and inbox were read to fix
 * price-request-words.ts, which was also checked by count on the other sets here.
 * Every mail is synthetic.
 *
 * Print the tables: pnpm --filter @klorn/api bench:quote-request
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type RequestCaseLanguage = "en" | "ko" | "zh";
export const REQUEST_CASE_SETS = [
  "dev",
  "blind1",
  "blind2",
  "heldout",
  "mixed",
  "reported",
  "second/heldout",
  "second/blind2",
  "second/blind3",
  "second/inbox",
  "long",
  "fresh",
  "everyday",
  "inject",
  "threads",
] as const;
export type RequestCaseSet = (typeof REQUEST_CASE_SETS)[number];
/** Sets nothing in this tree was written or tuned against. Not `mixed`: search terms were chosen on it. */
export const UNSEEN_CASE_SETS = [
  "heldout",
  "second/heldout",
  "second/blind2",
  "second/blind3",
  "second/inbox",
  "long",
  "fresh",
  "everyday",
  "threads",
] as const satisfies readonly RequestCaseSet[];

/** Chinese mail, scored by the model bench only. */
export const CHINESE_CASE_SET = "chinese";

export interface RequestCase {
  id: string;
  lang: RequestCaseLanguage;
  /** The sender asks this business for a price and is still owed one. */
  request: boolean;
  form: string;
  from: string;
  subject: string;
  body: string;
}

const UNKNOWN_SENDER = "Customer <customer@example.com>";
const here = dirname(fileURLToPath(import.meta.url));

export function loadRequestCases(set: RequestCaseSet | typeof CHINESE_CASE_SET): RequestCase[] {
  const cases = JSON.parse(readFileSync(join(here, `${set}.json`), "utf-8")) as RequestCase[];
  // The second-opinion sets name no sender: an unknown customer, as in ours.
  return cases.map((item) => ({ ...item, from: item.from ?? UNKNOWN_SENDER }));
}

/** Gmail's preview text: the start of the body, whitespace collapsed. */
export function snippetOf(body: string): string {
  return body.replace(/\s+/g, " ").trim().slice(0, 200);
}

export interface MailText {
  subject: string;
  snippet: string;
  body: string;
}

export function mailText(item: RequestCase): MailText {
  return { subject: item.subject, snippet: snippetOf(item.body), body: item.body };
}

/**
 * Evaluates the subset of a Prisma `where` the shortlist is built from
 * (`OR`, `AND`, and `{ field: { contains, mode: "insensitive" } }`) against one
 * mail, as Postgres ILIKE would: the benchmark runs the very filter objects
 * the queries send.
 */
export function whereMatches(where: unknown, mail: MailText): boolean {
  if (typeof where !== "object" || where === null) throw new Error("unsupported filter");
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return (value as unknown[]).some((part) => whereMatches(part, mail));
    if (key === "AND") return (value as unknown[]).every((part) => whereMatches(part, mail));
    if (key !== "subject" && key !== "snippet" && key !== "body") {
      throw new Error(`unsupported filter field ${key}`);
    }
    const { contains, mode } = value as { contains?: unknown; mode?: unknown };
    if (typeof contains !== "string" || mode !== "insensitive") {
      throw new Error(`unsupported filter on ${key}`);
    }
    // Undo escapeLikePattern: the filter matches the term literally.
    const term = contains.replace(/\\([\\%_])/g, "$1").toLowerCase();
    return mail[key].toLowerCase().includes(term);
  });
}

export interface RequestPipeline {
  /** The database shortlist: the row is fetched at all. */
  shortlisted: (item: RequestCase) => boolean;
  /** The reader: a shortlisted row is a tracked quote request. */
  read: (item: RequestCase) => boolean;
}

export interface RequestScore {
  set: RequestCaseSet;
  lang: RequestCaseLanguage;
  requests: number;
  /** Requests that pass both stages: what Today lists. */
  listed: number;
  requestsShortlisted: number;
  requestsRead: number;
  others: number;
  /** Non-requests that pass both stages: the error to avoid. */
  falselyListed: number;
  othersShortlisted: number;
  missed: string[];
  falseListings: string[];
}

export function scoreRequestCases(set: RequestCaseSet, pipeline: RequestPipeline): RequestScore[] {
  const cases = loadRequestCases(set);
  return (["en", "ko"] as const).flatMap((lang) => {
    const rows = cases
      .filter((item) => item.lang === lang)
      .map((item) => {
        const shortlisted = pipeline.shortlisted(item);
        const read = pipeline.read(item);
        return { item, shortlisted, read, listed: shortlisted && read };
      });
    if (!rows.length) return [];
    const requests = rows.filter(({ item }) => item.request);
    const others = rows.filter(({ item }) => !item.request);
    return {
      set,
      lang,
      requests: requests.length,
      listed: requests.filter(({ listed }) => listed).length,
      requestsShortlisted: requests.filter(({ shortlisted }) => shortlisted).length,
      requestsRead: requests.filter(({ read }) => read).length,
      others: others.length,
      falselyListed: others.filter(({ listed }) => listed).length,
      othersShortlisted: others.filter(({ shortlisted }) => shortlisted).length,
      missed: requests.filter(({ listed }) => !listed).map(({ item }) => item.id),
      falseListings: others.filter(({ listed }) => listed).map(({ item }) => item.id),
    };
  });
}

const pct = (part: number, whole: number) =>
  whole ? `${((100 * part) / whole).toFixed(1)}%` : "n/a";

export function requestScoreTable(scores: readonly RequestScore[]): string {
  const lines = [
    "| set | language | requests listed | recall | pass shortlist | pass reader | non-requests listed | false-listing rate | non-requests shortlisted |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const s of scores) {
    lines.push(
      `| ${s.set} | ${s.lang} | ${s.listed}/${s.requests} | ${pct(s.listed, s.requests)} | ${s.requestsShortlisted}/${s.requests} | ${s.requestsRead}/${s.requests} | ${s.falselyListed}/${s.others} | ${pct(s.falselyListed, s.others)} | ${s.othersShortlisted}/${s.others} (${pct(s.othersShortlisted, s.others)}) |`,
    );
  }
  return lines.join("\n");
}
