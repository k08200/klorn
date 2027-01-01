/**
 * Which QUEUE mail is the user's own matter and belongs on Home
 * (HOME_QUEUE_MINE_ENABLED, off by default). Lanes do not change: this only
 * picks, from facts already stored, the QUEUE mail that waits for the user's
 * own answer or decision, or that costs them something when a date passes.
 *
 * Whose turn it is (`threadTurn`) is not enough: "thank you, all fine" can be
 * the user's turn to nobody, and a scam always asks. So a mail needs all of:
 *  - a real request the extractor could quote (`asks`), written to the user;
 *  - no sign of a scam, no failed sender check, and nobody else asked by name;
 *  - from a person or an assistant: the user's turn;
 *  - from a system: something to do AND something to lose by leaving it.
 *
 * In doubt it says no: the mail is still in QUEUE, and a Home that fills with
 * mail that waits for nobody is not read. Pure, no model, no database.
 */

import type { FactsV1, RelationshipSnapshot } from "./policy-types.js";
import type { PreFactSignals } from "./pre-facts.js";

/** Why the mail is on Home. Not a lane and not a reason code of the policy. */
export type HomeMineReason =
  /** A question or a request for something only the user can give. */
  | "answer"
  /** A choice or an approval. */
  | "decide"
  /** A system needs the user to act or they lose something. */
  | "act";

export interface HomeMineInput {
  facts: FactsV1;
  signals: Partial<PreFactSignals> | null;
  relationship: RelationshipSnapshot | null;
  /** The DMARC verdict of this mail; null when unknown. */
  senderAuthenticated: boolean | null;
  subject: string;
  /** The mail's own text; only its start is read. */
  text: string;
}

/** How much of the mail the rule reads. */
export const HOME_MINE_TEXT_CAP = 4_000;

/** Written by a person or an assistant, not by a system. */
const PEOPLE_KINDS: ReadonlySet<string> = new Set(["personal", "work_thread", "meeting"]);
const SYSTEM_KINDS: ReadonlySet<string> = new Set(["notification", "receipt"]);

/** What a notice says is lost when the user does nothing. */
export const LOSS =
  /\bexpir(?:e|es|ed|ing|y|ation)\b|\bwill (?:then |automatically |also )?(?:be )?(?:clos|delet|remov|suspend|deactivat|cancel|disconnect|terminat|paus|returned|releas|laps|end|stop)\w*\b|\b(?:lose|losing) (?:access|your|the|it|them|all)\b|\b(?:overdue|final notice|unpaid|on hold)\b|\b(?:unless|if) you (?:do(?:n't| not)|haven't|renew|confirm|act|pay)\b|만료|만기|해지|정지|중단|삭제|취소(?:됩|될|되)|(?:지원|서비스|제공) ?종료|휴면|반송|연체|미납|보류|잃|종료(?:됩|될|되)|끊|소멸|불이익|기한이? ?지나|到期|过期|過期|失效|停用|停机|停機|关闭|關閉|删除|刪除|注销|註銷|取消|退回|逾期|欠费|欠費|暂停|暫停|中止|終止|终止|作废|作廢|失去/i;
/** Something the user has not got yet is not a loss. */
const TRIAL = /\b(?:free )?trial\b|무료 ?체험|체험 ?기간|试用|試用/i;

/**
 * An agreement, a call or an order the sender says there was. From somebody the
 * user has no mail with, that cannot be checked, and it is how a made-up order
 * is pushed through: it stays in QUEUE.
 */
const CLAIMED_PAST =
  /\b(?:as|like) (?:we )?(?:agreed|promised|arranged)\b|\bfollowing (?:our|the|yesterday's) (?:phone )?(?:call|conversation|agreement)\b|\bas (?:we )?(?:discussed|said|talked about)\b[^.?!\n]{0,40}\b(?:go ahead|proceed|send|start|pay)\b|\byou (?:promised|agreed)\b|(?:약속|합의|동의)(?:하신|한|드린|했던|하셨던) ?(?:대로|것|샘플|금액|내용)?|통화(?:한|드린|하신) ?대로|말씀(?:하신|드린) ?대로 ?진행|(?:보내|적어) ?주(?:신|셨던) ?(?:견적|대로)|(?:按|照)(?:照)?(?:我们|我們)?(?:昨天|上次|之前|电话|電話|约定|約定|说好|說好)|您(?:上周|上次|之前|昨天)?(?:来电|來電|答应|答應|承诺|承諾|预订|預訂|订的|訂的)/i;

/** What a seller nobody asked says about themselves; a first customer asks instead. */
const PITCH =
  /\bwe (?:help|speciali[sz]e in|offer|provide)\b|\bour (?:clients|customers) include\b|저희는[^.?!\n]{0,80}(?:제공|전문)|(?:전담|외주) ?개발|我们(?:公司)?(?:专注|專注|专业|專業|提供)/i;

export function homeMineReason(input: HomeMineInput): HomeMineReason | null {
  const { facts } = input;
  if (facts.asks.length === 0 || unsafe(input) || forOthers(input)) return null;
  const text = `${input.subject}\n${input.text.slice(0, HOME_MINE_TEXT_CAP)}`;
  if (PEOPLE_KINDS.has(facts.kind)) return fromPerson(input, text);
  if (SYSTEM_KINDS.has(facts.kind)) return fromSystem(input, text);
  return null;
}

function unsafe({ facts, signals, senderAuthenticated }: HomeMineInput): boolean {
  return (
    facts.risk.includes("phishing_suspect") ||
    senderAuthenticated === false ||
    signals?.spam === true
  );
}

function forOthers({ facts, signals }: HomeMineInput): boolean {
  return (
    facts.addressedTo === "bulk" ||
    facts.addressedTo === "me_cc" ||
    signals?.asksSomeoneElse === true
  );
}

function fromPerson({ facts, relationship }: HomeMineInput, text: string): HomeMineReason | null {
  if (facts.threadTurn !== "mine_to_reply") return null;
  if (neverMet(relationship) && (CLAIMED_PAST.test(text) || PITCH.test(text))) return null;
  return facts.asks.some((ask) => ask.kind === "decide") ? "decide" : "answer";
}

function fromSystem({ facts, relationship }: HomeMineInput, text: string): HomeMineReason | null {
  // A code is copied, not answered; it has its own notification.
  if (facts.transaction?.kind === "code" || TRIAL.test(text)) return null;
  const pays = facts.asks.some((ask) => ask.kind === "pay") && !neverMet(relationship);
  if (facts.transaction?.actionRequired === true || pays) return "act";
  // A record of what already happened ends with "if this was not you": no loss.
  return facts.kind === "notification" && LOSS.test(text) ? "act" : null;
}

/** No mail either way before this one. Unknown (null) is not "never". */
function neverMet(relationship: RelationshipSnapshot | null): boolean {
  if (!relationship) return false;
  return relationship.sentCount === 0 && (relationship.inboundCount ?? 1) === 0;
}
