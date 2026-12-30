/**
 * A mail's sender as a face (PEOPLE_HOME): who gets one, and its letters. Small
 * and on its own, because the mail list everyone loads uses it too.
 */

const LIST_LABEL = /^CATEGORY_(?:PROMOTIONS|UPDATES|SOCIAL|FORUMS)$/;
const MACHINE_LOCAL =
  /^(?:(?:do-?)?no-?t?-?reply|notifications?|alerts?|newsletters?|news|digest|mailer(?:-daemon)?|postmaster|updates?|billing|receipts?|invoices?|marketing|promo(?:tions?)?)(?:[+._-]|$)/;

/** Whether a row gets a face: a person wrote it, not a list or a machine. */
export function isPersonMail(email: {
  from: string;
  senderEmail: string | null;
  labels: readonly string[];
  unsubscribable?: boolean;
}): boolean {
  if (email.unsubscribable === true || email.labels.some((l) => LIST_LABEL.test(l))) return false;
  const address = (
    email.senderEmail ??
    /<([^>]+)>\s*$/.exec(email.from)?.[1] ??
    email.from
  ).toLowerCase();
  return !MACHINE_LOCAL.test(address.split("@")[0]);
}

const HANGUL_NAME = /^[가-힣]{2,4}$/;

/**
 * The letters on a face without a photo. A Korean name reads by its given name
 * ("하늘") where there is room and by its surname where there is not; others
 * by their initials. A sender with no letters at all gets "@".
 */
export function faceLetters(name: string, large: boolean): string {
  const clean = name.trim();
  if (HANGUL_NAME.test(clean)) return large ? clean.slice(-2) : clean.slice(0, 1);
  const words = clean
    .split("@")[0]
    .split(/[\s._-]+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  if (words.length === 0) return "@";
  const letters = words.slice(0, large ? 2 : 1).map((word) => [...word][0] ?? "");
  return letters.join("").toLocaleUpperCase();
}
