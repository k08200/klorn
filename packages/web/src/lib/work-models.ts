/**
 * The model per kind of AI work (GET and PUT /api/billing/work-models): one pick
 * for everything and one per kind. No React here: packages/api tests this file.
 */

export const WORK_KINDS = ["sorting", "summaries", "chat", "drafts", "agent"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** Klorn's own model for a kind, whatever the pick for everything is. */
export const RECOMMENDED = "recommended";

/**
 * `all`: a model id, null = recommended everywhere. A kind: a model id or
 * RECOMMENDED, null = the same as `all`.
 */
export type WorkModelChoice = Record<"all" | WorkKind, string | null>;

export interface WorkModels {
  choice: WorkModelChoice;
  models: Array<{ id: string; label: string; allowed: boolean }>;
  work: Array<{
    kind: WorkKind;
    recommended: { id: string; label: string };
    /** Per model id, how many times as fast as the cheapest model (Haiku) it uses up the limit. */
    times: Record<string, number>;
  }>;
}

/** Null while the choice is not open to the user, and for an answer this page cannot read. */
export function parseWorkModels(answer: unknown): WorkModels | null {
  const raw = (answer as { workModels?: Partial<WorkModels> | null } | null | undefined)
    ?.workModels;
  if (!raw?.choice || !Array.isArray(raw.models) || !Array.isArray(raw.work)) return null;
  const known = WORK_KINDS.every((kind) => raw.work?.some((w) => w.kind === kind));
  return known ? (raw as WorkModels) : null;
}

/** Whether a model uses up the limit faster or slower than the cheapest one. */
export function slowerOrFaster(times: number | undefined): "faster" | "slower" | null {
  if (times === undefined || times === 1) return null;
  return times > 1 ? "faster" : "slower";
}

/** Whether mail is sorted in another model than the recommended one. */
export function sortsInAnother({ choice, work }: WorkModels): boolean {
  const recommended = work.find((w) => w.kind === "sorting")?.recommended.id;
  const picked = choice.sorting ?? choice.all;
  return picked !== null && picked !== RECOMMENDED && picked !== recommended;
}
