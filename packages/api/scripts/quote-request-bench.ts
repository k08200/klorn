/**
 * Prints the quote-request benchmark without a model: of the made-up mails
 * that ask the business for a price, how many pass the database shortlist and
 * how many main's reader then reads, per language and fixture set, for main at
 * 567a464 and for this tree with QUOTE_REQUEST_MODEL_READ_ENABLED unset and
 * set. With the flag set every mail from a person is a candidate; the reader
 * column is main's alone, i.e. what Today lists before the model has answered.
 * What the model adds is measured by bench:quote-request:model, which needs a
 * key. Last, what the model read's daily limits leave unread on a busy day.
 *
 *   pnpm --filter @klorn/api bench:quote-request            # the tables
 *   pnpm --filter @klorn/api bench:quote-request --ids      # plus failing ids of opened sets
 *
 * No database, network or model is used.
 */

import { readFileSync } from "node:fs";
import { leftAfterEachDay } from "../src/__tests__/fixtures/quote-request/caps.js";
import {
  REQUEST_CASE_SETS,
  requestScoreTable,
  scoreRequestCases,
} from "../src/__tests__/fixtures/quote-request/harness.js";
import {
  currentPipeline,
  mainPipeline,
} from "../src/__tests__/fixtures/quote-request/pipelines.js";
import { isAutomatedSender } from "../src/judge/keyword-policy.js";
import { MAX_READS_PER_DAY } from "../src/mail/quote-request-model-queue.js";
import { QUOTE_REQUEST_MODEL_READ_FLAG } from "../src/mail/quote-request-model-read.js";

const ids = process.argv.includes("--ids");
const OPENED = new Set<string>(["dev", "blind1", "blind2", "reported"]);
const USER = "bench-user";

function table(title: string, pipeline: Parameters<typeof scoreRequestCases>[1]) {
  const scores = REQUEST_CASE_SETS.flatMap((set) => scoreRequestCases(set, pipeline));
  console.log(`\n${title}\n${requestScoreTable(scores)}`);
  if (!ids) return;
  for (const score of scores) {
    if (!OPENED.has(score.set)) continue;
    if (score.missed.length)
      console.log(`  missed ${score.set}/${score.lang}:`, score.missed.join(" "));
    if (score.falseListings.length) {
      console.log(`  falsely listed ${score.set}/${score.lang}:`, score.falseListings.join(" "));
    }
  }
}

table("main at 567a464", mainPipeline);
delete process.env[QUOTE_REQUEST_MODEL_READ_FLAG];
table("this tree, flag unset (default)", currentPipeline(USER));
process.env[QUOTE_REQUEST_MODEL_READ_FLAG] = "true";
table(
  `this tree, ${QUOTE_REQUEST_MODEL_READ_FLAG}=true, before any model answer`,
  currentPipeline(USER),
);

interface LaneMail {
  split: string;
  lang: string;
  from: string;
  subject: string;
  body: string;
  labels: string[];
  receivedAt: string;
  headers: { listUnsubscribe: boolean };
}
/** The dev split of the lane benchmark: a made-up mailbox of every kind of mail. */
const laneMails = (
  JSON.parse(readFileSync(new URL("../eval/lane-bench-v1.json", import.meta.url), "utf8")) as {
    items: LaneMail[];
  }
).items
  .filter(({ split }) => split === "dev")
  .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
/** From a person and not read by classifyCustomerRequest: one for the model. */
const forModel = (mail: LaneMail) =>
  !mail.headers.listUnsubscribe &&
  !mail.labels.includes("CATEGORY_PROMOTIONS") &&
  !isAutomatedSender(mail.from) &&
  !mainPipeline.read({ ...mail, id: "", form: "", request: false } as never);
const share = laneMails.filter(forModel).length / laneMails.length;

console.log(
  `\nwhat the daily limit (${MAX_READS_PER_DAY}) leaves unread by the model, with ${Math.round(100 * share)}% of mail for it`,
);
console.log("| mails a day | for the model | left after one day | left after five such days |");
console.log("| --- | --- | --- | --- |");
for (const n of [40, 80, 120, 200, 300]) {
  const each = Math.round(n * share);
  const left = leftAfterEachDay(Array(5).fill(each));
  console.log(`| ${n} | ${each} | ${left[0]} | ${left[4]} |`);
}
const normal = Math.round(80 * share);
const rush = Math.round(300 * share);
console.log(
  `one day of 300 among days of 80: left ${leftAfterEachDay([normal, rush, normal, normal]).join(", ")}`,
);
