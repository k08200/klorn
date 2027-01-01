/**
 * What is open in a matter, point by point: what one side asked of the other or said it would
 * do, and who owes it. A mail in an open matter, the user's own or an incoming one, is read for
 * what it answers, withdraws and adds, and for whose move it is then. The model only says so;
 * this code takes the state from it, and nothing is over unless the mail's own words show it,
 * no point is left, and no guard below speaks against it.
 */

import type { MailState } from "@klorn/contract";
import { owesMoney, paidIn } from "./money.js";
import { freesThem, holdsIn, type OwnWords, plainWords, questionsIn } from "./own-words.js";

export interface Point {
  /** Who has to answer or do it. */
  by: "owner" | "them";
  what: string;
}

export interface PointsAnswer {
  /** What is still open after the mail. */
  open: Point[];
  /** How many it says are answered or withdrawn. */
  closed: number;
  /** There were points of the user's, and every one of them was given up by whoever asked. */
  released: boolean;
  next: "owner" | "them" | "nobody";
  /** Copied from the mail. */
  words: string;
}

const MOST_POINTS = 12;
const WHAT_CHARS = 120;
const NEXT = new Set<unknown>(["owner", "them", "nobody"]);

const pointOf = (raw: unknown): (Point & { now: unknown }) | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const { by, what, now } = raw as Record<string, unknown>;
  if ((by !== "owner" && by !== "them") || typeof what !== "string" || !what.trim()) return null;
  return { by, what: what.replace(/\s+/g, " ").trim().slice(0, WHAT_CHARS), now };
};

/** null: nothing that can be used, and the rules alone decide. */
export function parsePoints(said: Record<string, unknown>): PointsAnswer | null {
  if (!Array.isArray(said.points)) return null;
  if (said.points.length === 0 && !NEXT.has(said.next)) return null;
  const points = said.points.slice(0, MOST_POINTS).map(pointOf);
  // One that cannot be read might be the one still open.
  if (points.includes(null)) return null;
  const open = points
    .flatMap((one) => one ?? [])
    .filter(({ now }) => now !== "answered" && now !== "withdrawn")
    .map(({ by, what }) => ({ by, what }));
  const owned = points.filter((one) => one?.by === "owner");
  // Left out, it is what the points say: one of theirs or of the user's that is open.
  const turn = open.some(({ by }) => by === "owner") ? "owner" : open.length ? "them" : "nobody";
  return {
    open,
    closed: points.length - open.length,
    released: owned.length > 0 && owned.every((one) => one?.now === "withdrawn"),
    next: NEXT.has(said.next) ? (said.next as PointsAnswer["next"]) : turn,
    words: typeof said.words === "string" ? said.words.trim().slice(0, 300) : "",
  };
}

export const storedPoints = (raw: unknown): Point[] =>
  Array.isArray(raw)
    ? raw.flatMap((one) => {
        const point = pointOf(one);
        return point ? [{ by: point.by, what: point.what }] : [];
      })
    : [];

const LETTERS = /[^\p{L}\p{N}]+/gu;
const letters = (text: string): string => text.normalize("NFKC").toLowerCase().replace(LETTERS, "");

/** The words it gives stand in what was written, not in what was quoted below. */
export const standsIn = (words: string, body: string): boolean => {
  const said = letters(words);
  return said.length >= 2 && letters(plainWords(body)).includes(said);
};

/** Whose move it is, the points before the summary: one that is open is somebody's. */
export function turnOf(answer: PointsAnswer, body: string): "mine" | "waiting" | "done" | null {
  if (answer.next === "owner" || answer.open.some(({ by }) => by === "owner")) return "mine";
  if (answer.next === "them" || answer.open.length > 0) return "waiting";
  return standsIn(answer.words, body) ? "done" : null;
}

export interface OwnMail {
  text: string;
  /** What the rules read in it (own-words.ts). */
  words: OwnWords | null;
  /** Where the matter stood before it, and the last mail that came in. */
  before: { state: MailState | "new"; reason: string };
  lastMail: string;
}

/** The state after a mail of the user's own; null leaves what the rules made of it. */
export function afterOwnReading(
  answer: PointsAnswer,
  { text, words, before, lastMail }: OwnMail,
): MailState | null {
  // Their word stands until they did it, whatever a reading says.
  if (words?.kind === "promise") return null;
  const asks = words?.kind === "asks";
  const nothingWaited = !asks && answer.next !== "owner" && freesThem(text);
  const owes = answer.open.some(({ by }) => by === "owner");
  const over = answer.next === "nobody" && answer.open.length === 0;
  // The rules see nothing open in it either, and what was asked is accounted for: one of several
  // is not enough. Then no words are needed as proof.
  const plain =
    (words?.kind === "tells" || words?.kind === "confirms") &&
    answer.closed >= Math.min(2, questionsIn(lastMail));
  const turn = (over && plain) || (nothingWaited && !owes) ? "done" : turnOf(answer, text);
  // Whoever asks back waits for the answer. And theirs is only what it names as theirs.
  if (turn === "mine") return asks ? "waiting" : owes ? "mine" : null;
  if (turn !== "done") return turn;
  // A bill is settled by paying it.
  if (before.state === "mine" && owesMoney(before.reason, lastMail) && !paidIn(text)) return "mine";
  return asks || holdsIn(text) ? "waiting" : "done";
}
