/**
 * Does every model a person can pick answer? One made-up question that needs a
 * tool, the answer built on that tool's result, and one reply draft per model.
 *
 *   npx tsx scripts/model-switch-check.ts [--cap-usd=0.15]
 *
 * The pick goes the way of the app's switch: the choice stored for "chat" and
 * "drafts" (llm/work-models.ts), the models the plan allows, the credentials and
 * createCompletion, so the same adapter repairs what a model refuses. Only
 * Anthropic is asked, without a database: no ledger and no user is read.
 *
 * A model passes when it served all three calls itself. What was spent is counted
 * from the answers at list price. No call starts that, at its usual size, would
 * pass the cap; models are asked cheapest first. Exit 1 when a model failed or was
 * not asked.
 */

import type OpenAI from "openai";
import { CURATED_MODELS, modelsForPlan } from "../src/llm/model-catalog.js";
import { estimateModelCostUsd } from "../src/llm/model-fallback.js";
import { type CompletionOptions, createCompletion } from "../src/llm/openai.js";
import { readWorkModelChoice, resolveWorkModels } from "../src/llm/work-models.js";
import { writeReplyDraft } from "../src/mail/reply-draft-writer.js";

/** A call here in tokens, thinking included. */
const USUAL = { input: 1_000, output: 500 };
/** What a call site passes; the pick must take its place. */
const PINNED = "claude-haiku-5-5";
const MAX_TOKENS = 400;
const CALLS = 3;

const capUsd = Number(
  process.argv.find((a) => a.startsWith("--cap-usd="))?.split("=")[1] ?? "0.15",
);
if (!(capUsd > 0)) throw new Error("--cap-usd must be above 0");

let spentUsd = 0;
const reading: Promise<void>[] = [];

interface Billed {
  model?: string;
  usage?: Record<string, number | null>;
}
function count({ model, usage }: Billed): void {
  const read = (key: string) => Number(usage?.[key] ?? 0);
  // What went through the cache counts as fresh input.
  const prompt =
    read("input_tokens") + read("cache_creation_input_tokens") + read("cache_read_input_tokens");
  spentUsd += estimateModelCostUsd(model ?? "", prompt, read("output_tokens"));
}

// The adapter takes the fetch there is at its first call, so this one comes first.
const sendRequest = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const response = await sendRequest(input, init);
  if (response.ok) reading.push(response.clone().json().then(count));
  return response;
};

const TOOL = {
  type: "function" as const,
  function: {
    name: "list_events",
    description: "The user's calendar events of one day.",
    parameters: {
      type: "object",
      properties: { date: { type: "string", description: "YYYY-MM-DD" } },
      required: ["date"],
    },
  },
};
const EVENTS = JSON.stringify([{ title: "Visit to the printer", start: "14:00", end: "15:00" }]);
const MAIL = {
  from: "Mina Example <mina@example.com>",
  subject: "Flyers",
  body: "Hello, can you print 200 flyers by Friday? Please tell me what you need from me.",
  summary: null,
  actionItems: [],
  candidateProfile: null,
  voiceHint: "",
  toneHint: "",
  calendarFacts: null,
  threadBrief: null,
  attachments: null,
};

const usualCost = (model: string) => estimateModelCostUsd(model, USUAL.input, USUAL.output);

class CapReached extends Error {}

async function staysUnderCap(model: string): Promise<void> {
  await Promise.all(reading);
  if (spentUsd + usualCost(model) > capUsd) throw new CapReached();
}

async function check(model: string): Promise<string[]> {
  const choice = readWorkModelChoice({ chat: model, drafts: model });
  const served: string[] = [];
  const options: CompletionOptions = {
    credentials: { workModels: resolveWorkModels(choice, modelsForPlan(true)) },
    work: "chat",
    onServed: (by) => served.push(by.model),
  };
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: "You answer from the user's calendar. Today is 2027-01-04." },
    { role: "user", content: "Am I free on 2027-01-05 at 14:30? Look it up, then say so." },
  ];
  const ask = async () => {
    await staysUnderCap(model);
    const answer = await createCompletion(
      {
        model: PINNED,
        messages,
        tools: [TOOL],
        tool_choice: "auto",
        temperature: 0.3,
        max_tokens: MAX_TOKENS,
      },
      options,
    );
    return answer.choices[0]?.message;
  };

  const first = await ask();
  const call = first?.tool_calls?.[0];
  if (!first || call?.type !== "function") throw new Error("did not call the tool");
  messages.push(first, { role: "tool", tool_call_id: call.id, content: EVENTS });
  const line = (await ask())?.content?.trim();
  if (!line) throw new Error("gave no answer after the tool");

  await staysUnderCap(model);
  // `false`: the other way asks a second time when it doubts a claim.
  const draft = await writeReplyDraft(MAIL, options, false);
  if (!draft) throw new Error("wrote no draft");
  if (served.length !== CALLS || served.some((by) => by !== model)) {
    throw new Error(`was served by ${served.join(", ")}`);
  }
  return [`tool ${call.function.arguments}`, `answer ${line}`, `draft ${draft.slice(0, 160)}`];
}

const byPrice = [...CURATED_MODELS].sort((a, b) => usualCost(a.id) - usualCost(b.id));
let passed = 0;
for (const { id } of byPrice) {
  try {
    const lines = await check(id);
    passed += 1;
    console.log(`PASS ${id}`);
    for (const line of lines) console.log(`  ${line.replaceAll("\n", " ")}`);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    if (err instanceof CapReached) console.log(`NOT ASKED ${id}: the cap of $${capUsd} is near`);
    else console.log(`FAIL ${id}: ${why.slice(0, 300)}`);
  }
}
await Promise.all(reading);
console.log(`${passed} of ${byPrice.length} models passed, $${spentUsd.toFixed(4)} spent.`);
process.exit(passed === byPrice.length ? 0 : 1);
