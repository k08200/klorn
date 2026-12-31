// A long upload and a live connection through Caddy: slow.mjs <seconds> <out.json>
import { readFileSync, writeFileSync } from "node:fs"; import https from "node:https"; import { createRequire } from "node:module";
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"; const [secs, out] = process.argv.slice(2); const u = JSON.parse(readFileSync("/tmp/tokens.json", "utf8"))[0]; const t0 = Date.now(); const R = { ws: [] };
let stop = false; (function ws() { if (stop) return; const s = new WebSocket("ws://localhost/ws?type=web", ["klorn-ws-v1", u.token]); s.onopen = () => R.ws.push(["open", Date.now() - t0]); s.onclose = (e) => { R.ws.push(["closed", Date.now() - t0, e.code]); setTimeout(ws, 1000); }; s.onerror = () => {}; })();
const pad = "x".repeat(200000); const body = JSON.stringify({ type: "FACT", key: "slow-upload", content: pad }); const n = Number(secs); const step = Math.ceil(body.length / n);
const q = https.request({ host: "localhost", port: 443, path: "/api/memories", method: "POST", rejectUnauthorized: false, headers: { authorization: `Bearer ${u.token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (r) => { r.resume(); r.on("end", () => { R.upload = { status: r.statusCode, ms: Date.now() - t0 }; fin(); }); });
q.on("error", (e) => { R.upload = { error: e.code ?? e.message, ms: Date.now() - t0 }; fin(); });
let i = 0; const h = setInterval(() => { if (i * step >= body.length) { clearInterval(h); q.end(); return; } q.write(body.slice(i * step, (i + 1) * step)); i++; }, 1000);
function fin() { setTimeout(() => { stop = true; writeFileSync(out, JSON.stringify(R)); process.exit(0); }, 3000); }
