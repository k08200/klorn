import { findDueSpans, resolveDueText } from "../pim/commitment-due.js";

const REPLY_REQUEST =
  /\b(?:please\s+(?:reply|respond|confirm|let (?:me|us) know|get back|send (?:me|us|(?:a|the|your) (?:quote|estimate|proposal)))|(?:can|could|would|will) you\s+(?:please\s+)?(?:reply|respond|confirm|let (?:me|us) know|get back|send (?:me|us|(?:a|the|your) (?:quote|estimate|proposal))))\b|(?:회신|답장|답변|확인|견적)[^.!?\n]{0,24}(?:부탁|주세요|주실|주시면)|알려\s*주세요/i;
const QUOTE_BOUNDARY =
  /^(?:\s*>|\s*On .+ wrote:\s*$|\s*-{2,}\s*(?:Original Message|Forwarded message|전달된 메시지)|\s*(?:From|보낸 사람)\s*:)/im;
const EN_DEADLINE = /\b(?:by|before|no later than)\s*$/i;
const NEGATED_REQUEST =
  /\b(?:no (?:need|reply)|(?:don't|do not|needn't|shouldn't) (?:need to )?(?:reply|respond))\b|(?:답변|답장|회신).{0,10}(?:불필요|필요 없)/i;
const UNPARSED_TIME = /^\s+(?:at\s+\d|\d{1,2}\s*시)/i;

export function customerReplyDeadline(text: string, referenceDate: Date, timeZone: string) {
  const original = text.slice(0, 16_000).split(QUOTE_BOUNDARY, 1)[0] ?? "";
  const sentences = original.split(/\r?\n|[;!?。！？]+\s*|(?<!\b[ap]\.m)\.\s+(?=[A-Z가-힣])/i);
  const candidates = sentences.flatMap((sentence) => {
    const reason = sentence.replace(/\s+/g, " ").trim();
    if (!REPLY_REQUEST.test(reason) || NEGATED_REQUEST.test(reason)) return [];
    return findDueSpans(reason).flatMap(({ phrase: deadline, start, end }) => {
      const prefix = reason.slice(0, start);
      const suffix = reason.slice(end);
      if (!EN_DEADLINE.test(prefix) && !/^\s*까지/.test(suffix)) return [];
      if (UNPARSED_TIME.test(suffix)) return [];
      const resolved = resolveDueText(deadline, { referenceDate, timeZone });
      return [{ reason: reason.slice(0, 240), deadline, resolved }];
    });
  });
  const first = candidates[0];
  if (!first || first.resolved.status !== "resolved") return null;
  const dueAt = first.resolved.dueAt;
  if (
    candidates.some(({ resolved }) => resolved.status !== "resolved" || +resolved.dueAt !== +dueAt)
  ) {
    return null;
  }
  return { reason: first.reason, deadline: first.deadline, dueAt };
}
