/**
 * Per-provider execution of one mail action over many messages
 * (docs/design/mail-cleanup-actions.md, PR2, design §1). Every message is acted on
 * in its own stored account; the outcome of each comes back by email id, as a
 * fixed code on failure (never the provider's text).
 *
 *   - Gmail: label actions (archive, spam, not spam and their inverses) go out as
 *     `messages.batchModify` of at most 500 ids per account; trash and untrash have
 *     no batch call and run one at a time, as the per-call quota was always given.
 *   - Outlook: at most 4 Graph calls in flight per batch (Graph throttles per
 *     mailbox); a 429 is retried with backoff, then reported as rate limited so the
 *     caller can retry those messages later (the ledger keeps them).
 *   - IMAP: started together, so the session queue coalesces them into one login
 *     and one UID MOVE (providers/imap-session.ts).
 *   - Anything else (KLORN, a provider with no action surface): each answers
 *     unsupported.
 */

import { publicFailure } from "../public-failure.js";
import { logDbFailure } from "../report-db-failure.js";
import {
  ARCHIVE_CHANGE,
  batchModifyGmail,
  GMAIL_BATCH_MODIFY_MAX,
  type LabelChange,
  NOT_SPAM_CHANGE,
  SPAM_CHANGE,
  UNARCHIVE_CHANGE,
} from "./gmail-label-actions.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import { mailActionsForProvider } from "./providers/dispatch.js";
import type { MailProviderActions, SimpleMailActionResult } from "./providers/types.js";

/** The provider call a ledger step makes: an action, or the undo of one. */
export type ProviderStep =
  | "trash"
  | "untrash"
  | "archive"
  | "unarchive"
  | "markSpam"
  | "unmarkSpam";

export interface RunTarget {
  emailId: string;
  providerMessageId: string;
  linkedInboxAccountId: string | null;
  provider: InboxProviderName;
}

export type RunOutcome = { ok: true; restoredMessageId?: string } | { ok: false; code: string };

/** A soft `{ error }` is the not-connected class (providers/types.ts). */
export const CODE_NOT_CONNECTED = "NOT_CONNECTED";
export const CODE_UNSUPPORTED = "UNSUPPORTED";

const GMAIL_CHANGE: Partial<Record<ProviderStep, LabelChange>> = {
  archive: ARCHIVE_CHANGE,
  unarchive: UNARCHIVE_CHANGE,
  markSpam: SPAM_CHANGE,
  unmarkSpam: NOT_SPAM_CHANGE,
};

const OUTLOOK_CONCURRENCY = 4;
const OUTLOOK_RETRY_DELAYS_MS = [500, 2_000];

export interface RunnerDeps {
  sleep: (ms: number) => Promise<void>;
}

const DEFAULT_DEPS: RunnerDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function outcomeOf(result: SimpleMailActionResult): RunOutcome {
  if ("unsupported" in result) return { ok: false, code: CODE_UNSUPPORTED };
  if ("error" in result) return { ok: false, code: CODE_NOT_CONNECTED };
  return result.restoredMessageId
    ? { ok: true, restoredMessageId: result.restoredMessageId }
    : { ok: true };
}

/** A Graph call's HTTP status, read from the provider's error (outlook.ts GraphHttpError). */
function graphStatusOf(err: unknown): number | null {
  const status = (err as { graphStatus?: unknown } | null)?.graphStatus;
  return typeof status === "number" ? status : null;
}

function thrownCode(err: unknown): string {
  const status = graphStatusOf(err);
  if (status === 429) return "PROVIDER_RATE_LIMITED";
  if (status === 404 || status === 410) return "PROVIDER_NOT_FOUND";
  if (status !== null && status >= 500) return "PROVIDER_UNAVAILABLE";
  return publicFailure(err, "mail").code;
}

async function callStep(
  userId: string,
  actions: MailProviderActions,
  step: ProviderStep,
  target: RunTarget,
): Promise<RunOutcome> {
  try {
    const result = await actions[step](
      userId,
      target.providerMessageId,
      target.linkedInboxAccountId,
    );
    return outcomeOf(result);
  } catch (err) {
    const code = thrownCode(err);
    // A dead grant fails every message the same way: no line each.
    if (code !== "PROVIDER_AUTH_FAILED") {
      logDbFailure("[MAIL-ACTIONS] provider step failed", err, { ids: { userId, step } });
    }
    return { ok: false, code };
  }
}

