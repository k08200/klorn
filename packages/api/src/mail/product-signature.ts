/**
 * The prompts tell the model that it writes for Klorn, and now and then it signs
 * the reply so. The mail goes out in the user's own name: that line comes off.
 */

const PRODUCT = String.raw`(?:the\s+)?(?:team\s+)?klorn(?:\s+(?:ai|team|assistant))?`;
/** The whole last line: "Klorn", "- The Klorn team", "Klorn 드림", "Klorn 敬上". */
const OWN_LINE = new RegExp(String.raw`^[-–—\s]*${PRODUCT}\s*(?:드림|올림|팀|敬上|上)?[.,]?$`, "i");
/** Behind the closing words: "Best regards, Klorn". */
const BEHIND_CLOSING = new RegExp(String.raw`^([^,，.!?]{2,30}[,，])\s*${PRODUCT}[.,]?$`, "i");

/**
 * The text without the product as its signature. `said` is what the user and the
 * mail say: whoever is called Klorn there keeps the name. Pure.
 */
export function withoutProductSignature(
  text: string,
  said: readonly (string | null | undefined)[],
): string {
  if (said.some((part) => /klorn/i.test(part ?? ""))) return text;
  const lines = text.trimEnd().split("\n");
  const last = lines.at(-1)?.trim() ?? "";
  if (lines.length < 2) return text;
  if (OWN_LINE.test(last)) return lines.slice(0, -1).join("\n").trimEnd();
  const closing = BEHIND_CLOSING.exec(last)?.[1];
  return closing ? [...lines.slice(0, -1), closing].join("\n") : text;
}
