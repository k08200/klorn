// Users during the switch: steady reads and writes, one live connection. Every request is written down.
// load.mjs <out.jsonl> <stop file> <per second>   users' tokens in /tmp/tokens.json
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const [out, stop, rate] = [process.argv[2], process.argv[3], Number(process.argv[4])];
const F = "http://localhost"; const users = JSON.parse(readFileSync("/tmp/tokens.json", "utf8"));
const put = (o) => appendFileSync(out, `${JSON.stringify(o)}\n`);
const PATHS = ["/api/health", "/api/auth/me", "/api/today/needs-you", "/api/inbox/customer-replies", "/api/inbox/firewall"];
// A kept connection can be closed by the reload in the very moment the next request goes out.
// A browser sends such a request again on a new connection when no answer had begun; so does this. Counted.
async function ask(path, u, init = {}, i = 0, again = false) {
  const t = Date.now(); const r = { t, path, m: init.method ?? "GET" };
  try {
    const a = await fetch(F + path, { ...init, signal: AbortSignal.timeout(30000), headers: { authorization: `Bearer ${u.token}`, ...(init.body ? { "content-type": "application/json" } : {}), ...(i % 2 ? { connection: "close" } : {}) } });
    const text = await a.text(); put({ ...r, s: a.status, ms: Date.now() - t, len: text.length, commit: text.match(/[0-9a-f]{40}/)?.[0].slice(0, 8) });
    return a.ok ? text : null;
  } catch (e) { if (!again && i % 2 === 0 && e.cause?.code === "UND_ERR_SOCKET" && Date.now() - t < 100) { put({ t, resent: path, m: r.m }); return ask(path, u, init, i, true); } put({ ...r, s: 0, ms: Date.now() - t, e: e.cause?.code ?? e.name }); return null; }
}
let going = true; const open = new Set();
const track = (p) => { open.add(p); p.finally(() => open.delete(p)); };
(async () => { for (let n = 1; going; n++) { // a write, then read back what was written
  const w = await ask("/api/auth/me", users[1], { method: "PATCH", body: JSON.stringify({ name: `w${n}` }) }, n);
  const b = await ask("/api/auth/me", users[1], {}, n);
  if (w && b && !b.includes(`"w${n}"`)) put({ t: Date.now(), lost: n });
  await new Promise((r) => setTimeout(r, 500)); } })();
let down = 0;
(function ws() { if (!going) return;
  const s = new WebSocket("ws://localhost/ws?type=web", ["klorn-ws-v1", users[0].token]);
  s.onmessage = () => { if (down) { put({ t: Date.now(), wsgap: Date.now() - down }); down = 0; } else if (!s.seen) put({ t: Date.now(), ws: "connected" }); s.seen = true; };
  s.onclose = (e) => { if (!going) return; if (!down) { down = Date.now(); put({ t: down, wsclosed: e.code }); } setTimeout(ws, 1000); }; })();
for (let i = 0; !existsSync(stop); i++) { track(ask(PATHS[i % PATHS.length], users[0], {}, i >> 3)); await new Promise((r) => setTimeout(r, 1000 / rate)); }
going = false; await Promise.all(open); process.exit(0);
