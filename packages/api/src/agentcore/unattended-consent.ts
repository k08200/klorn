/**
 * The one consent predicate both unattended send paths use (the auto-mode
 * sweep and EmailRule auto-replies; epic #1844, "per-contact consent").
 *
 * Klorn may answer someone unattended only with the user's explicit consent
 * for exactly that mailbox, on the inbox (and account) the mail arrived on:
 *   - an active REPLY grant (ContactAutonomyGrant), or
 *   - an active AUTO_REPLY rule whose `from` names that exact address (the
 *     user wrote the address themself; the rule id is the provenance).
 * A domain or suffix rule match is NOT consent: it needs a grant per person.
 * Rules never create grant rows, so the two sources cannot drift.
 *
 * Read-only. The sent history only ever suggests candidates
 * (auto-mode-sent-evidence.ts); it never grants.
 */

import { prisma } from "../db.js";
import { ruleNamesSenderExactly } from "../mail/email-reply.js";
import { findActiveGrant, normalizeGrantAddress } from "./autonomy-grants.js";
import { mailboxFor } from "./autonomy-inboxes.js";

export type Consent = { kind: "grant"; grantId: string } | { kind: "rule"; ruleId: string };

export interface ConsentQuery {
  /** EmailMessage.linkedInboxAccountId of the mail being answered (null = primary). */
  linkedInboxAccountId: string | null | undefined;
  /** Where the reply goes: the mail's From. */
  recipient: string;
  /** The matched AUTO_REPLY rule, on the rule path only. */
  rule?: { ruleId: string; namesSenderExactly: boolean };
}

export async function consentFor(
  userId: string,
  query: ConsentQuery,
  now: Date = new Date(),
): Promise<Consent | null> {
  const address = normalizeGrantAddress(query.recipient);
  if (!address) return null;
  // Consent is pinned to the account it was given on: if the inbox's own
  // address is unknown or changed (another account reconnected as primary),
  // no grant matches.
  // It is for the mailbox, whichever of its connections this mail came through.
  const mailbox = await mailboxFor(userId, query.linkedInboxAccountId);
  const grant = mailbox
    ? await findActiveGrant(
        {
          userId,
          connections: mailbox.connections,
          inboxAddress: mailbox.address,
          address,
        },
        now,
      )
    : null;
  if (grant) return { kind: "grant", grantId: grant.id };
  // A rule naming this exact address is the user's own consent, on any inbox
  // the rule covers; it does not depend on the inbox's own address.
  if (query.rule?.namesSenderExactly) return { kind: "rule", ruleId: query.rule.ruleId };
  return null;
}

/**
 * The floor's re-check right before an unattended send (auto-reply-send.ts):
 * does the consent the sweep relied on still hold, for this recipient and the
 * inbox the source mail arrived on? The LLM draft took seconds; a revoke, an
 * expiry, an account swap, or an edited or disabled rule in that window must
 * stop the send. Fail closed: a missing source mail is no consent.
 */
export async function consentStillHolds(
  userId: string,
  consent: Consent,
  query: { inReplyToEmailId: string; recipient: string },
  now: Date = new Date(),
): Promise<boolean> {
  const source = await prisma.emailMessage.findFirst({
    where: { userId, OR: [{ id: query.inReplyToEmailId }, { gmailId: query.inReplyToEmailId }] },
    select: { linkedInboxAccountId: true },
  });
  if (!source) return false;
  if (consent.kind === "grant") {
    const current = await consentFor(
      userId,
      { linkedInboxAccountId: source.linkedInboxAccountId, recipient: query.recipient },
      now,
    );
    return current?.kind === "grant" && current.grantId === consent.grantId;
  }
  const rule = await prisma.emailRule.findFirst({
    where: { id: consent.ruleId, userId, isActive: true, actionType: "AUTO_REPLY" },
    select: { conditions: true },
  });
  const from = (rule?.conditions as { from?: string[] } | null | undefined)?.from ?? [];
  return rule !== null && ruleNamesSenderExactly(from, query.recipient);
}
