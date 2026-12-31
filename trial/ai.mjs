// a made-up AI server: answers every question with one lane, after 0.4 s
import { createServer } from "node:http";
createServer((q, r) => { q.resume(); q.on("end", () => setTimeout(() => { r.setHeader("content-type", "application/json");
  r.end(JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: "trial", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ tier: "QUEUE", reason: "A reply is asked for by Friday.", confidence: 0.9 }) } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })); }, 400)); }).listen(8080);
