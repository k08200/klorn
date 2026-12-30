// Throwaway: sends the two captured live prompts to the live model, three times each.
import { readFileSync } from "node:fs";
import { createCompletion } from "../src/llm/openai.js";
import { briefingCopy } from "../src/pim/briefing-copy.js";
import { parseBriefingAnswer, renderBriefingAnswer } from "../src/pim/briefing-picks.js";
const cap = JSON.parse(readFileSync("eval/video-capture.json", "utf8"));
const ask = async (p: any) => {
  const { model: _m, ...rest } = p;
  const r = await createCompletion({ ...rest, model: "claude-haiku-5-5" });
  return { text: r.choices[0]?.message?.content?.trim() ?? "", model: r.model };
};
const one = async (i: number) => {
  const [b, d] = await Promise.all([ask(cap.briefing), ask(cap.reply)]);
  let shown = "UNUSABLE";
  try {
    const a = parseBriefingAnswer(JSON.parse(b.text), new Map(cap.refs));
    if (a) shown = renderBriefingAnswer(a, briefingCopy("en"));
  } catch {}
  return { i, briefingRaw: b, briefingShown: shown, reply: d };
};
const out = await Promise.all([1, 2, 3].map(one));
console.log(`VIDEOOUT ${Buffer.from(JSON.stringify(out), "utf8").toString("base64")}`);
process.exit(0);
