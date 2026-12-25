#!/usr/bin/env node
// Asks a model the three questions for every mail and writes a predictions file
// that score.mjs reads. Works with any OpenAI-compatible endpoint (hosted or
// local: Ollama, LM Studio, vLLM) and with the Anthropic Messages API.
//
//   TRIAGE_API_KEY=… node benchmark/email-triage/predict.mjs --model=<name> --out=out.jsonl \
//        [--api=openai|anthropic] [--base-url=http://localhost:11434/v1] \
//        [--part=boundary|phishing] [--mails=benchmark/email-triage/data/boundary.mails.jsonl] [--split=dev] \
//        [--limit=50] [--concurrency=4] [--prompt=benchmark/email-triage/prompt.md]
//
// Re-running with the same --out continues where it stopped. The key is read
// from the environment and never written anywhere.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { arg, parseAnswer, readJsonl } from "./lib.mjs";

const here = "benchmark/email-triage";
const model = arg("model");
const out = arg("out");
if (!model || !out) {
  console.error("usage: node benchmark/email-triage/predict.mjs --model=<name> --out=<file.jsonl> [--api=openai|anthropic] [--base-url=…]");
  process.exit(1);
}
const api = arg("api") ?? "openai";
const baseUrl = (arg("base-url") ?? (api === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1")).replace(/\/$/, "");
const key = process.env.TRIAGE_API_KEY ?? "";
// Without the comments that mark the shared rules (sync-rules.mjs).
const template = readFileSync(arg("prompt") ?? `${here}/prompt.md`, "utf8").replace(/^<!--.*-->\n/gm, "");
const split = arg("split") ?? "all";
const limit = Number(arg("limit") ?? Number.POSITIVE_INFINITY);
const concurrency = Math.max(1, Math.min(16, Number(arg("concurrency") ?? 4)));
const bodyCap = Number(arg("body-cap") ?? 6000);

const done = new Set(existsSync(out) ? readJsonl(out).map((r) => r.id) : []);
const part = arg("part") ?? "boundary";
if (!/^[a-z-]{1,40}$/.test(part)) {
  console.error("--part must be the name of a part in data/");
  process.exit(1);
}
const mails = readJsonl(arg("mails") ?? `${here}/data/${part}.mails.jsonl`)
  .filter((m) => split === "all" || m.split === split)
  .filter((m) => !done.has(m.id))
  .slice(0, limit);

function render(mail) {
  const values = {
    recipient: `${mail.recipient?.address ?? mail.to} (${mail.recipient?.role ?? "recipient"})`,
    receivedAt: mail.receivedAt,
    timeZone: mail.recipient?.timeZone ?? "unknown",
    relationship: mail.sender?.relationship ?? "unknown",
    authentication: mail.sender?.authentication ?? "unknown",
    startedThread: String(mail.sender?.recipientStartedThread ?? "unknown"),
    repliedInThread: String(mail.sender?.recipientRepliedInThread ?? "unknown"),
    listUnsubscribe: String(mail.headers?.listUnsubscribe ?? "unknown"),
    autoSubmitted: String(mail.headers?.autoSubmitted ?? "none"),
    providerLabels: (mail.providerLabels ?? []).join(",") || "none",
    from: mail.from,
    to: mail.to,
    cc: mail.cc ?? "",
    subject: mail.subject,
    body: String(mail.body ?? "").slice(0, bodyCap),
  };
  // One pass, so "{{…}}" written inside a mail is never expanded.
  return template.replace(/\{\{(\w+)\}\}/g, (whole, name) => (name in values ? values[name] : whole));
}

async function ask(prompt) {
  const request =
    api === "anthropic"
      ? {
          url: `${baseUrl}/v1/messages`,
          headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
          body: { model, max_tokens: 200, messages: [{ role: "user", content: prompt }] },
          text: (j) => j.content?.map((c) => c.text ?? "").join("") ?? "",
        }
      : {
          url: `${baseUrl}/chat/completions`,
          headers: key ? { authorization: `Bearer ${key}` } : {},
          body: { model, max_tokens: 200, messages: [{ role: "user", content: prompt }] },
          text: (j) => j.choices?.[0]?.message?.content ?? "",
        };
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(request.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...request.headers },
      body: JSON.stringify(request.body),
    });
    if (res.ok) return request.text(await res.json());
    if (attempt >= 3 || (res.status !== 429 && res.status < 500)) throw new Error(`HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

let next = 0;
let failed = 0;
async function worker() {
  while (next < mails.length) {
    const mail = mails[next++];
    const started = Date.now();
    try {
      const answer = parseAnswer(await ask(render(mail)));
      appendFileSync(out, `${JSON.stringify({ id: mail.id, ...answer, ms: Date.now() - started })}\n`);
    } catch (err) {
      failed++;
      console.error(`${mail.id}: ${err.message}`);
    }
  }
}
{
  console.error(`${mails.length} mails to ask (${done.size} already in ${out}), model ${model}, ${api} at ${baseUrl}`);
  await Promise.all(Array.from({ length: concurrency }, worker));
  console.error(`done; ${failed} failed (re-run to retry them)`);
  if (failed > 0) process.exitCode = 3;
}
