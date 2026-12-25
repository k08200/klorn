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
import { type ArrivingMail, readsInDay } from "../src/__tests__/fixtures/quote-request/caps.js";
import {
  REQUEST_CASE_SETS,
  requestScoreTable,
  scoreRequestCases,
} from "../src/__tests__/fixtures/quote-request/harness.js";
import {
  currentPipeline,
  mainPipeline,
} from "../src/__tests__/fixtures/quote-request/pipelines.js";
import { isAutomatedSender, isClearMarketing } from "../src/judge/keyword-policy.js";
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
const arriving = (mail: LaneMail): ArrivingMail => ({
  // judgeEmail skips the model for clear marketing (and for learned senders, not counted here).
  sorted: !isClearMarketing(mail),
  forModel:
    !mail.headers.listUnsubscribe &&
    !mail.labels.includes("CATEGORY_PROMOTIONS") &&
    !isAutomatedSender(mail.from) &&
    !mainPipeline.read({ ...mail, id: "", form: "", request: false } as never),
});
const all = laneMails.map(arriving);
const count = (mails: readonly ArrivingMail[], key: keyof ArrivingMail) =>
  mails.filter((mail) => mail[key]).length;
/** Spread evenly over a day: `n` mails in the proportions of the dev split. */
const busyDay = (n: number) =>
  Array.from({ length: n }, (_, i) => all[Math.floor((i * all.length) / n)] as ArrivingMail);

console.log("\nwhat the daily limits leave unread by the model");
console.log(
  "| one day of | sorted | for the model | read, Today open all day | left | read, first opened in the evening | left |",
);
console.log("| --- | --- | --- | --- | --- | --- | --- |");
for (const [name, day] of [
  ["40 mails", busyDay(40)],
  ["80 mails", busyDay(80)],
  ["120 mails", busyDay(120)],
  ["200 mails (busy)", busyDay(200)],
  [`the ${all.length} dev mails at once`, all],
] as const) {
  const best = readsInDay(day, "all day");
  const worst = readsInDay(day, "evening");
  console.log(
    `| ${name} | ${count(day, "sorted")} | ${count(day, "forModel")} | ${best.reads} | ${best.left} | ${worst.reads} | ${worst.left} |`,
  );
}
let waiting = 0;
let most = 0;
const byDay = Map.groupBy(laneMails, ({ receivedAt }) => receivedAt.slice(0, 10));
for (const mails of byDay.values()) {
  waiting = readsInDay(mails.map(arriving), "evening", waiting).left;
  most = Math.max(most, waiting);
}
console.log(
  `the ${all.length} dev mails on their own ${byDay.size} dates: at most ${most} left unread on any evening, ${waiting} at the end`,
);
