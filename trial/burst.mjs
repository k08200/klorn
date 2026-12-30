// burst.mjs <parallel> <rounds>: the heaviest reads at once, to compare database pool sizes
import { readFileSync } from "node:fs";
const [n, k] = process.argv.slice(2).map(Number); const u = JSON.parse(readFileSync("/tmp/tokens.json", "utf8"))[0]; const ms = []; let bad = 0; const t0 = Date.now();
for (let r = 0; r < k; r++) await Promise.all(Array.from({ length: n }, async (_, i) => { const t = Date.now(); try { const a = await fetch(`http://localhost${i % 2 ? "/api/today/needs-you" : "/api/inbox/customer-replies"}`, { headers: { authorization: `Bearer ${u.token}` } }); await a.text(); if (!a.ok) bad++; } catch { bad++; } ms.push(Date.now() - t); }));
ms.sort((a, b) => a - b); console.log(`   ${n} at once x ${k}: median ${ms[ms.length >> 1]} ms, p95 ${ms[Math.floor(ms.length * 0.95)]}, slowest ${ms.at(-1)}, failed ${bad}, ${(ms.length / ((Date.now() - t0) / 1000)).toFixed(1)} per second`);
