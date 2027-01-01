/**
 * Open fields in a prepared reply (FOUR_STATES_ENABLED). Klorn never decides for the owner:
 * what only they know is left as "___", with its name in front ("Quantity: ___"). No React
 * and no DOM, so the api vitest suite pins it.
 */

/** Exactly three: a longer line is a signature rule or a form, not one of these. */
const FIELD = /(?<!_)___(?!_)/;

export type ReplyPart =
  | { kind: "text"; text: string }
  /** `name`: the words in front of it on its line; empty when there are none. */
  | { kind: "field"; index: number; name: string };

export function replyParts(reply: string): ReplyPart[] {
  const texts = reply.split(FIELD);
  return texts.flatMap((text, index): ReplyPart[] => {
    const part: ReplyPart[] = text ? [{ kind: "text", text }] : [];
    if (index === texts.length - 1) return part;
    const line = text.split("\n").at(-1) ?? "";
    const clause = line.split(/[,.;!?。,]\s*/).at(-1) ?? "";
    const name = clause.replace(/[\s::]+$/, "").trim();
    return [...part, { kind: "field", index, name }];
  });
}

/** The reply with what was filled in; a field left empty stays open. */
export function filledReply(reply: string, values: readonly string[]): string {
  return replyParts(reply)
    .map((part) => (part.kind === "text" ? part.text : values[part.index]?.trim() || "___"))
    .join("");
}

/** True while something in it still has to be decided: such a mail must not go out. */
export const hasOpenField = (reply: string): boolean => FIELD.test(reply);