async function runGmail(
  userId: string,
  step: ProviderStep,
  targets: readonly RunTarget[],
  results: Map<string, RunOutcome>,
): Promise<void> {
  const change = GMAIL_CHANGE[step];
  const actions = mailActionsForProvider("GOOGLE");
  if (!change) {
    for (const target of targets)
      results.set(target.emailId, await callStep(userId, actions, step, target));
    return;
  }
  for (const group of groupByAccount(targets)) {
    for (let i = 0; i < group.length; i += GMAIL_BATCH_MODIFY_MAX) {
      const chunk = group.slice(i, i + GMAIL_BATCH_MODIFY_MAX);
      const outcome = await batchOutcome(userId, chunk, change);
      for (const target of chunk) results.set(target.emailId, outcome);
    }
  }
}

async function batchOutcome(
  userId: string,
  chunk: readonly RunTarget[],
  change: LabelChange,
): Promise<RunOutcome> {
  try {
    const result = await batchModifyGmail(
      userId,
      chunk.map((target) => target.providerMessageId),
      change,
      chunk[0]?.linkedInboxAccountId ?? null,
    );
    return "error" in result ? { ok: false, code: CODE_NOT_CONNECTED } : { ok: true };
  } catch (err) {
    const code = thrownCode(err);
    if (code !== "PROVIDER_AUTH_FAILED") {
      logDbFailure("[MAIL-ACTIONS] Gmail batchModify failed", err, { ids: { userId } });
    }
    return { ok: false, code };
  }
}

function groupByAccount(targets: readonly RunTarget[]): RunTarget[][] {
  const groups = new Map<string, RunTarget[]>();
  for (const target of targets) {
    const key = target.linkedInboxAccountId ?? "";
    groups.set(key, [...(groups.get(key) ?? []), target]);
  }
  return [...groups.values()];
}

async function runOutlookOne(
  userId: string,
  actions: MailProviderActions,
  step: ProviderStep,
  target: RunTarget,
  deps: RunnerDeps,
): Promise<RunOutcome> {
  let outcome = await callStep(userId, actions, step, target);
  for (const delay of OUTLOOK_RETRY_DELAYS_MS) {
    if (outcome.ok || outcome.code !== "PROVIDER_RATE_LIMITED") return outcome;
    await deps.sleep(delay);
    outcome = await callStep(userId, actions, step, target);
  }
  return outcome;
}

async function runOutlook(
  userId: string,
  step: ProviderStep,
  targets: readonly RunTarget[],
  results: Map<string, RunOutcome>,
  deps: RunnerDeps,
): Promise<void> {
  const actions = mailActionsForProvider("OUTLOOK");
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const target = targets[next++];
      results.set(target.emailId, await runOutlookOne(userId, actions, step, target, deps));
    }
  };
  await Promise.all(Array.from({ length: Math.min(OUTLOOK_CONCURRENCY, targets.length) }, worker));
}

async function runEach(
  userId: string,
  provider: InboxProviderName,
  step: ProviderStep,
  targets: readonly RunTarget[],
  results: Map<string, RunOutcome>,
): Promise<void> {
  const actions = mailActionsForProvider(provider);
  // IMAP queues per account and coalesces what is in flight together; every
  // other provider here answers unsupported without a network call.
  const outcomes = await Promise.all(
    targets.map((target) => callStep(userId, actions, step, target)),
  );
  for (const [index, target] of targets.entries()) results.set(target.emailId, outcomes[index]);
}

/** Run one provider step over many messages; the outcome of each, by email id. */
export async function runProviderStep(
  userId: string,
  step: ProviderStep,
  targets: readonly RunTarget[],
  deps: RunnerDeps = DEFAULT_DEPS,
): Promise<Map<string, RunOutcome>> {
  const results = new Map<string, RunOutcome>();
  const byProvider = new Map<InboxProviderName, RunTarget[]>();
  for (const target of targets) {
    byProvider.set(target.provider, [...(byProvider.get(target.provider) ?? []), target]);
  }
  for (const [provider, group] of byProvider) {
    if (provider === "GOOGLE") await runGmail(userId, step, group, results);
    else if (provider === "OUTLOOK") await runOutlook(userId, step, group, results, deps);
    else await runEach(userId, provider, step, group, results);
  }
  return results;
}
