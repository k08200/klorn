/**
 * What to say about a write that failed.
 *
 * Two answers look alike and mean the opposite:
 *   - 503 RESTARTING: the API was about to restart and refused the write before
 *     any of it began. Nothing was sent or changed; press again in a minute.
 *   - no answer at all, or a 502: the request may have arrived and only its
 *     answer was lost. A mail may be on its way, so the screen never says that
 *     nothing was sent, and never just "try again".
 */
import { apiErrorField, apiErrorStatus } from "./entitlement";
import { serverErrorMessage } from "./server-error";
import { translateIn } from "./translate";
import { activeUiLocale } from "./ui-locale";

const RESTARTING = "RESTARTING";

/** For callers that read the response themselves (raw fetch). */
export const isRestartingCode = (code: unknown): boolean => code === RESTARTING;

/** The write was refused because the API restarts: nothing of it has begun. */
export const isRestarting = (err: unknown): boolean => isRestartingCode(apiErrorField(err, "code"));

export const restartingMessage = (): string => translateIn(activeUiLocale(), "write.restarting");

/** The screen's own sentence for a failed write, unless the API was restarting. */
export function writeFailure(err: unknown, sentence: string): string {
  return isRestarting(err) ? restartingMessage() : sentence;
}

/** Statuses a server in between gives when the API's own answer never came. */
const ANSWER_LOST = new Set([502, 504]);

export const isAnswerLost = (status: number | null): boolean =>
  status === null || ANSWER_LOST.has(status);

/**
 * The sentence for a mail that was not confirmed as sent.
 * `offline`: the device had no connection before the request was made, so it
 * cannot have left.
 */
export function sendFailure(err: unknown, sentence: string, offline: boolean): string {
  if (isRestarting(err)) return restartingMessage();
  const status = apiErrorStatus(err);
  if (status === null && offline) return translateIn(activeUiLocale(), "compose.error.network");
  const said = serverErrorMessage(err, "");
  // A 5xx without the API's own words comes from a server in between as well.
  if (isAnswerLost(status) || (said === "" && status !== null && status >= 500)) {
    return translateIn(activeUiLocale(), "chat.action.sendUnknown");
  }
  return said || sentence;
}

/** Asked before a send starts. */
export const isOffline = (): boolean => navigator.onLine === false;
