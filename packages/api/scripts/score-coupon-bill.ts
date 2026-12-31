// biome-ignore-all lint/suspicious/noExplicitAny: a scorer for one measurement, not product code
/** Scores readCoupon and the higher-bill line on eval/coupon-blind-1.json and bill-blind-1.json: `npx tsx scripts/score-coupon-bill.ts` on a branch with both files of rules. No model, no cost. */
import { readFileSync } from "node:fs";

const { readCoupon } = await import("../src/mail/coupon-facts.js");
const { readBill, compareBill, isBillSubject } = await import("../src/mail/bill-facts.js");
const { localDateKey } = await import("../src/time-zone.js");
const { extractEmailAddress } = await import("../src/mail/email-address.js");
/** `npx tsx scripts/score-coupon-bill.ts 2` scores the second set. */
const SET = process.argv[2] ?? "1";
const load = (p: string) =>
  JSON.parse(readFileSync(new URL(`../eval/${p}-blind-${SET}.json`, import.meta.url), "utf8"))
    .items;
const out: string[] = [];
const C: any = {};
for (const m of load("coupon")) {
  const f = readCoupon({
    subject: m.subject,
    body: m.body,
    labels: m.labels,
    list: m.listUnsubscribe === true,
    receivedDay: localDateKey(new Date(m.receivedAt), "Asia/Seoul"),
  });
  const c = (C[m.lang] ??= { gives: 0, found: 0, code: 0, day: 0, look: 0, wrong: 0 });
  if (m.gives) {
    c.gives++;
    if (f) {
      c.found++;
      if ((f.code ?? null) === (m.code ?? null)) c.code++;
      else out.push(`CODE ${m.id} want ${m.code} got ${f.code}`);
      if ((f.lastDay ?? null) === (m.expires ?? null)) c.day++;
      else out.push(`DAY ${m.id} want ${m.expires} got ${f.lastDay}`);
    } else out.push(`MISSED ${m.id} [${m.kind}] list=${m.listUnsubscribe} ${m.subject}`);
  } else {
    c.look++;
    if (f) {
      c.wrong++;
      out.push(`WRONG ${m.id} [${m.kind}] ${m.subject}`);
    }
  }
}
const B: any = {};
for (const g of load("bill")) {
  const c = (B[g.lang] ??= { higher: 0, found: 0, exact: 0, look: 0, wrong: 0 });
  const M = g.mails.map((m: any) => ({
    ...m,
    at: new Date(m.receivedAt),
    addr: extractEmailAddress(m.from),
  }));
  const line = (k: number) => {
    const m = M[k];
    const f = readBill({ from: m.from, subject: m.subject, body: m.body });
    if (!f) return null;
    const others = M.filter(
      (o: any) => o.at < m.at && o.addr === m.addr && isBillSubject(o.subject),
    )
      .sort((a: any, b: any) => b.at - a.at)
      .slice(0, 10)
      .flatMap((o: any) => {
        const x = readBill({ from: o.from, subject: o.subject, body: o.body });
        return x ? [{ ...x, receivedAt: o.at }] : [];
      });
    return compareBill({ ...f, receivedAt: m.at }, others);
  };
  const n = M.length - 1;
  if (g.higher) {
    c.higher++;
    const r = line(n);
    const want = [...g.previous].reverse().slice(0, 3);
    if (!r)
      out.push(
        `BILL MISSED ${g.id} [${g.kind}] ${M[n].subject} read=${M.map((m: any) => readBill(m)?.amount ?? "-")} want=${[...g.previous, g.last]}`,
      );
    else {
      c.found++;
      const ok =
        r.amount === g.last &&
        r.earlier.length >= 2 &&
        r.earlier.every((e: any, i: number) => e.amount === want[i]);
      if (ok) c.exact++;
      else
        out.push(
          `BILL NUMBERS ${g.id} got ${r.amount}/${r.earlier.map((e: any) => e.amount)} want ${g.last}/${want}`,
        );
    }
    for (let k = 0; k < n; k++) if (line(k)) out.push(`BILL EARLY LINE ${g.id} mail ${k}`);
  } else {
    c.look++;
    let w = false;
    for (let k = 0; k <= n; k++) {
      const r = line(k);
      if (r) {
        w = true;
        out.push(
          `BILL WRONG ${g.id} [${g.kind}] mail ${k} ${r.amount} vs ${r.earlier.map((e: any) => e.amount)} ${M[k].subject}`,
        );
      }
    }
    if (w) c.wrong++;
  }
}
console.log("COUPON", JSON.stringify(C));
console.log("BILL", JSON.stringify(B));
console.log(out.join("\n"));
