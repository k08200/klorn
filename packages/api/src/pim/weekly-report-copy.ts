/**
 * Weekly signal report copy in the user's notification language (en/ko/zh).
 * Lane names stay the canonical tokens (PUSH, INFO, …) in every language.
 * Numbers are measured counts only (pim/weekly-report.ts) — no estimates.
 */

import type { NotificationLanguage } from "../notify/notification-strings.js";

export interface WeeklyReportCopy {
  noteTitle: (week: string) => string;
  title: string;
  triaged: (total: number, lanes: string) => string;
  filtered: (filtered: number, pct: number) => string;
  corrections: (count: number) => string;
  autoActions: (count: number) => string;
  pushBody: (total: number, filtered: number, pct: number) => string;
  /** Free only, ≥ PRO_VALUE_MIN_ACTED PUSH items acted on (paid-launch B2). */
  proValue: (acted: number) => string;
}

export const WEEKLY_REPORT_COPY: Record<NotificationLanguage, WeeklyReportCopy> = {
  en: {
    noteTitle: (week) => `Weekly Signal Report — ${week}`,
    title: "Your week in signals",
    triaged: (total, lanes) => `${total} emails triaged: ${lanes}`,
    filtered: (filtered, pct) => `${filtered} filtered out of your way (${pct}% SILENT+INFO)`,
    corrections: (count) => `${count} correction(s) — each one trains your triage`,
    autoActions: (count) => `${count} handled automatically`,
    pushBody: (total, filtered, pct) => `${total} triaged, ${filtered} filtered (${pct}%).`,
    proValue: (acted) =>
      `You acted on ${acted} emails Klorn put in PUSH this week. Pro adds reply drafts you approve and send, more than one mail account, and a larger daily AI budget: see Plan and billing.`,
  },
  ko: {
    noteTitle: (week) => `주간 시그널 리포트 — ${week}`,
    title: "이번 주 시그널",
    triaged: (total, lanes) => `메일 ${total}통 분류: ${lanes}`,
    filtered: (filtered, pct) => `${filtered}통은 방해되지 않게 걸러냄 (SILENT+INFO ${pct}%)`,
    corrections: (count) => `수정 ${count}건 — 수정할 때마다 분류에 반영됩니다`,
    autoActions: (count) => `${count}건 자동 처리`,
    pushBody: (total, filtered, pct) => `${total}통 분류, ${filtered}통 걸러냄 (${pct}%).`,
    proValue: (acted) =>
      `이번 주 Klorn이 PUSH로 분류한 메일 ${acted}통을 처리하셨습니다. Pro에서는 승인 후 보내는 답장 초안, 메일 계정 여러 개, 더 넉넉한 하루 AI 사용량을 쓸 수 있습니다. 플랜 및 결제에서 확인하세요.`,
  },
  zh: {
    noteTitle: (week) => `每周信号报告 — ${week}`,
    title: "本周信号",
    triaged: (total, lanes) => `已分类 ${total} 封邮件：${lanes}`,
    filtered: (filtered, pct) => `已为你过滤 ${filtered} 封（SILENT+INFO 占 ${pct}%）`,
    corrections: (count) => `${count} 次更正 — 每次更正都会用于改进你的分类`,
    autoActions: (count) => `已自动处理 ${count} 封`,
    pushBody: (total, filtered, pct) => `已分类 ${total} 封，过滤 ${filtered} 封（${pct}%）。`,
    proValue: (acted) =>
      `本周你处理了 ${acted} 封 Klorn 归入 PUSH 的邮件。Pro 增加由你批准后发送的回复草稿、多个邮箱账户和更高的每日 AI 预算：详见“套餐与账单”。`,
  },
};
