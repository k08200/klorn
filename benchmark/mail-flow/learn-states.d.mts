export type State = "mine" | "waiting" | "see" | "done";
export type Signs = Record<"asks" | "money" | "day" | "file" | "knows", boolean>;
export interface Lesson {
  at: number;
  address: string;
  situation: number;
  signs?: Signs;
  state: State;
}
export interface JudgedMail {
  address: string;
  situation: number;
  state: State;
  signs: Signs;
  verified: boolean;
  unsure?: boolean;
}
export declare function signsOf(
  mail: { subject?: string; body?: string },
  known?: { knows?: boolean; file?: boolean },
): Signs;
export declare function stateFor(
  mail: JudgedMail,
  lessons: Lesson[],
  now: number,
): { state: State; by: "standard" | "person" | "limit"; ask: boolean; because: string | null };
export declare const ASKS_A_DAY: number;
export declare function toAsk<T extends { address: string; situation: number }>(
  doubtful: T[],
  askedToday: number,
): T[];
type Say<R> = Record<"ko" | "en" | "zh", R>;
export declare const QUESTION: Say<(who: string) => { text: string; answers: [string, State][] }>;
export declare const LEARNED: Say<(who: string, state: "mine" | "see" | "done") => string>;
