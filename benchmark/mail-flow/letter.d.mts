import type { NewMail, ThreadMail } from "./reply-plan.d.mts";
export declare const MOST_POINTS: number;
export declare const POINTS: string[];
export declare function letter(
  reading: Record<string, unknown> | null,
  x: { mail: NewMail; mails: ThreadMail[]; now: string; lang: string; owner: string },
): { why: string[]; text: string | null };
export declare function stillUnanswered(
  reading: { questions: { mail: string; words: string }[]; to?: string | null; number?: string | null },
  x: { mail: NewMail; mails: ThreadMail[]; lang: string; owner: string },
): { why: string[]; text: string | null };
