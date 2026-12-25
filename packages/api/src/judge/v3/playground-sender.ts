/**
 * The playground's one question about the sender (PLAYGROUND_SENDER_QUESTION,
 * OFF by default).
 *
 * Live, Klorn knows two things the playground cannot: that the user has had
 * mail from this sender for a while, and that the mail really came from the
 * sender's domain. Without them a real "your payment failed" waits in QUEUE,
 * which is right for a stranger and wrong for the visitor's own bank. The
 * visitor can answer both at once: "do you get mail from them, and is this
 * their real address?"
 *
 * The lane a "yes" would give is worked out from the same facts and sent with
 * the first answer, so a "yes" costs no model call and is never sent back or
 * stored.
 *
 * A visitor can be wrong about an address, so the question is not offered where
 * a wrong "yes" would help a scam: a mail suspected of fraud, one that leads to
 * another domain than the sender's, one that wants a code or a password by
 * reply, and a sender on a public mailbox (no service writes from one).
 */

import type { LiveTier } from "@klorn/contract";
import { parseAddress } from "../../mail/email-address.js";
import { isPublicMailboxDomain } from "../../mail/public-mailbox-domains.js";
import { dynamicFlag } from "../../ops/feature-flags.js";
import { linkHostsOf, wantsSecretByReply } from "./mail-links.js";
import {
  laneFromFactsV3,
  type PolicyDecision,
  type PolicyInput,
  RISK_TRUST_MIN_HISTORY_MS,
  RISK_TRUST_MIN_INBOUND,
} from "./policy.js";
import type { RelationshipSnapshot } from "./policy-types.js";
import { NEW_SENDER } from "./relationship.js";

export const PLAYGROUND_SENDER_QUESTION_FLAG = "PLAYGROUND_SENDER_QUESTION";

export function isPlaygroundSenderQuestionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return dynamicFlag(env, PLAYGROUND_SENDER_QUESTION_FLAG);
}

/** What a "yes" stands for: the least history that makes a sender known, nothing more. */
function knownSender(decidedAt: Date): RelationshipSnapshot {
  return {
    ...NEW_SENDER,
    inboundCount: RISK_TRUST_MIN_INBOUND,
    firstSeenAt: new Date(decidedAt.getTime() - RISK_TRUST_MIN_HISTORY_MS).toISOString(),
  };
}

/**
 * Plain ASCII only. The question asks the visitor to check the address by eye,
 * and a look-alike letter (а for a) cannot be checked that way.
 */
const CHECKABLE_ADDRESS_RE = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}$/i;

export function checkableAddress(from: string): string | null {
  const address = parseAddress(from).trim();
  if (!CHECKABLE_ADDRESS_RE.test(address)) return null;
  return isPublicMailboxDomain(address.slice(address.indexOf("@") + 1).toLowerCase())
    ? null
    : address;
}

export interface PastedMail {
  from: string;
  subject: string;
  body: string | null;
}

function leadsElsewhere(mail: PastedMail): boolean {
  const text = `${mail.subject}\n${mail.body ?? ""}`;
  return linkHostsOf(mail.from, text) === "foreign" || wantsSecretByReply(text);
}

export interface SenderQuestion {
  /** The address the visitor is asked about. */
  address: string;
  /** The lane and its reasons if they say yes. */
  tier: LiveTier;
  reasons: PolicyDecision["reasons"];
}

/** The question for this mail, or null when the answer would not change its lane. */
export function senderQuestionFor(
  mail: PastedMail,
  input: PolicyInput & { decidedAt: Date },
  shown: PolicyDecision,
): SenderQuestion | null {
  if (input.facts.risk.includes("phishing_suspect")) return null;
  const address = checkableAddress(mail.from);
  if (!address || leadsElsewhere(mail)) return null;
  const known = laneFromFactsV3({
    ...input,
    relationship: knownSender(input.decidedAt),
    senderAuthenticated: true,
  });
  if (known.lane === shown.lane) return null;
  return { address, tier: known.lane, reasons: known.reasons };
}
