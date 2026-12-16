/**
 * Palette source: "Search mail for “…”" (mail.md §7.6, §12 W7) — the typed
 * text as a Mail search. It is a route, `/email?q=…`, which the Mail page
 * reads, so the result is a shareable URL like every palette result (§5.1).
 * MAIL_V3 only: the operator search (`q`) exists only there. Pure.
 */

import { mailSearchHref, SEARCH_MAX_CHARS } from "../../../components/mail/search-model";
import type { PaletteContext, PaletteEntry, PaletteSource } from "../types";

export function mailSearchEntries(ctx: PaletteContext): PaletteEntry[] {
  if (ctx.user?.mailV2 !== true || ctx.user.mailV3 !== true) return [];
  const query = ctx.query.trim().slice(0, SEARCH_MAX_CHARS);
  if (!query) return [];
  return [
    {
      id: "search.mail",
      group: "search",
      label: ctx.t("mailV3.search.palette", { query }),
      echo: true,
      target: { kind: "route", href: mailSearchHref(query) },
    },
  ];
}

export const mailSearchSource: PaletteSource = { id: "mail-search", entries: mailSearchEntries };
