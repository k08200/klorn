/**
 * Palette source: destinations (shell-ia.md §3.2). Today · Mail · Calendar
 * (· Files) first, then the routes that left the nav under SHELL_V3 but keep
 * their URLs: All approvals, Activity, the full brief, Settings, Plan &
 * usage, and Admin for an ADMIN. Pure.
 */

import { CHECKLIST_HREF } from "../../checklist";
import {
  ASSISTANT_ACTIVITY,
  ASSISTANT_APPROVALS,
  ASSISTANT_BRIEFING,
  FILES_HOME,
  showFilesNav,
  TODAY_HOME,
} from "../../home";
import type { PaletteContext, PaletteEntry, PaletteSource } from "../types";

const PLAN_USAGE_HREF = "/billing";

function route(id: string, label: string, href: string, keywords?: string[]): PaletteEntry {
  return { id: `go.${id}`, group: "go", label, keywords, target: { kind: "route", href } };
}

export function goEntries(ctx: PaletteContext): PaletteEntry[] {
  const { t, user } = ctx;
  const entries: PaletteEntry[] = [
    route("today", t("keys.go.today"), TODAY_HOME, [
      t("shellV3.needsYou.title"),
      t("calendar.v2.today"),
    ]),
    route("mail", t("keys.go.mail"), "/email"),
    route("calendar", t("keys.go.calendar"), "/calendar"),
  ];
  if (user?.checklist) {
    entries.push(route("checklist", t("checklist.open"), CHECKLIST_HREF, [t("checklist.name")]));
  }
  if (showFilesNav(user)) entries.push(route("files", t("shellV3.palette.go.files"), FILES_HOME));
  if (ctx.subscriptionsAvailable) {
    entries.push({
      ...route("subscriptions", t("commandPalette.subscriptions"), "/email/subscriptions"),
      sublabel: t("commandPalette.subscriptionsHint"),
    });
  }
  entries.push(
    route("approvals", t("shellV3.palette.go.approvals"), ASSISTANT_APPROVALS),
    route("activity", t("assistantHub.palette.activity"), ASSISTANT_ACTIVITY),
    route("brief", t("shellV3.palette.go.brief"), ASSISTANT_BRIEFING),
    route("settings", t("keys.go.settings"), "/settings"),
    route("plan", t("shellV3.palette.go.plan"), PLAN_USAGE_HREF),
  );
  if (user?.role === "ADMIN") entries.push(route("admin", t("nav.admin"), "/admin"));
  return entries;
}

export const goSource: PaletteSource = { id: "go", entries: goEntries };
