/**
 * What the chat turn cache (#2118) does to the input cost of a turn, by number
 * of tool rounds. Requests are built by the real adapter; tokens are counted as
 * characters, a cache read costs 0.1x and a 5-minute write 1.25x. It answers
 * "from how many rounds does it pay", not "how many dollars": for that compare
 * `pnpm cost-report --user=<id>` before and after turning the flag on.
 *
 *   npx vitest run src/__tests__/chat-turn-cache-cost.test.ts
 */

import type OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { CACHE_TOOL_RESULTS } from "../providers/anthropic-config.js";
import { buildAnthropicRequest } from "../providers/anthropic-native.js";

type Params = OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming;

const READ = 0.1;
const WRITE = 1.25;
/** Close to the live chat's system prompt and tool list. */
const SYSTEM = "s".repeat(8_100);
const TOOLS = [
  {
    type: "function",
    function: { name: "read_email", description: "d".repeat(13_500), parameters: {} },
  },
];

const lengthOf = (text: string) => text.length;

/** The request text in cache order, split after each cache breakpoint. */
function segments(body: ReturnType<typeof buildAnthropicRequest>["body"]): string[] {
  const parts: unknown[] = [
    ...(body.tools ?? []),
    ...(body.system ?? []),
    ...body.messages.flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content)),
  ];
  return parts.reduce<string[]>(
    (acc, part) => {
      const { cache_control: mark, ...rest } = (
        typeof part === "string" ? { text: part } : part
      ) as { cache_control?: unknown };
      const open = `${acc.at(-1)}${JSON.stringify(rest)}`;
      return [...acc.slice(0, -1), open, ...(mark ? [""] : [])];
    },
    [""],
  );
}

/**
 * Input cost of one turn with `rounds` tool rounds and the answer after them. `warm`: an
 * earlier question already stored the system prompt and the tool list.
 */
function turnCost(
  rounds: number,
  resultChars: number,
  cacheRounds: boolean,
  warm: boolean,
): number {
  const cached = new Set<string>();
  const messages: unknown[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: "What did they say?" },
  ];
  let cost = 0;
  for (let round = 0; round <= rounds; round++) {
    const { body } = buildAnthropicRequest(
      {
        model: "x",
        messages,
        tools: TOOLS,
        ...(cacheRounds ? { [CACHE_TOOL_RESULTS]: true } : {}),
      } as unknown as Params,
      "claude-haiku-5-5",
      { cacheTtl: "5m", effort: null },
    );
    const parts = segments(body);
    const tail = parts.at(-1)?.length ?? 0;
    const prefixes = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join(""));
    if (warm && round === 0) for (const p of prefixes) cached.add(p);
    // A breakpoint also finds what an earlier round stored before it.
    const marked = prefixes.at(-1) ?? "";
    const hit = Math.max(0, ...[...cached].filter((c) => marked.startsWith(c)).map(lengthOf));
    cost += hit * READ + (marked.length - hit) * WRITE + tail;
    for (const p of prefixes) cached.add(p);
    const id = `call-${round}`;
    messages.push(
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id, type: "function", function: { name: "read_email", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: id, content: String(round).repeat(resultChars) },
    );
  }
  return cost;
}

describe("input cost of a chat turn, cache on against off", () => {
  const change = (rounds: number, chars: number, warm: boolean) =>
    Math.round(
      (turnCost(rounds, chars, true, warm) / turnCost(rounds, chars, false, warm) - 1) * 100,
    );

  it.each([
    ["first question", false],
    ["system prompt already cached", true],
  ])("%s: costs a little more with one tool round and less from two on", (name, warm) => {
    const table = [0, 1, 2, 3, 4, 7].map((rounds) => ({
      case: name,
      rounds,
      "2k per result": `${change(rounds, 2_000, warm)}%`,
      "8k per result": `${change(rounds, 8_000, warm)}%`,
    }));
    process.stdout.write(`${table.map((row) => JSON.stringify(row)).join("\n")}\n`);
    for (const chars of [2_000, 8_000]) {
      expect(change(0, chars, warm)).toBe(0);
      expect(change(1, chars, warm)).toBeGreaterThan(0);
      expect(change(1, chars, warm)).toBeLessThan(20);
      expect(change(2, chars, warm)).toBeLessThan(0);
      expect(change(7, chars, warm)).toBeLessThan(-30);
    }
  });
});
