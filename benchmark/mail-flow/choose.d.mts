import type { NewMail, ThreadMail } from "./reply-plan.d.mts";
type Plan = Record<string, unknown>;
type Mails = { mail: NewMail; mails: ThreadMail[] };
export interface Piece {
  n: number;
  mail: string;
  dir: string;
  at: string;
  text: string;
}
export declare const CHOOSES: string[];
export declare function pieces(text: string): string[];
export declare function poolOf(plan: Plan, x: Mails): Piece[];
export declare function listFor(plan: Plan, pool: Piece[]): { text: string; must: number[] };
export declare function choose(plan: Plan, reading: Record<string, unknown> | null, x: Mails): boolean;
export declare function wellFormed(reading: Record<string, unknown> | null): boolean;
