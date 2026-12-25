/**
 * A PROPOSAL, measured here and used nowhere in the product: which mails from
 * an address isAutomatedSender names (noreply@, orders@, delivery@ ...) could be
 * put to the model read all the same. Today none is, so a request relayed by a
 * website's contact form, or written by a person at orders@, is never listed.
 *
 * Written before the `threads` set, which measures it, was opened.
 */

import { isAutomatedSender, isTransactionalSender } from "../../../judge/keyword-policy.js";

interface Mail {
  from: string;
  subject: string;
  body: string;
}

/** Labels a contact form writes before what the visitor filled in. */
const FORM_FIELDS = [
  /^[\s*>-]*(?:(?:full|your|first|last|contact)\s+)?name\s*[:：]/im,
  /^[\s*>-]*(?:이름|성함|성명|담당자|고객명)\s*[:：]/im,
  /^[\s*>-]*(?:your\s+|contact\s+)?e-?mail(?:\s+address)?\s*[:：]/im,
  /^[\s*>-]*(?:이메일|메일)(?:\s*주소)?\s*[:：]/im,
  /^[\s*>-]*(?:your\s+|contact\s+)?(?:phone|tel|telephone|mobile)(?:\s+number)?\s*[:：]/im,
  /^[\s*>-]*(?:연락처|전화(?:번호)?|휴대폰|핸드폰)\s*[:：]/im,
];
const MESSAGE_FIELD =
  /^[\s*>-]*(?:(?:your\s+)?(?:message|enquiry|inquiry|comments?|details|project\s+details)|문의\s*(?:내용|사항)|내용|메시지)\s*[:：]/im;

/** A contact form's relay: a message field and at least two of the visitor's own. */
export function isFormRelay({ from, body }: Mail): boolean {
  return (
    isAutomatedSender(from) &&
    MESSAGE_FIELD.test(body) &&
    FORM_FIELDS.filter((field) => field.test(body)).length >= 2
  );
}

const MACHINE_WORDING =
  /do\s+not\s+reply|don'?t\s+reply|automated|automatic(?:ally)?|unsubscribe|tracking\s+(?:number|no\b|#|link)|out\s+for\s+delivery|has\s+(?:been\s+)?(?:shipped|dispatched)|order\s+(?:confirmation|confirmed)|운송장|발신\s*전용|회신(?:이|은)?\s*(?:불가|되지)|자동(?:으로)?\s*(?:발송|전송)|배송이?\s*(?:시작|완료)|주문이?\s*(?:접수|완료|확인)/i;

/** A person at a shared logistics address (orders@, delivery@), by the want of a machine's wording. */
export function isPersonAtRoleAddress({ from, subject, body }: Mail): boolean {
  return isTransactionalSender(from) && !MACHINE_WORDING.test(`${subject}\n${body}`);
}

export const proposedForModel = (mail: Mail) => isFormRelay(mail) || isPersonAtRoleAddress(mail);
