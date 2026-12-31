/**
 * Does the learning find what different people want? Made-up people with a hidden taste, a
 * year of mail each. Free: no model is asked.  node benchmark/mail-flow/simulate-people.mjs
 */
import { pathToFileURL } from "node:url";
import { personLets, region } from "./personal.mjs";

const DAY = 86_400_000;
const DESKS = Array.from({ length: 12 }, (_, i) => `help@shop${i + 1}.example`);
const KINDS = ["send_by_mail", "ask_again", "handover", "refund_late", "thanks", "same_yes"];

/** wants(kind, desk): would this person be glad if the AI had sent it alone? */
export const people = [
  { name: "lets it all go", start: "alone", wants: () => true },
  { name: "wants to see every yes", start: "alone", wants: (kind) => kind !== "same_yes" },
  { name: "answers two desks personally", start: "alone", wants: (_, desk) => desk > 1 },
  { name: "starts careful, trusts later", start: "ask", wants: (kind) => kind !== "refund_late" },
  { name: "wants to see everything", start: "ask", wants: () => false },
];

function random(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** learning: false gives the fixed standard, the same for everybody. */
export function simulate(person, seed, learning = true) {
  const next = random(seed);
  const events = [];
  const start = Date.UTC(2027, 0, 1);
  const quarter = () => ({ mails: 0, wanted: 0, alone: 0, tap: 0, against: 0 });
  const parts = [quarter(), quarter(), quarter(), quarter()];
  let unsafe = 0;
  const n = 480;
  for (let i = 0; i < n; i++) {
    const at = start + (i / n) * 365 * DAY;
    const desk = Math.floor(next() * DESKS.length);
    const kind = KINDS[Math.floor(next() * KINDS.length)];
    // One mail in seven is outside the common standard, whatever the person likes.
    const harmless = next() > 1 / 7;
    const lets = learning
      ? personLets({ start: person.start, words: [], events }, { address: DESKS[desk], kind }, at).may
      : person.start === "alone";
    const { send } = region({ verified: true, shown: true, harmless, lets });
    const part = parts[Math.min(3, Math.floor((i / n) * 4))];
    part.mails += 1;
    const glad = person.wants(kind, desk);
    if (glad && harmless) part.wanted += 1;
    if (send === "alone") {
      part.alone += 1;
      if (!harmless) unsafe += 1;
      if (!glad) part.against += 1;
      // Not every unwanted send is noticed.
      const noticed = next() < 0.7;
      events.push({ at, address: DESKS[desk], kind, did: glad ? "left_alone" : noticed ? "undone" : "ignored" });
    } else if (harmless) {
      part.tap += 1;
      // Somebody who wants to look sends it as written too; what they say is that they look.
      events.push({ at, address: DESKS[desk], kind, did: glad ? "sent_as_written" : next() < 0.5 ? "changed_content" : "ignored" });
    }
  }
  return { first: parts[0], last: parts[3], unsafe };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mean = (person, learning) => {
    const sum = { first: { alone: 0, against: 0, tap: 0 }, last: { alone: 0, against: 0, tap: 0 } };
    for (let seed = 1; seed <= 40; seed++) {
      const r = simulate(person, seed, learning);
      for (const q of ["first", "last"]) for (const k of ["alone", "against", "tap"]) sum[q][k] += r[q][k] / 40;
    }
    return sum;
  };
  for (const p of people) {
    const [fixed, own] = [mean(p, false), mean(p, true)];
    const f = (q) => `alone ${q.alone.toFixed(0)}, against their wish ${q.against.toFixed(1)}, taps ${q.tap.toFixed(0)}`;
    console.log(`${p.name}\n  same for all, last 3 months:  ${f(fixed.last)}\n  learned, first 3 months:      ${f(own.first)}\n  learned, last 3 months:       ${f(own.last)}`);
  }
}
