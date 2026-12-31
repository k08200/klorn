// count.mjs <hits.txt> <switch times.txt> <out.json...>: what broke, and how often each write stands in the database
import { readFileSync } from "node:fs";
const [hits, times, ...outs] = process.argv.slice(2); const H = new Map(readFileSync(hits, "utf8").trim().split("\n").map((l) => l.split("|")).map(([k, n]) => [k, Number(n)])); const T = readFileSync(times, "utf8").trim().split("\n").map((l) => l.split(" ")).map(([t, v]) => [Number(t), v]); let bad = 0;
for (const f of outs) { const { kind, proto, all } = JSON.parse(readFileSync(f, "utf8")); const W = all.filter((x) => x.key); const broken = all.filter((x) => x.s === 0); const other = all.filter((x) => x.s !== 0 && x.s >= 400); const h = (x) => H.get(x.key) ?? 0; const bw = broken.filter((x) => x.key);
  const lost = W.filter((x) => x.s > 0 && x.s < 300 && h(x) === 0).length; const twice = W.filter((x) => h(x) > 1).length; const ms = all.map((x) => x.ms).sort((a, b) => a - b);
  console.log(`   ${kind}: ${all.length} requests (${W.length} writes) by ${JSON.stringify(proto)}; BROKEN ${broken.length} (writes ${bw.length}: ${bw.filter((x) => h(x) === 0).length} never arrived, ${bw.filter((x) => h(x) === 1).length} written although no answer came); refused ${other.length}; answered but not there ${lost}; written twice ${twice}; slowest ${ms.at(-1)} ms`);
  for (const x of [...broken, ...other].slice(0, 12)) { const d = x.t - (T.filter(([t]) => t <= x.t).at(-1)?.[0] ?? x.t); console.log(`      ${x.key ? "write" : "read"} status ${x.s} ${x.e ?? ""} after ${x.ms} ms, sent ${d} ms after the last LIVE${x.reused === undefined ? "" : `, kept connection ${x.reused}`}`); }
  // who still gets an answer from the side that is no longer the front, and for how long
  const late = all.filter((x) => x.v && x.s === 200).map((x) => [x, T.filter(([t]) => t <= x.t).at(-1)]).filter(([x, w]) => w && x.v !== w[1]).map(([x, w]) => x.t - w[0]);
  console.log(`      answers from the OLD side after a switch: ${late.length}, later than 1 s: ${late.filter((d) => d > 1000).length}, the last one ${late.length ? Math.max(...late) : 0} ms after LIVE`);
  if (lost || twice) { console.log("FAIL lost or twice"); bad = 1; } else console.log(`PASS ${kind}: no write lost, none twice`);
  const near = (x) => T.some(([t]) => x.t + x.ms >= t - 500 && x.t <= t + 3000); const at = broken.filter(near); const names = {}; for (const x of broken) names[x.e] = (names[x.e] ?? 0) + 1;
  console.log(`      AT the ${T.length} switches ${at.length} broken: ${at.filter((x) => !x.key).length} reads, ${at.filter((x) => x.key && h(x) === 1).length} writes that arrived without an answer, ${at.filter((x) => x.key && h(x) === 0).length} writes that never arrived; elsewhere ${broken.length - at.length}; errors ${JSON.stringify(names)}`);
  if (kind.includes("not judged")) continue;
  if (broken.length || other.length) { console.log(`FAIL ${kind}: ${broken.length + other.length} requests did not go through`); bad = 1; } else console.log(`PASS ${kind}: every request went through`); }
process.exit(bad);
