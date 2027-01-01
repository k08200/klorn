/**
 * Order, case, invoice and tracking numbers a mail names: the one thing that joins two
 * conversations into one matter. Only a number that stands behind a word for one counts, so
 * that a phone number, an amount or a year never does.
 */

const LABEL =
  /(?:\b(?:orders?|cases?|tickets?|invoices?|bookings?|reservations?|references?|ref|claims?|requests?|tracking|shipments?|parcels?|policy|application|refund)\b(?:\s*(?:no|nr|number|id|code)\b\.?)?|주문\s?(?:번호)?|접수\s?(?:번호)?|문의\s?(?:번호)?|예약\s?(?:번호)?|송장\s?(?:번호)?|운송장\s?(?:번호)?|청구서?\s?(?:번호)|사건\s?(?:번호)?|신청\s?(?:번호)?|계약\s?(?:번호)|订单(?:编号|号)?|訂單(?:編號|號)?|工单(?:编号|号)?|案件(?:编号|号)?|发票(?:编号|号)?|预订(?:编号|号)?|运单(?:编号|号)?|单号)\s{0,3}[:：#№]?\s{0,3}#?\s?([A-Z0-9][A-Z0-9-]{3,29})(?![A-Z0-9])/giu;
/** "[#48213]" and the like in a subject. */
const HASH = /#\s?([A-Z0-9][A-Z0-9-]{3,29})(?![A-Z0-9])/giu;

const MAX_REFS = 8;
const TEXT_CHARS = 8_000;

/** Upper case, no dashes; at least four digits, and neither a year nor a day. */
function tidy(raw: string): string | null {
  const ref = raw.toUpperCase().replace(/-/g, "");
  if (ref.replace(/\D/g, "").length < 4 || /^(?:19|20)\d\d$/.test(ref)) return null;
  return /^20\d\d[01]\d[0-3]\d$/.test(ref) ? null : ref;
}

export function referenceNumbers(subject: string, body: string | null): string[] {
  const text = `${subject}\n${(body ?? "").slice(0, TEXT_CHARS)}`;
  const found = new Set<string>();
  for (const [pattern, where] of [
    [LABEL, text],
    [HASH, subject],
  ] as const) {
    for (const match of where.matchAll(pattern)) {
      const ref = tidy(match[1]);
      if (ref) found.add(ref);
      if (found.size >= MAX_REFS) return [...found];
    }
  }
  return [...found];
}
