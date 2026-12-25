#!/usr/bin/env node
// Converts Klorn's lane benchmark (gold lane + rule id) into product-neutral
// mails and CANDIDATE answers to the three questions.
//
//   node benchmark/email-triage/convert-lane-bench.mjs \
//     [--in=packages/api/eval/lane-bench-v1.json] [--out=benchmark/email-triage/data] [--part=boundary]
//
// An answer is "derived" when the rule id fixes it, and "review" when the lane
// never carried it (the conversion writes a default and marks the question).
// corrections.json holds the mails whose text says otherwise than their rule.
// Real companies become invented ones (brands.json), and every mail gets a
// neutral id: the old ids give answers away. data/id-map.json leads back to the
// old ids; it is for tools only and is never shown to a labeler or a model.
// Nothing this writes is an answer key: see docs/benchmark/email-triage-standard.md §8.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { inventor, loadBrands } from "./invented.mjs";
import { arg } from "./lib.mjs";

const SCHEDULING_CLASSES = new Set(["calendar_invite", "calendar_change", "availability_request"]);
const personalOrScheduling = (item) => (SCHEDULING_CLASSES.has(item.mailClass) ? "scheduling" : "personal");

// rule id → answers. `review` lists the questions the rule does not settle.
const BY_RULE = {
  P1: (i) => ({ act: "within_24h", kind: personalOrScheduling(i), reply: "yes", review: [] }),
  P2: () => ({ act: "within_24h", kind: "personal", reply: "yes", review: ["reply"] }),
  P3: () => ({ act: "within_24h", kind: "record", reply: "no", review: [] }),
  // The lane says "a meeting is being set", not when the recipient has to answer:
  // an invitation for a meeting three hours away is still MEETING. Those inside
  // 24 hours are in corrections.json.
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
const corrections = JSON.parse(readFileSync("benchmark/email-triage/corrections.json", "utf8"));
const invent = inventor(loadBrands());
mkdirSync(out, { recursive: true });

// Numbered in the order of a hash, so neither the id nor the line order says
// anything about the answers.
const rank = (id) => createHash("sha256").update(`triage-id:${id}`).digest("hex");
const items = [...set.items].sort((a, b) => (rank(a.id) < rank(b.id) ? -1 : 1));
const newId = new Map(items.map((item, i) => [item.id, `m${String(i + 1).padStart(4, "0")}`]));
for (const id of Object.keys(corrections)) if (!newId.has(id)) throw new Error(`corrections.json: no mail ${id}`);

const mails = [];
const labels = [];
for (const item of items) {
  const derived = (BY_RULE[item.rule] ?? UNKNOWN)(item);
  const { why: corrected, ...fix } = corrections[item.id] ?? {};
  const answers = { ...derived, review: derived.review.filter((q) => !(q in fix)), ...fix };
  const id = newId.get(item.id);
  const whole = [item.from, item.to, item.cc, item.subject, item.body].join("\n");
  const text = (value) => invent(value, whole);
  mails.push({
    id,
    part,
    split: item.split === "heldout" ? "validation" : "dev",
    lang: item.lang,
    recipient: RECIPIENTS[item.persona],
    receivedAt: item.receivedAt,
    from: text(item.from),
    to: text(item.to),
    cc: text(item.cc),
    subject: text(item.subject),
    body: text(item.body),
    headers: { ...item.headers, listId: text(item.headers.listId) },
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
    id,
    act: answers.act,
    kind: answers.kind,
    reply: answers.reply,
    review: answers.review,
    source: `lane-bench-v1:${item.rule}`,
    ...(corrected && { corrected }),
  });
}
const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
writeFileSync(`${out}/${part}.mails.jsonl`, jsonl(mails));
writeFileSync(`${out}/${part}.candidate-labels.jsonl`, jsonl(labels));
writeFileSync(`${out}/id-map.json`, `${JSON.stringify(Object.fromEntries([...newId].map(([old, id]) => [id, old])), null, 1)}\n`);

const settled = labels.filter((l) => l.review.length === 0).length;
const per = (q) => labels.filter((l) => l.review.includes(q)).length;
console.log(`${labels.length} mails → ${out}/${part}.mails.jsonl, ${part}.candidate-labels.jsonl`);
console.log(`all three answers fixed by the rule: ${settled}; at least one to review: ${labels.length - settled}`);
console.log(`to review — act: ${per("act")}, kind: ${per("kind")}, reply: ${per("reply")}`);
