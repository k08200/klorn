// sum.mjs <out.jsonl>  -> one line of facts, exit 1 when a request failed or a write was lost
import { readFileSync } from "node:fs";
const r = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));
const q = r.filter((x) => "s" in x); const bad = q.filter((x) => x.s !== 200); const ms = q.map((x) => x.ms).sort((a, b) => a - b); const p = (f) => ms[Math.min(ms.length - 1, Math.floor(ms.length * f))];
const lost = r.filter((x) => x.lost).length; const by = {}; for (const x of q) if (x.path === "/api/health") by[x.commit] = (by[x.commit] ?? 0) + 1;
console.log(`   ${q.length} requests, ${bad.length} failed, ${r.filter((x) => x.resent).length} BROKEN and sent again, ${lost} writes lost, median ${p(0.5)} ms, p95 ${p(0.95)}, slowest ${ms.at(-1)}, answered by ${JSON.stringify(by)}, live connection opened ${r.filter((x) => x.ws).length}x, closed ${r.filter((x) => "wsclosed" in x).length}x, back after ${r.filter((x) => x.wsgap).map((x) => x.wsgap).join("/") || "-"} ms`);
const slow = {}; for (const x of q) { const k = x.path.split("/").pop(); slow[k] = Math.max(slow[k] ?? 0, x.ms); } console.log("   slowest by page", JSON.stringify(slow));
for (const x of bad.slice(0, 4)) console.log("   FAILED", JSON.stringify(x));
process.exit(q.length > 0 && !bad.length && !lost ? 0 : 1);
