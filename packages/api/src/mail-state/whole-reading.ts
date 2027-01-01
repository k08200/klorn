/** The questions of whole.ts put to the model, and when a matter that waits comes back. */

import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";
import { isUrgent } from "./own-words.js";
import {
  leftRequest,
  needsFloor,
  parseLeft,
  parseWhole,
  type Verdict,
  verdictOf,
  type WholeInput,
  wholeRequest,
  withFloor,
} from "./whole.js";
import { afterWorkingDays, answerDue, morningAfter } from "./working-days.js";

export type Ask = (request: ChatCompletionCreateParamsNonStreaming) => Promise<string>;

/** The second question, for what would be put away. */
export async function throughFloor(
  verdict: Verdict,
  input: WholeInput,
  ask: Ask,
): Promise<Verdict> {
  if (!needsFloor(verdict) || verdict.reason === "caution") return verdict;
  return withFloor(verdict, parseLeft(await ask(leftRequest(input))), input);
}

/** null: no answer that can be used. */
export async function readWhole(input: WholeInput, ask: Ask): Promise<Verdict | null> {
  const answer = parseWhole(await ask(wholeRequest(input)));
  return answer && throughFloor(verdictOf(answer, input), input, ask);
}

/**
 * The morning after the day they named, else when an answer is late. An automatic mail is no
 * answer: what the user's patience had left runs on.
 */
export function comesBack(
  { state, day, promised }: Verdict,
  { at, timeZone, own, automatic, body }: WholeInput,
  before: Date | null,
): Date | null {
  if (state !== "waiting") return null;
  if (day && promised) return morningAfter(day, timeZone);
  if (own) return answerDue(at, timeZone, { ring: isUrgent(body), dueAt: day });
  const late = afterWorkingDays(at, timeZone);
  return automatic && before && before > at && before < late ? before : late;
}
