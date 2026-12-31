/**
 * Which model does which kind of AI work, as the user chose it: one pick for
 * everything, and one per kind where they want it otherwise. In force while
 * AI_MODEL_CHOICE_ENABLED is on.
 *
 * createCompletion (openai.ts) puts the pick in place of the call site's pinned
 * model, by the call's `work`. What runs is what was picked: the judge does not
 * escalate past it, and only a reached limit of the user's own (own-ai-limit.ts)
 * or a failing own key whose stand-in is outside the plan (credentials.planModels)
 * changes it. Reading pictures has its own pin and is not offered.
 */

import { featureOpenTo } from "../config.js";
import type { ProviderCredentials } from "../providers/index.js";
import { CURATED_MODELS, FREE_CHAT_MODEL, isCuratedModel, modelsForPlan } from "./model-catalog.js";
import { estimateModelCostUsd } from "./model-fallback.js";

export const AI_MODEL_CHOICE_FLAG = "AI_MODEL_CHOICE_ENABLED";
export function aiModelChoiceOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [AI_MODEL_CHOICE_FLAG]);
}

export const WORK_KINDS = ["sorting", "summaries", "chat", "drafts", "agent"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** Klorn's own model for a kind, whatever `all` says. */
export const RECOMMENDED = "recommended";

/**
 * As stored in User.aiModels. `all`: a model id, null = recommended everywhere.
 * A kind: a model id or RECOMMENDED, null = the same as `all`.
 */
export type WorkModelChoice = Record<"all" | WorkKind, string | null>;
export type WorkModels = Partial<Record<WorkKind, string>>;

/** The stored pick; before the first one here, the older chat model for chat and agent. */
export function readWorkModelChoice(stored: unknown, chatModel?: string | null): WorkModelChoice {
  const older = isCuratedModel(chatModel) ? (chatModel as string) : null;
  const none = { all: null, sorting: null, summaries: null, drafts: null };
  if (typeof stored !== "object" || stored === null) return { ...none, chat: older, agent: older };
  const raw = stored as Record<string, unknown>;
  const pick = (key: "all" | WorkKind) => {
    const value = raw[key];
    if (typeof value !== "string") return null;
    return isCuratedModel(value) || (key !== "all" && value === RECOMMENDED) ? value : null;
  };
  return {
    all: pick("all"),
    sorting: pick("sorting"),
    summaries: pick("summaries"),
    chat: pick("chat"),
    drafts: pick("drafts"),
    agent: pick("agent"),
  };
}

/** The models to run; a kind left out runs its recommended one. */
export function resolveWorkModels(choice: WorkModelChoice, allowed: readonly string[]): WorkModels {
  const models: WorkModels = {};
  for (const kind of WORK_KINDS) {
    const picked = choice[kind] ?? choice.all;
    if (picked !== null && allowed.includes(picked)) models[kind] = picked;
  }
  return models;
}

/** The model a call of this kind runs in: the user's pick, else the pinned one. */
export function workModel(
  credentials: ProviderCredentials | undefined,
  work: WorkKind | undefined,
  pinned: string,
): string {
  const picked = work && credentials?.workModels?.[work];
  if (picked) return picked;
  // The older pick reaches the conversational surfaces only, and holds Free to
  // its one chat model.
  const conversational = work === "chat" || work === "agent";
  return (conversational && credentials?.userModel) || pinned;
}

/** Klorn's own models, passed in: they are read from the environment in openai.ts. */
export type PinnedModels = Record<WorkKind, string>;

/** The settings screen's answer (GET and PUT /api/billing/work-models). */
export interface WorkModelView {
  choice: WorkModelChoice;
  /** The models the user may pick; the others need a higher plan. */
  models: Array<{ id: string; label: string; allowed: boolean }>;
  work: Array<{
    kind: WorkKind;
    recommended: { id: string; label: string };
    /** Per model id, how many times the limit the recommended one uses up. */
    times: Record<string, number>;
  }>;
}

/** Every catalog price has one ratio of input to output, so any mix gives the same factor. */
const SAMPLE_CALL = { input: 10_000, output: 1_000 };

function timesOf(model: string, recommended: string): number {
  const cost = (id: string) => estimateModelCostUsd(id, SAMPLE_CALL.input, SAMPLE_CALL.output);
  return Math.round((cost(model) / cost(recommended)) * 10) / 10;
}

export function workModelView(
  choice: WorkModelChoice,
  pinned: PinnedModels,
  entitled: boolean,
  /** What the plan, or an own key, may pick (billing/plan-policy.ts). */
  allowed: readonly string[] = modelsForPlan(entitled),
): WorkModelView {
  return {
    choice,
    models: CURATED_MODELS.map(({ id, label }) => ({ id, label, allowed: allowed.includes(id) })),
    work: WORK_KINDS.map((kind) => {
      const conversational = kind === "chat" || kind === "agent";
      const id = conversational && !entitled ? FREE_CHAT_MODEL : pinned[kind];
      return {
        kind,
        recommended: { id, label: CURATED_MODELS.find((m) => m.id === id)?.label ?? id },
        times: Object.fromEntries(CURATED_MODELS.map((m) => [m.id, timesOf(m.id, id)])),
      };
    }),
  };
}
