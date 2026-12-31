// count.mjs <hits.txt> <switch times.txt> <out.json...>: what broke, and how often each write stands in the database
import { readFileSync } from "node:fs";
const [hits, times, ...outs] = process.argv.slice(2); const H = new Map(readFileSync(hits, "utf8").trim().split("\n").map((l) => l.split("|")).map(([k, n]) => [k, Number(n)])); const T = readFileSync(times, "utf8").trim().split("\n").map(Number); let bad = 0;
for (const f of outs) { const { kind, proto, all } = JSON.parse(readFileSync(f, "utf8")); const W = all.filter((x) => x.key); const broken = all.filter((x) => x.s === 0); const other = all.filter((x) => x.s !== 0 && x.s >= 400); const h = (x) => H.get(x.key) ?? 0; const bw = broken.filter((x) => x.key);
  const lost = W.filter((x) => x.s > 0 && x.s < 300 && h(x) === 0).length; const twice = W.filter((x) => h(x) > 1).length; const ms = all.map((x) => x.ms).sort((a, b) => a - b);
  console.log(`   ${kind}: ${all.length} requests (${W.length} writes) by ${JSON.stringify(proto)}; BROKEN ${broken.length} (writes ${bw.length}: ${bw.filter((x) => h(x) === 0).length} never arrived, ${bw.filter((x) => h(x) === 1).length} written although no answer came); refused ${other.length}; answered but not there ${lost}; written twice ${twice}; slowest ${ms.at(-1)} ms`);
  for (const x of [...broken, ...other].slice(0, 8)) { const d = T.map((t) => x.t - t).sort((a, b) => Math.abs(a) - Math.abs(b))[0]; console.log(`      ${x.key ? "write" : "read"} status ${x.s} ${x.e ?? ""} after ${x.ms} ms, sent ${d} ms from the nearest reload${x.reused === undefined ? "" : `, kept connection ${x.reused}`}`); }
  if (lost || twice) { console.log("FAIL lost or twice"); bad = 1; } else console.log(`PASS ${kind}: no write lost, none twice`);
  if (broken.length || other.length) { console.log(`FAIL ${kind}: ${broken.length + other.length} requests did not go through`); bad = 1; } else console.log(`PASS ${kind}: every request went through`); }
process.exit(bad);
