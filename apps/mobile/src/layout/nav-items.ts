import type { MessageKey } from "../i18n";
import type { Tab } from "../router/routes";
import type { IconName } from "../ui/Icon";

export interface NavItem {
  tab: Tab;
  label: MessageKey;
  icon: IconName;
}

/** The five destinations, in the artboards' order: 홈 · 메일 · 캘린더 · 파일 · 비서. */
export const NAV_ITEMS: readonly NavItem[] = [
  { tab: "today", label: "tab.today", icon: "home" },
  { tab: "mail", label: "tab.mail", icon: "mail" },
  { tab: "calendar", label: "tab.calendar", icon: "calendar" },
  { tab: "files", label: "tab.files", icon: "files" },
  { tab: "assistant", label: "tab.assistant", icon: "assistant" },
];

/** The class that tints a destination's icon (shell.css); its label keeps the text colour. */
export const navTone = (tab: Tab): string => `nav-tone nav-tone--${tab}`;

/** One number on a destination: needs-you, PUSH mail or approvals waiting. */
export interface TabCount {
  tab: Tab;
  kind: "needsYou" | "push" | "approvals";
  count: number;
}

/**
 * The numbers on the tab bar and the rail. Under shell v3 (`me.shellV3`;
 * shell-ia.md §8.2, the web's bottom-tabs-v3) needs-you on Home is the app's
 * only number badge, exactly as the sidebar shows it; the legacy shell keeps
 * PUSH on Mail and approvals on Assistant. Unknown (null) or zero shows
 * nothing. Pure; the app-icon number is the sum of these, so the two never
 * disagree.
 */
export function tabCounts(input: {
  shellV3: boolean;
  needsYou: number | null;
  push: number;
  approvals: number;
}): TabCount[] {
  const out: TabCount[] = [];
  const add = (tab: Tab, kind: TabCount["kind"], count: number | null) => {
    if (count !== null && Number.isFinite(count) && count > 0) {
      out.push({ tab, kind, count: Math.floor(count) });
    }
  };
  if (input.shellV3) {
    add("today", "needsYou", input.needsYou);
    return out;
  }
  add("mail", "push", input.push);
  add("assistant", "approvals", input.approvals);
  return out;
}
