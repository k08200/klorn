/**
 * The model per kind of AI work (GET and PUT /api/billing/work-models): one pick
 * for questions, drafts and the assistant's work, and one per kind. No React here:
 * packages/api tests this file.
 */

export const WORK_KINDS = ["sorting", "summaries", "chat", "drafts", "agent"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** What the main list sets: work somebody asks for, and not each mail that comes in. */
export const QUESTION_KINDS: readonly WorkKind[] = ["chat", "drafts", "agent"];

/** Klorn's own model for a kind, whatever the pick for everything is. */
export const RECOMMENDED = "recommended";

/**
 * `all`: a model id, null = recommended everywhere. A kind: a model id or
 * RECOMMENDED, null = the same as `all`.
 */
export type WorkModelChoice = Record<"all" | WorkKind, string | null>;

export interface AiModel {
  id: string;
  label: string;
  /** A word for what it is good at (`workModels.good.*`). */
  good?: string;
  allowed: boolean;
}

export interface WorkModels {
  choice: WorkModelChoice;
  models: AiModel[];
  work: Array<{ kind: WorkKind; recommended: { id: string; label: string } }>;
  /** The AI runs on the user's own key: a stronger model costs them more. */
  ownKey?: boolean;
}

/** Null while the choice is not open to the user, and for an answer this page cannot read. */
export function parseWorkModels(answer: unknown): WorkModels | null {
  const raw = (answer as { workModels?: Partial<WorkModels> | null } | null | undefined)
    ?.workModels;
  if (!raw?.choice || !Array.isArray(raw.models) || !Array.isArray(raw.work)) return null;
  const known = WORK_KINDS.every((kind) => raw.work?.some((w) => w.kind === kind));
  return known ? (raw as WorkModels) : null;
}

/** What a kind runs in by choice: a model id, or RECOMMENDED. */
export function pickOf(choice: WorkModelChoice, kind: WorkKind): string {
  return choice[kind] ?? choice.all ?? RECOMMENDED;
}

/** The one pick of the main list; null when its kinds were set apart. */
export function mainPick(choice: WorkModelChoice): string | null {
  const [first, ...others] = QUESTION_KINDS.map((kind) => pickOf(choice, kind));
  return others.every((pick) => pick === first) ? first : null;
}

/**
 * The kinds a quick switch beside a question or a draft sets: all that the main
 * list sets, so that both keep saying the same, or only its own once it stands apart.
 */
export function quickKinds(choice: WorkModelChoice, kind: WorkKind): readonly WorkKind[] {
  return mainPick(choice) === null ? [kind] : QUESTION_KINDS;
}

/** The whole choice with `kinds` set to `pick`; every other kind keeps what it runs in. */
export function pickFor(
  choice: WorkModelChoice,
  kinds: readonly WorkKind[],
  pick: string,
): WorkModelChoice {
  const picks = WORK_KINDS.map((kind) => {
    const next = kinds.includes(kind) ? pick : pickOf(choice, kind);
    return [kind, next === RECOMMENDED ? null : next];
  });
  return { ...Object.fromEntries(picks), all: null } as WorkModelChoice;
}

export const isEarlier = ({ good }: AiModel): boolean => good?.endsWith("Earlier") === true;
