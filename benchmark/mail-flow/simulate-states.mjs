/**
 * Does the learning of the four states find what people want, and does it get right what it had
 * wrong? Made-up people with a hidden taste, a year of mail each. Free: no model is asked.
 *   node benchmark/mail-flow/simulate-states.mjs
 */
import { pathToFileURL } from "node:url";
import { ASKS_A_DAY, stateFor } from "./learn-states.mjs";

const DAY = 86_400_000;
const HOUSES = Array.from({ length: 15 }, (_, i) => `news@house${i + 1}.example`);
/** Situations whose state is open to taste, with what the standard says. */
const KINDS = [[9, "see"], [31, "see"], [33, "mine"], [42, "see"], [55, "mine"], [68, "see"]];

/** wants: the state this person would give it, or null for what the standard says. */
export const people = [
  { name: "as the standard", wants: () => null },
  { name: "offers are work for them", wants: (m) => (m.situation === 31 ? "mine" : null) },
  { name: "two houses are theirs to do", wants: (m) => (m.house < 2 ? "mine" : null) },
  { name: "only when it asks something", wants: (m) => (m.situation === 33 || m.situation === 9 ? (m.signs.asks ? "mine" : "see") : null) },
  { name: "changes their mind in July", wants: (m) => (m.situation === 42 && m.month >= 6 ? "mine" : m.situation === 55 && m.month >= 6 ? "see" : null) },
];

function random(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** how: "learns" (learn-states.mjs), "fixed" (the same for all), "stops" (an error ends the rule). */
export function simulate(person, seed, how = "learns") {
  const next = random(seed);
  let lessons = [];
  const start = Date.UTC(2027, 0, 1);
  const quarters = [0, 1, 2, 3].map(() => ({ mails: 0, wrong: 0, again: 0, asks: 0 }));
  const corrected = new Map();
  let [day, asked] = [-1, 0];
  const n = 1800;
  for (let i = 0; i < n; i++) {
    const now = start + (i / n) * 365 * DAY;
    if (Math.floor(now / DAY) !== day) [day, asked] = [Math.floor(now / DAY), 0];
    const house = Math.floor(next() * HOUSES.length);
    const [situation, state] = KINDS[Math.floor(next() * KINDS.length)];
    const signs = { asks: next() < 0.3, money: next() < 0.3, day: next() < 0.3, file: false, knows: false };
    const mail = { address: HOUSES[house], house, situation, state, signs, verified: true, unsure: next() < 0.15, month: Math.floor((i / n) * 12) };
    const right = person.wants(mail) ?? state;
    const q = quarters[Math.min(3, Math.floor((i / n) * 4))];
    const got = how === "fixed" ? { state, ask: mail.unsure } : stateFor(mail, lessons, now);
    q.mails += 1;
    const teach = () => lessons.push({ at: now, address: mail.address, situation, signs, state: right });
    if (got.ask && asked < ASKS_A_DAY) {
      asked += 1;
      q.asks += 1;
      if (how !== "fixed") teach();
      continue;
    }
    if (got.state === right) continue;
    q.wrong += 1;
    // The very same kind of mail that they had put right before.
    const key = `${house}|${situation}|${signs.asks}|${right}`;
    if (corrected.has(key)) q.again += 1;
    // Six in ten errors are seen and put right.
    if (next() < 0.6) {
      corrected.set(key, now);
      if (how === "stops") lessons = lessons.filter((e) => e.situation !== situation || e.address !== mail.address);
      else if (how === "learns") teach();
    }
  }
  return quarters;
}

export function mean(person, how, seeds = 20) {
  const out = [0, 1, 2, 3].map(() => ({ wrong: 0, again: 0, asks: 0, mails: 0 }));
  for (let seed = 1; seed <= seeds; seed++) for (const [i, q] of simulate(person, seed, how).entries()) for (const k of Object.keys(out[i])) out[i][k] += q[k] / seeds;
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  for (const p of people) {
    console.log(p.name);
    for (const how of ["fixed", "stops", "learns"]) {
      const [a, , , d] = mean(p, how);
      const f = (q) => `wrong ${((q.wrong / q.mails) * 100).toFixed(1)}%, the same again ${q.again.toFixed(1)}, asked ${q.asks.toFixed(0)}`;
      console.log(`  ${how.padEnd(7)} first 3 months: ${f(a)} | last 3: ${f(d)}`);
    }
  }
