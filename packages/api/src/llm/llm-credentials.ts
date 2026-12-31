import { ownKeyLimitReached, ownKeyLimitSelect } from "../billing/own-ai-limit.js";
import { mayUseOwnKey, modelsOnKlornAi } from "../billing/plan-policy.js";
import { isEntitled } from "../billing/stripe.js";
import { plansV2OpenTo } from "../config.js";
import { decryptOptional } from "../crypto-tokens.js";
import { prisma } from "../db.js";
import { effectivePlanCached } from "../org/seat-cache.js";
import type { ProviderCredentials } from "../providers/index.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { CURATED_MODEL_IDS, FREE_CHAT_MODEL, isCuratedModel } from "./model-catalog.js";
import { aiModelChoiceOpenTo, readWorkModelChoice, resolveWorkModels } from "./work-models.js";

type UserWithKeys = {
  anthropicApiKey?: string | null;
  geminiApiKey?: string | null;
  chatModel?: string | null;
  aiModels?: unknown;
  aiKeyFailingSince?: Date | null;
  aiOwnKeyWeeklyCents?: number | null;
  aiOwnKeyWeeklyTokens?: number | null;
  plan?: string | null;
  role?: string | null;
};

/**
 * Decrypt one stored BYOK key, degrading to null (→ shared env key) if the
 * stored ciphertext is corrupt or pre-v1. A bad key must NOT take down
 * classification for the user: decryptToken throws deterministically on a
 * malformed value, so without this guard every email for that user would fail
 * at the credential step forever. We log + capture so the rot is visible (a
 * no-op captureError without a Sentry DSN is why the console line comes first),
 * then fall through to the env key — the same "degrade, don't die" posture
 * gmail.ts takes on a bad Google token.
 */
function safeDecrypt(
  value: string | null | undefined,
  label: string,
  userId: string,
): string | null {
  try {
    return decryptOptional(value);
  } catch (err) {
    logDbFailure("[BYOK] decrypt failed — falling back to the shared env key", err, {
      ids: { userId, key: label },
    });
    captureDbFailure("[BYOK] decrypt failed — falling back to the shared env key", err, {
      tags: { scope: "byok.decrypt" },
      extra: { userId, key: label },
    });
    return null;
  }
}

/**
 * Resolve a user's bring-your-own-key provider credentials. TOTAL by design —
 * this is awaited on the firewall hot path and inside batch loops (backfill,
 * summarize, naver, github), so a throw here would abort a whole sweep, not
 * just one email. On any failure (DB blip or corrupt stored key) it logs a
 * signal and returns the shared-env fallback ({} / null keys) instead of
 * throwing. A keyless user resolves to null keys, which getProviderChain
 * routes to the shared env provider unchanged.
 */
