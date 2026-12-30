import { writeFileSync } from "node:fs";
const o = []; for (let i = 0; i < 3; i++) { const r = await fetch("http://localhost/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `t${i}${String.fromCharCode(64)}example.com`, password: `trial-only-${Math.random()}`, name: "t" }) }); const j = await r.json(); if (!j.token) throw new Error(`register ${r.status}`); o.push({ token: j.token, id: j.user.id }); }
writeFileSync("/tmp/tokens.json", JSON.stringify(o));
