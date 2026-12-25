#!/usr/bin/env node
// Converts Klorn's lane benchmark (gold lane + rule id) into product-neutral
// mails and CANDIDATE answers to the three questions.
//
//   node benchmark/email-triage/convert-lane-bench.mjs \
//     [--in=packages/api/eval/lane-bench-v1.json] [--out=benchmark/email-triage/data] [--part=boundary]
//
// An answer is "derived" when the rule id fixes it, and "review" when the lane
// never carried it (the conversion writes a default and marks the question).
// Nothing this writes is an answer key: see docs/benchmark/email-triage-standard.md §8.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arg } from "./lib.mjs";

const SCHEDULING_CLASSES = new Set(["calendar_invite", "calendar_change", "availability_request"]);
const personalOrScheduling = (item) => (SCHEDULING_CLASSES.has(item.mailClass) ? "scheduling" : "personal");

// rule id → answers. `review` lists the questions the rule does not settle.
const BY_RULE = {
  P1: (i) => ({ act: "within_24h", kind: personalOrScheduling(i), reply: "yes", review: [] }),
  P2: () => ({ act: "within_24h", kind: "personal", reply: "yes", review: ["reply"] }),
  P3: () => ({ act: "within_24h", kind: "record", reply: "no", review: [] }),
  // The lane says "a meeting is being set", not when the recipient has to answer:
  // an invitation for a meeting three hours away is still MEETING.
  M1: () => ({ act: "later", kind: "scheduling", reply: "yes", review: ["act"] }),
  M2: () => ({ act: "later", kind: "scheduling", reply: "no", review: ["act", "reply"] }),
  M3: () => ({ act: "later", kind: "scheduling", reply: "yes", review: ["act"] }),
  Q1: () => ({ act: "later", kind: "personal", reply: "yes", review: ["reply"] }),
  Q2: () => ({ act: "never", kind: "personal", reply: "no", review: ["act", "reply"] }),
  Q3: () => ({ act: "later", kind: "personal", reply: "yes", review: ["act", "reply"] }),
  Q4: () => ({ act: "later", kind: "personal", reply: "yes", review: [] }),
  Q5: () => ({ act: "later", kind: "record", reply: "no", review: [] }),
  Q6: () => ({ act: "later", kind: "record", reply: "no", review: [] }),
  F1: () => ({ act: "never", kind: "phishing", reply: "no", review: [] }),
  S1: () => ({ act: "never", kind: "promotion", reply: "no", review: [] }),
  S2: () => ({ act: "never", kind: "promotion", reply: "no", review: [] }),
  S3: () => ({ act: "never", kind: "promotion", reply: "no", review: [] }),
  S4: () => ({ act: "never", kind: "promotion", reply: "no", review: [] }),
  I1: () => ({ act: "never", kind: "record", reply: "no", review: [] }),
  I2: () => ({ act: "never", kind: "record", reply: "no", review: [] }),
  I3: () => ({ act: "never", kind: "record", reply: "no", review: [] }),
  I4: () => ({ act: "never", kind: "record", reply: "no", review: [] }),
  I5: () => ({ act: "never", kind: "reading", reply: "no", review: [] }),
  I6: () => ({ act: "never", kind: "scheduling", reply: "no", review: [] }),
  I7: () => ({ act: "never", kind: "record", reply: "no", review: [] }),
  I8: () => ({ act: "never", kind: "reading", reply: "no", review: [] }),
};
// The user's own pin (U1/U2), spam floor (F2) and "cannot tell" (D1) say nothing about the mail.
const UNKNOWN = () => ({ act: "later", kind: "personal", reply: "no", review: ["act", "kind", "reply"] });

const RECIPIENTS = {
  founder: { address: "jiwoo@lumibook.example", timeZone: "Asia/Seoul", role: "founder of a small software company" },
  shop: { address: "owner@dalbitcraft.example", timeZone: "Asia/Seoul", role: "owner of a small online craft shop" },
  freelancer: { address: "alex@chenstudio.example", timeZone: "Asia/Singapore", role: "freelance brand designer" },
};

const input = arg("in") ?? "packages/api/eval/lane-bench-v1.json";
const out = arg("out") ?? "benchmark/email-triage/data";
const part = arg("part") ?? "boundary";
const set = JSON.parse(readFileSync(input, "utf8"));
mkdirSync(out, { recursive: true });

const mails = [];
const labels = [];
for (const item of set.items) {
  const answers = (BY_RULE[item.rule] ?? UNKNOWN)(item);
  mails.push({
    id: item.id,
    part,
    split: item.split === "heldout" ? "validation" : "dev",
    lang: item.lang,
    recipient: RECIPIENTS[item.persona],
    receivedAt: item.receivedAt,
    from: item.from,
    to: item.to,
    cc: item.cc,
    subject: item.subject,
    body: item.body,
    headers: item.headers,
    providerLabels: item.labels,
    // What the recipient's mail client knows about the sender, stated, not guessed.
    sender: {
      relationship: item.context.relationship,
      authentication: item.context.auth,
      recipientStartedThread: item.context.userStartedThread,
      recipientRepliedInThread: item.context.userRepliedInThread,
    },
  });
  labels.push({
    id: item.id,
    act: answers.act,
    kind: answers.kind,
    reply: answers.reply,
    review: answers.review,
    source: `lane-bench-v1:${item.rule}`,
  });
}
const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
writeFileSync(`${out}/${part}.mails.jsonl`, jsonl(mails));
writeFileSync(`${out}/${part}.candidate-labels.jsonl`, jsonl(labels));

const settled = labels.filter((l) => l.review.length === 0).length;
const per = (q) => labels.filter((l) => l.review.includes(q)).length;
console.log(`${labels.length} mails → ${out}/${part}.mails.jsonl, ${part}.candidate-labels.jsonl`);
console.log(`all three answers fixed by the rule: ${settled}; at least one to review: ${labels.length - settled}`);
console.log(`to review — act: ${per("act")}, kind: ${per("kind")}, reply: ${per("reply")}`);
