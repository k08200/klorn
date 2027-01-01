// Mail v3 surfaces (redesign 2026-12, mail.md §12 W1–W4, MAIL_V3). The web
// package has no DOM test runner, so — like web-ui-primitives-v3 — the flag
// gate and the components' contracts are read out of the source: every v3
// surface renders only behind mailV3On(user), the API exposes the flag on
// /api/auth/me, and the components keep their accessibility promises.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { searchScope } from "../../../web/src/components/mail/search-model.js";

const ROOT = resolve(__dirname, "../../..");
// Normalised to LF so a Windows (core.autocrlf) checkout reads the same source.
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8").replace(/\r\n/g, "\n");
/** Source without comments, so a contract is met by code, not by its doc. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const WEB = "web/src";
const MAIL = `${WEB}/components/mail`;

describe("the flag reaches the web", () => {
  it("/api/auth/me sends mailV3 from the same per-user check the MAIL_V3 routes use", () => {
    const auth = code(read("api/src/routes/auth.ts"));
    expect(auth).toMatch(/mailV3: mailV3OpenTo\(user\.id\),/);
    expect(auth).toMatch(/import \{ mailV3OpenTo \} from "\.\.\/mail\/mail-v3-flag\.js";/);
  });

  it("the web user type carries it as optional (an older API sends none)", () => {
    expect(read(`${WEB}/lib/auth.tsx`)).toMatch(/\n {2}mailV3\?: boolean;\n/);
  });
});

describe("the heading over a search says what it searches", () => {
  const view = { search: "invoice", account: "all", filter: "none" };

  it("every lane, or the one the query names", () => {
    expect(searchScope(view)).toBe("all");
    expect(searchScope({ ...view, search: "invoice lane:queue" })).toBe("queue");
    expect(searchScope({ ...view, search: "lane:nowhere invoice" })).toBe("all");
  });

  it("nothing for a plain lane and for Threads, which do not search every lane", () => {
    expect(searchScope({ ...view, search: "  " })).toBeNull();
    expect(searchScope({ ...view, filter: "threads" })).toBeNull();
  });

  it("the list and the reader's way back both use it, only with MAIL_V3", () => {
    expect(code(read(`${WEB}/app/email/_v2/mail-header.tsx`))).toMatch(
      /\{viewName\(view, Boolean\(props\.v3\)\)\}/,
    );
    expect(code(read(`${WEB}/app/email/[id]/_v2/reader-v2.tsx`))).toMatch(
      /: viewName\(view, Boolean\(v3\)\)\}/,
    );
    const name = code(read(`${MAIL}/use-view-name.ts`));
    expect(name).toMatch(/operators \? searchScope\(view\) : null/);
  });
});

describe("every v3 surface is gated (OFF keeps the v2 Mail as it was)", () => {
  it("the layout picks the v3 split only through mailV3On", () => {
    const layout = code(read(`${WEB}/app/email/layout.tsx`));
    expect(layout).toMatch(/if \(mailV3On\(user\)\) return <EmailLayoutV3>/);
    expect(layout).toMatch(/return <EmailLayoutV2>\{children\}<\/EmailLayoutV2>;/);
    // The v2 split is unchanged: same CSS class, same flag.
    expect(layout).toMatch(/const split = wide && user\?\.mailV2 === true && splitRoute;/);
    expect(layout).toMatch(/className=\{split \? "mail-split flex min-h-0" : "contents"\}/);
    // v3: the SplitPane, and the undo-send toast mounted once for list and reader.
    expect(layout).toMatch(/<SplitPane[^>]*?\sstorageKey=\{?[^>]*"mail"/);
    expect(layout).toMatch(/<UndoSendToast \/>/);
  });

  it("the list renders v3 rows, lane switcher, compose and conversations only when v3", () => {
    const list = code(read(`${WEB}/app/email/_v2/mail-v2.tsx`));
    expect(list).toMatch(/const v3 = mailV3On\(authUser\);/);
    expect(list).toMatch(/useMailList\(view, v3 && conversations, v3, entry\.held\)/);
    // DUE_HORIZON (stage SD) adds `due` to the same object; still null with MAIL_V3 off.
    expect(list).toMatch(
      /v3=\{\s*v3\s*\?\s*\{\s*density,\s*chips,\s*contextMenu: rowMenu,\s*drag: rowDrag,\s*due: authUser\?\.dueHorizon === true,?\s*\}\s*:\s*null\s*\}/,
    );
    expect(list).toMatch(/\{v3 \? \(\s*<ComposeV3/);
    expect(list).toMatch(/<ComposeModal open=\{composeOpen\}/);
    expect(list).toMatch(/data-density=\{v3 \? density : undefined\}/);
    expect(list).toMatch(/v3=\{\s*v3\s*\?\s*\{\s*laneControl:/);
    expect(list).toMatch(/useEntryLane\(\{\s*enabled: v3,/);
  });

  it("without the flag the list request is the v2 request, byte for byte", () => {
    const hook = code(read(`${WEB}/app/email/_v2/use-mail-list.ts`));
    expect(hook).toMatch(
      /export function useMailList\(\s*view: ListView,\s*conversations = false,\s*operators = false,\s*held = false,?\s*\)/,
    );
    expect(hook).toMatch(/withConversations\(listRequestPath\(view, page\), view, conversations\)/);
    // W7: the operator search path is taken only with `operators` (MAIL_V3).
    expect(hook).toMatch(/\(operators \? operatorSearchPath\(view, page\) : null\) \?\?/);
  });

  it("the header keeps its v2 controls unless given the v3 slot", () => {
    const header = code(read(`${WEB}/app/email/_v2/mail-header.tsx`));
    expect(header).toMatch(
      /\{props\.v3 \? \(\s*<div className="min-w-0 flex-1">\{props\.v3\.laneControl\}<\/div>/,
    );
    expect(header).toMatch(/<SegmentedControl/);
    expect(header).toMatch(/\{!props\.v3 && \(\s*<Button/);
  });

  it("the rows switch to MailRowV3 only with v3, and keep the brief row on touch", () => {
    const rows = code(read(`${WEB}/app/email/_v2/mail-list.tsx`));
    expect(rows).toMatch(
      /const v3Row = props\.v3 && props\.v3\.density !== "comfortable" \? props\.v3\.density : null;/,
    );
    // The mail table (PEOPLE_HOME) comes first; without it nothing changes.
    expect(rows).toMatch(/\{props\.table \? \(\s*<MailTableRow/);
    expect(rows).toMatch(/\) : v3Row \? \(\s*<MailRowV3/);
    expect(rows).toMatch(/<MailRow\s+variant="brief"/);
  });

  it("the reader adds the Brief, and the page hands it a held reply, only with v3", () => {
    const reader = code(read(`${WEB}/app/email/[id]/_v2/reader-v2.tsx`));
    expect(reader).toMatch(/\{props\.v3 && !states && \(\s*<MailBrief/);
    expect(reader).toMatch(/if \(!props\.v3\) toast\(t\("compose\.toast\.sent"\), "success"\);/);
    const page = code(read(`${WEB}/app/email/[id]/email-detail-page.tsx`));
    expect(page).toMatch(/const mailV3 = mailV3On\(authUser\);/);
    expect(page).toMatch(/if \(mailV3 && isHeldSend\(result\)\) \{/);
    expect(page).toMatch(/v3=\{\s*mailV3 && email/);
  });
});

describe("component contracts", () => {
  it("the compact row is one link with sibling controls and token heights", () => {
    const row = code(read(`${MAIL}/mail-row-v3.tsx`));
    expect(row.match(/<Link\b/g)).toHaveLength(1);
    expect(row).toMatch(/compact \? "h-row-mail-1" : "min-h-row-mail py-1\.5"/);
    expect(row).toMatch(/\[@media\(hover:none\)\]:hidden/);
    expect(row).toMatch(/motion-reduce:transition-none/);
    expect(row).toMatch(/forced-colors:/);
    const table = code(read(`${MAIL}/mail-table-row.tsx`));
    expect(table.match(/<Link\b/g)).toHaveLength(1);
  });

  it("the lane switcher is a radio group with a roving tab stop, all five lanes", () => {
    const lanes = code(read(`${MAIL}/lane-switcher.tsx`));
    expect(lanes).toMatch(/role="radiogroup"/);
    expect(lanes).toMatch(/role="radio"/);
    expect(lanes).toMatch(/aria-checked=\{checked\}/);
    expect(lanes).toMatch(/tabIndex=\{lane === tabStop \? 0 : -1\}/);
    // `[` / `]` are hotkey-table entries now (lane.filter.prev/next, W5),
    // answered by the list — the switcher listens for no key of its own.
    expect(lanes).not.toMatch(/addEventListener\("keydown"/);
  });

  it("the Brief folds with aria-expanded and never sends a suggestion", () => {
    const brief = code(read(`${MAIL}/mail-brief.tsx`));
    expect(brief).toMatch(/aria-expanded=\{open\}/);
    expect(brief).toMatch(/onClick=\{\(\) => onUseReply\(chip\.text\)\}/);
    expect(brief).not.toMatch(/\/send\b/);
  });

  it("compose sends the From as linkedInboxAccountId and hands a held send to the toast", () => {
    const compose = code(read(`${MAIL}/compose-v3.tsx`));
    expect(compose).toMatch(/form\.append\("linkedInboxAccountId", from\)/);
    expect(compose).toMatch(/apiFetch<unknown>\("\/api\/email\/compose"/);
    expect(compose).toMatch(/if \(isHeldSend\(result\)\) \{\s*holdSend\(result,/);
  });

  it("the undo-send toast cancels through the HeldSend route and is a live status", () => {
    const toast = code(read(`${MAIL}/undo-send-toast.tsx`));
    expect(toast).toMatch(/apiFetch\(cancelHeldSendPath\(held\.outboxId\), \{ method: "POST"/);
    expect(toast).toMatch(/role="status"/);
    expect(toast).toMatch(/held\.restore\?\.\(\);/);
  });
});

describe("i18n: every v3 string in en, ko and zh", () => {
  const keys = (locale: string) =>
    new Set(
      [...read(`${WEB}/lib/locales/${locale}.ts`).matchAll(/^\s+"(mailV3\.[^"]+)":/gm)].map(
        (match) => match[1],
      ),
    );

  it("the three locales hold the same mailV3 keys, and the sources use only those", () => {
    const en = keys("en");
    expect(en.size).toBeGreaterThan(20);
    expect([...keys("ko")].sort()).toEqual([...en].sort());
    expect([...keys("zh")].sort()).toEqual([...en].sort());
    const sources = [
      `${MAIL}/account-chip.tsx`,
      `${MAIL}/compose-v3.tsx`,
      `${MAIL}/from-picker.tsx`,
      `${MAIL}/lane-switcher.tsx`,
      `${MAIL}/mail-brief.tsx`,
      `${MAIL}/undo-send-toast.tsx`,
      `${WEB}/app/email/layout.tsx`,
      `${WEB}/app/email/_v2/mail-v2.tsx`,
      `${WEB}/app/email/_v2/mail-list.tsx`,
    ];
    for (const path of sources) {
      for (const [, key] of read(path).matchAll(/t\("(mailV3\.[^"]+)"/g)) {
        expect(en.has(key), `${path}: ${key}`).toBe(true);
      }
    }
  });
});
