// Stands in for Google: counts every mail that is handed over, by its subject. GET /count gives the list.
import { readFileSync } from "node:fs"; import https from "node:https"; import http from "node:http";
const sent = [];
const answer = (q, s) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => {
  const j = (o) => { s.writeHead(200, { "content-type": "application/json" }); s.end(JSON.stringify(o)); };
  if (q.url.includes("/messages/send")) { const raw = Buffer.from(JSON.parse(b).raw, "base64url").toString(); sent.push((/^Subject: (.*)$/m.exec(raw)?.[1] ?? "no subject").trim().replace(/=\?utf-8\?b\?(.*?)\?=/gi, (_, x) => Buffer.from(x, "base64").toString())); return j({ id: `s${sent.length}`, threadId: `t${sent.length}` }); }
  if (q.url.includes("/token")) return j({ access_token: "at", expires_in: 86400, token_type: "Bearer" });
  if (q.url.includes("/profile")) return j({ emailAddress: "t0@example.com", historyId: "1" });
  j({}); }); };
https.createServer({ key: readFileSync("/g/key.pem"), cert: readFileSync("/g/cert.pem") }, answer).listen(443);
http.createServer((q, s) => s.end(sent.join("\n"))).listen(8081);
