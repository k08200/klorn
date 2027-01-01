/**
 * The public playground under the four states (FOUR_STATES_ENABLED on for everyone): the
 * same reading and the same rules as for a real mail, for one a stranger pasted. Nobody is
 * signed in, so there is no history, no open matter and no sender check, and the page says
 * where the mail would stand as a first mail. One model call, never retried: no answer is
 * said as such and never replaced by a guess.
 */

import type { MailState } from "@klorn/contract";
import {
  type SortFailure,
  type VisitorModel,
  visitorCalls,
} from "../judge/v3/playground-own-key.js";
import { createCompletion } from "../llm/openai.js";
import { parseTimeZoneInput } from "../time-zone.js";
import { mailStateModel, parseStateAnswer, stateRequest } from "./prompt.js";
import { settleAnswer } from "./settle.js";
import { whyLine } from "./why.js";

/** Below the page's own limit (CLASSIFY_TIMEOUT_SECONDS, 40), so the visitor gets an answer. */
const ANSWER_MS = 30_000;

export interface PlaygroundMail {
  from: string;
  subject: string;
  body: string | null;
  /** The visitor's browser zone, unvalidated. */
  timeZone?: string | undefined;
}

export interface PlaygroundStateVerdict {
  engine: "states";
  state: MailState;
  why: string | null;
  /** The phone would ring for it. */
  rings: boolean;
  model: string;
}

export interface PlaygroundStateResult {
  verdict: PlaygroundStateVerdict | null;
  failure?: SortFailure;
}

type Complete = Parameters<typeof visitorCalls>[1];

export async function readPlaygroundState(
  mail: PlaygroundMail,
  options: { language?: string | undefined; visitor?: VisitorModel; now?: Date } = {},
): Promise<PlaygroundStateResult> {
  const complete = createCompletion as unknown as Complete;
  const visitor = options.visitor ? visitorCalls(options.visitor, complete) : null;
  const signal = AbortSignal.timeout(ANSWER_MS);
  const request = stateRequest({
    receivedAt: options.now ?? new Date(),
    timeZone: parseTimeZoneInput(mail.timeZone) ?? "UTC",
    owner: { name: null, address: null },
    history: [],
    matters: [],
    stands: null,
    senderCheck: "none",
    automatic: false,
    from: mail.from,
    to: "",
    cc: null,
    subject: mail.subject,
    body: mail.body ?? "",
  });
  const model = visitor?.options.model ?? mailStateModel();
  try {
    const response = await (visitor?.options.complete ?? complete)(
      { ...request, model },
      {
        ...(visitor && { credentials: visitor.options.credentials }),
        // The visitor is waiting, so not behind the background queue.
        priority: "foreground",
        request: { maxRetries: 0, signal },
      },
    );
    const answer = parseStateAnswer(response.choices[0]?.message?.content ?? "");
    if (!answer) return { verdict: null, failure: { kind: "unreadable" } };
    const settled = settleAnswer(answer, { senderCheck: "none", suspicious: false, before: null });
    return {
      verdict: {
        engine: "states",
        state: settled.state,
        why: whyLine(settled.reason, options.language),
        rings: settled.ring,
        model: response.model ?? model,
      },
    };
  } catch (error) {
    return {
      verdict: null,
      failure: visitor?.failure(signal.aborted) ?? { kind: "provider", error },
    };
  }
}