export async function getUserLlmCredentials(userId: string): Promise<ProviderCredentials> {
  const choiceOpen = aiModelChoiceOpenTo(userId);
  let user: UserWithKeys | null;
  try {
    // select only the BYOK columns — this runs on the firewall hot path, so
    // don't pull the whole row (tokens, hashes) per lookup; the narrow select
    // also makes the type precise (no cast) and would fail to compile if either
    // column were ever removed.
    user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        anthropicApiKey: true,
        geminiApiKey: true,
        chatModel: true,
        aiKeyFailingSince: true,
        ...ownKeyLimitSelect(userId),
        ...(choiceOpen ? { aiModels: true as const } : {}),
        plan: true,
        role: true,
      },
    });
  } catch (err) {
    logDbFailure("[BYOK] user lookup failed — falling back to the shared env key", err, {
      ids: { userId },
    });
    captureDbFailure("[BYOK] user lookup failed — falling back to the shared env key", err, {
      tags: { scope: "byok.lookup" },
      extra: { userId },
    });
    return {};
  }
  if (!user) return {};

  // Only a curated id counts — anything else (including the legacy schema
  // default) is treated as unset and the chat surface falls back to its env
  // default. Applied ONLY where a call site opts in via useUserModel
  // (conversational surfaces), never the judge/summarize/draft/vision pins.
  const chosenModel = isCuratedModel(user.chatModel) ? (user.chatModel as string) : undefined;

  // The pick per kind of work replaces the chat model while it is open.
  const picksFrom = (allowed: readonly string[]) =>
    choiceOpen
      ? { workModels: resolveWorkModels(readWorkModelChoice(user.aiModels, chosenModel), allowed) }
      : { userModel: chosenModel };

  // BYOK is a subscriber-only feature: bringing your own key must not be a way
  // to use Klorn for free. When the paywall is on, a non-entitled user's stored
  // key is ignored (resolves to the shared env key, which the locked FREE tier
  // can't reach anyway). Entitled users (paid/trial/comped/admin) keep BYOK.
  // So is the model: LOCKED tiers keep Free on Haiku. It is pinned here rather
  // than left to the chat surface's env default (CHAT_MODEL / AGENT_MODEL), so
  // a Sonnet/Opus pick stored before (or while subscribed) and any env change
  // leave Free on Haiku. PATCH /api/billing/models refuses new Pro picks.
  // A Klorn Teams seat counts (org/effective-tier.ts, read via org/seat-cache.ts).
  //
  // Under the new plans (billing/plan-policy.ts) an own key works on every plan
  // and brings every model; Klorn's AI runs the models of the plan.
  const holder = { userId, plan: await planForAi(userId, user), role: user.role };
  const planModels = modelsOnKlornAi(holder);
  // effective-tier: resolved
  const free = !isEntitled(holder.plan, holder.role ?? undefined);
  if (free && !(mayUseOwnKey(holder) && (user.anthropicApiKey || user.geminiApiKey))) {
    return { ...picksFrom(planModels), userModel: FREE_CHAT_MODEL };
  }
  /** The chat model while Klorn's AI answers. */
  const onKlornAi = () => {
    const picks = picksFrom(planModels);
    if (choiceOpen) return free ? { ...picks, userModel: FREE_CHAT_MODEL } : picks;
    const allowed = chosenModel !== undefined && planModels.includes(chosenModel);
    return { ...picks, userModel: allowed ? chosenModel : free ? FREE_CHAT_MODEL : undefined };
  };

  // Past the weekly limit the user set for their own key it is not used:
  // openai.ts makes everything but mail sorting wait.
  if ((user.anthropicApiKey || user.geminiApiKey) && (await ownKeyLimitReached(userId, user))) {
    return { quotaScope: userId, ...onKlornAi(), ownKeyAtLimit: true };
  }

  const anthropicApiKey = safeDecrypt(user.anthropicApiKey, "anthropicApiKey", userId);
  // Legacy slot: no new Gemini keys are accepted, but a stored one keeps
  // serving until the user clears it.
  const geminiApiKey = safeDecrypt(user.geminiApiKey, "geminiApiKey", userId);
  // On their own key every model of the catalog; else the plan decides. Klorn's
  // key can still stand in for a failing own one, so the plan's list goes along.
  return {
    anthropicApiKey,
    geminiApiKey,
    quotaScope: userId,
    ...(anthropicApiKey ? picksFrom(CURATED_MODEL_IDS) : onKlornAi()),
    ...((choiceOpen || plansV2OpenTo(userId)) && anthropicApiKey ? { planModels } : {}),
    ...(user.aiKeyFailingSince ? { ownKeyFailing: true } : {}),
  };
}

/**
 * The plan the user's AI runs on: their own, raised by a Klorn Teams seat. TOTAL like its caller: a failed seat lookup
 * is reported and counts as no seat, never as a throw. This runs on every LLM
 * call, so the seat is read through the short-lived seat cache: a removed
 * seat stops granting BYOK within SEAT_CACHE_TTL_MS (30 s), and a failed
 * lookup is reported once and then counts as no seat for 5 s.
 */
async function planForAi(
  userId: string,
  user: { plan?: string | null; role?: string | null },
): Promise<string> {
  const role = user.role ?? undefined;
  // Hot path: a seat only ever raises the plan, so an entitled own plan needs
  // no seat lookup.
  // effective-tier: own plan
  const ownPlan = user.plan ?? "FREE";
  if (isEntitled(ownPlan, role)) return ownPlan;
  try {
    return await effectivePlanCached({ id: userId, plan: ownPlan });
  } catch (err) {
    logDbFailure("[BYOK] seat lookup failed — treating the user as seatless", err, {
      ids: { userId },
    });
    captureDbFailure("[BYOK] seat lookup failed — treating the user as seatless", err, {
      tags: { scope: "byok.seat-lookup" },
      extra: { userId },
    });
    return ownPlan;
  }
}
