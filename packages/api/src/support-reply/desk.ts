/**
 * Which mails this feature is about at all: those a company's support desk writes in a
 * conversation the owner has written in. The benchmark holds only such mails, so nothing it
 * proves reaches further; every other mail is left alone, without a notice.
 *
 * By the sender alone, without a model: a role before the "@" (support@, care@, kefu@) or a word
 * for a desk in the display name (고객센터, 客服, "Customer Care"). A desk that writes under a
 * person's name is not seen, which leaves its mail as it is today.
 */

import { boundedFromValue, extractEmailAddress } from "../mail/email-address.js";

const ROLE =
  /^(?:support|help|helpdesk|service|services|servicedesk|care|cs|cx|desk|frontdesk|front|reception|customer|customers|customercare|customerservice|contact|info|hello|hi|office|enquir(?:y|ies)|inquir(?:y|ies)|ask|talk|counsel|claims?|warranty|returns?|refunds?|repairs?|aftercare|aftersales?|as|bookings?|reservations?|reserve|members?|tech|techsupport|team|ops|kefu|shouhou|fuwu|fuwutai|qiantai|jishu|shop|store|orders?|deliver(?:y|ies)|events?|admin|manager|secretary|tickets?|boxoffice|rent|rentals?|hire|exams?|lost|studio|billing|sales|reader|readers|registrations?|faults?|workshop|stay|guest|patients?|donors?)(?:[-_.+]?(?:team|desk|support|help|service|care|kr|us|uk|eu|cn|asia|\d{1,4}))?$/;

const NAME =
  /(?:고객|상담|지원|서비스|접수|안내|예약|수리|창구|민원|도움|프런트|데스크|센터|운영팀|운영실|사무국|사무소|관리실|담당|客服|售后|售後|客户|客戶|服务|服務|支持|报修|報修|前台|理赔|理賠)|\b(?:support|help ?desk|help|customer|service|care|desk|claims|warranty|enquiries|inquiries|reception|repairs|bookings|aftercare|box office)\b/i;

export function isSupportDesk(from: string): boolean {
  const header = boundedFromValue(from);
  const address = extractEmailAddress(header);
  const at = address.lastIndexOf("@");
  if (at < 1) return false;
  const name = header.replace(/<[^>]*>?\s*$/, "");
  return ROLE.test(address.slice(0, at).toLowerCase()) || (name !== header && NAME.test(name));
}
