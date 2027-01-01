export type ModelStrength =
  | "quick"
  | "everyday"
  | "everydayEarlier"
  | "hard"
  | "hardEarlier"
  | "hardest";

/**
 * The only models a user may select, and the one place they are named: Settings,
 * the checks on what is saved, the plans and an own key all read this list, so a
 * model added here is there for every paid plan (founder, 31 Dec 2026: Free runs
 * the cheapest one, everyone else may pick any).
 *
 * Claude-only, native Anthropic ids (founder decision 2026-11-01: Klorn runs
 * on the Claude API only). A non-Claude id here would be silently served as
 * the provider's default Claude model, so the picker would lie about what
 * answers. Ids and prices are from Anthropic's models overview and pricing
 * pages (read 2026-12-31); each has its row in MODEL_RATES (model-fallback.ts).
 * Order matters: index 0 is the recommended default, then by price. Sonnet 5 and
 * Opus 4.8 stay because people have picked them. A model that needs an access
 * programme (Mythos) is not one Klorn can reach.
 *
 * Scope: User.chatModel applies ONLY to conversational surfaces (agent
 * conversations / chat). The firewall judge, summaries, drafts, and vision
 * stay on their measured pins (JUDGE_MODEL etc.) — a user's chat preference
 * must never silently change classification quality. While
 * AI_MODEL_CHOICE_ENABLED is on, the user picks per kind of work instead, sorting
 * included (work-models.ts).
 */
export interface CuratedModel {
  id: string;
  label: string;
  /** What it is good at; the clients have the words (`workModels.good.*`). */
  good: ModelStrength;
  note: string;
  /**
   * A paid-plan model (LOCKED tiers, docs/design/pricing-tiers.md: Free runs
   * on Haiku). With the paywall on, a non-entitled user cannot pick it
   * (PATCH /api/billing/models) and a stored pick is ignored
   * (llm-credentials.ts).
   */
  requiresPro: boolean;
}

/** The one chat model a non-entitled user talks in. */
export const FREE_CHAT_MODEL = "claude-haiku-5-5";

export const CURATED_MODELS: ReadonlyArray<CuratedModel> = [
  {
    id: FREE_CHAT_MODEL,
    label: "Claude Haiku 5.5",
    good: "quick",
    note: "Anthropic — fastest",
    requiresPro: false,
  },
  {
    id: "claude-sonnet-5-6",
    label: "Claude Sonnet 5.6",
    good: "everyday",
    note: "Anthropic — balanced",
    requiresPro: true,
  },
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    good: "everydayEarlier",
    note: "Anthropic — balanced, earlier version",
    requiresPro: true,
  },
  {
    id: "claude-opus-5-6",
    label: "Claude Opus 5.6",
    good: "hard",
    note: "Anthropic — for hard questions, pricier",
    requiresPro: true,
  },
  {
    id: "claude-opus-4-8",
    label: "Claude Opus 4.8",
    good: "hardEarlier",
    note: "Anthropic — for hard questions, earlier version",
    requiresPro: true,
  },
  {
    id: "claude-fable-5-2",
    label: "Claude Fable 5.2",
    good: "hardest",
    note: "Anthropic — strongest, priciest",
    requiresPro: true,
  },
] as const;

export const CURATED_MODEL_IDS: ReadonlyArray<string> = CURATED_MODELS.map((m) => m.id);

/** Recommended default for users who never picked (index 0 of the catalog). */
export const DEFAULT_CHAT_MODEL = CURATED_MODELS[0].id;

/** What a plan may run on Klorn's key: the one list per plan. */
export function modelsForPlan(entitled: boolean): string[] {
  return CURATED_MODELS.filter((m) => entitled || !m.requiresPro).map((m) => m.id);
}

export function isCuratedModel(id: string | null | undefined): boolean {
  return typeof id === "string" && CURATED_MODEL_IDS.includes(id);
}

/** Whether a curated id is a paid-plan model; false for anything outside the catalog. */
export function modelRequiresPro(id: string | null | undefined): boolean {
  return CURATED_MODELS.some((m) => m.id === id && m.requiresPro);
}
