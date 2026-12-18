/**
 * The daily unit-cost alert: once per UTC day, read yesterday's LLM unit
 * economics and tell the admins when a feature's cost per user-day crossed
 * LLM_UNIT_COST_ALERT_CENTS for any plan, or when the p90 Pro user's month of
 * AI no longer fits in the Pro price. Same channel as the cost-cap trip alert
 * (one ops Notification per ADMIN, deduped by a day key). Does nothing while
 * LLM_UNIT_ECONOMICS_ENABLED is off.
 */

import { llmUnitEconomicsEnabled } from "../config.js";
import { createAdminOpsNotifications } from "../ops/admin-ops-notification.js";
import type { UnitEconomicsAlert, UnitEconomicsReport } from "./llm-unit-economics.js";

const ALERT_TITLE = "AI cost per user-day over the line";
/** At most this many lines in the notification; the admin page has the rest. */
const MAX_LINES = 5;

function usd(value: number): string {
  return `$${value.toFixed(value < 1 ? 4 : 2)}`;
}

function alertLine(alert: UnitEconomicsAlert): string {
  if (alert.kind === "pro-margin") {
    return `Pro p90 user: ${usd(alert.p90MonthlyCostUsd)} of AI a month vs ${usd(alert.netMonthlyUsd)} net price.`;
  }
  return `${alert.feature} (${alert.plan}): ${usd(alert.meanUsdPerUserDay)} per user-day, line ${usd(alert.thresholdUsd)}.`;
}

/** Pure: the notification text for a report, or null when nothing crossed. */
export function unitCostAlertMessage(report: UnitEconomicsReport): string | null {
  if (report.alerts.length === 0) return null;
  const lines = report.alerts.slice(0, MAX_LINES).map(alertLine);
  const more = report.alerts.length - lines.length;
  if (more > 0) lines.push(`…and ${more} more on Admin → AI unit economics.`);
  return `${report.window.since.slice(0, 10)} (UTC): ${lines.join(" ")}`;
}

/**
 * Run the check for the last complete UTC day. Returns what it did, for the
 * scheduler log and tests. Throws only when the report read fails.
 */
export async function runUnitCostAlertCheck(
  now: Date = new Date(),
): Promise<"off" | "quiet" | "alerted" | "already-sent"> {
  if (!llmUnitEconomicsEnabled()) return "off";
  const { loadUnitEconomicsReport } = await import("./llm-unit-economics-query.js");
  const report = await loadUnitEconomicsReport(1, now);
  const message = unitCostAlertMessage(report);
  if (!message) return "quiet";
  const dedupeKey = `llm-unit-cost:${report.window.since.slice(0, 10)}`;
  const delivery = await createAdminOpsNotifications({ dedupeKey, title: ALERT_TITLE, message });
  if (delivery.created === 0 && delivery.recipients > 0) return "already-sent";
  console.warn(`[LLM-UNIT-COST] ${message}`);
  return "alerted";
}
