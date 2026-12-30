/** Lane rules (routes/email-rules.ts pins): one lane for one exact address or domain. */
import type { ApplyTierPinsResponse, TierPinInput, TierPinWire } from "@klorn/contract";
import { isApiError } from "../../api/client";
import type { SenderBlockWire } from "../../api/wire";
import type { MessageKey } from "../../i18n";

export type RuleTarget = Pick<TierPinInput, "scope" | "value">;

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN = /^[^\s@]+\.[^\s@]+$/;
/** The server's own limit (mail/pin-validate.ts), and what keeps the patterns fast. */
export const RULE_VALUE_MAX = 254;

/** "name@acme.com" is one address; "acme.com" and "@acme.com" are the whole domain. */
export function parseTarget(typed: string): RuleTarget | null {
  const value = typed.trim().toLowerCase();
  if (value.length > RULE_VALUE_MAX) return null;
  if (ADDRESS.test(value)) return { scope: "sender", value };
  const domain = value.replace(/^@/, "");
  return DOMAIN.test(domain) ? { scope: "domain", value: domain } : null;
}

export function targetName({ scope, value }: RuleTarget): string {
  return scope === "domain" ? `@${value}` : value;
}

export function ruleFor(rules: readonly TierPinWire[], target: RuleTarget) {
  return rules.find((r) => r.scope === target.scope && r.value === target.value);
}

/** A block keeps its own SILENT rule: it is changed by unblocking, not here. */
export function isBlocked(blocks: readonly SenderBlockWire[], target: RuleTarget): boolean {
  const scope = target.scope === "domain" ? "DOMAIN" : "SENDER";
  return blocks.some((b) => b.scope === scope && b.value === target.value);
}

/**
 * Why the server saved nothing. Its reason is an English sentence; the form is
 * checked before sending, so a refused domain is one that many people share.
 */
export function refusedKey(answer: ApplyTierPinsResponse, target: RuleTarget): MessageKey | null {
  if (answer.applied.length > 0) return null;
  return target.scope === "domain" ? "rules.error.public" : "rules.error.invalid";
}

/** No answer, or one from a server that broke off: the rule may have changed. */
export function ruleUnanswered(err: unknown): boolean {
  return !isApiError(err) || err.isOffline || err.status === 0 || err.status >= 500;
}
