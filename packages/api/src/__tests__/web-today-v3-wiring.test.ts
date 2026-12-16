/**
 * Today v3 wiring (shell-ia.md §4, §11 S2; SHELL_V3, default OFF). Source pins
 * over packages/web/src/app/today/** and the old Briefing route: the flag
 * decides which Today renders and the old one stays as it was; Needs you reads
 * the one server endpoint and never recounts; an approval row opens a review
 * whose Approve runs the existing approvals flow; the Brief opens the Full
 * brief; every new string exists in en, ko and zh.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = resolve(__dirname, "../../../web/src");
const TODAY = resolve(WEB, "app/today");
const read = (path: string) => readFileSync(path, "utf8");

const PAGE = read(resolve(TODAY, "page.tsx"));
const V3 = read(resolve(TODAY, "today-v3-view.tsx"));
const OLD = read(resolve(TODAY, "today-view.tsx"));
const NEEDS_YOU = read(resolve(TODAY, "needs-you.tsx"));
const REVIEW = read(resolve(TODAY, "needs-you-review.tsx"));
const HOOK = read(resolve(TODAY, "use-needs-you.ts"));
const BRIEF = read(resolve(TODAY, "today-brief.tsx"));
const BRIEF_PAGE_PATH = resolve(TODAY, "brief/page.tsx");
const OLD_BRIEFING = read(resolve(WEB, "app/assistant/briefing/page.tsx"));
const PHONE = read(resolve(TODAY, "phone-today.tsx"));
const LOCALES = Object.fromEntries(
  ["en", "ko", "zh"].map((code) => [code, read(resolve(WEB, `lib/locales/${code}.ts`))]),
);

/** Every `t("today.needsYou.…")` / `t("today.v3.…")` literal in a source. */
function keysIn(source: string): string[] {
  return [...source.matchAll(/"(today\.(?:needsYou|v3)\.[\w.]+)"/g)].map((m) => m[1]);
}

describe("SHELL_V3 decides which Today renders", () => {
  it("renders the v3 view only for flagged users and keeps the old view otherwise", () => {
    expect(PAGE).toMatch(/todayShellV3\(user\) \? <TodayV3View \/> : <TodayView \/>/);
    // UNIFIED_HOME off still hands the visitor to the legacy home first.
    expect(PAGE).toMatch(/router\.replace\(LEGACY_HOME\)/);
  });

  it("leaves the old Today's blocks in place (flag OFF path unchanged)", () => {
    expect(OLD).toMatch(/<CustomerReplies /);
    expect(OLD).toMatch(/<AssistantColumn /);
    expect(OLD).toMatch(/<MailColumn /);
    expect(OLD).not.toMatch(/NeedsYou|TodayBrief/);
    // The phone brief adds Needs you only when it is handed the v3 slot.
    expect(PHONE).toMatch(/\{!v3 && <CustomerReplies /);
    expect(PHONE).toMatch(/v3 \? <div className="order-7">\{v3\.brief\}<\/div> : <AssistantColumn/);
  });

  it("puts Needs you first, the Brief under it, then Later today and Filed", () => {
    const order = ["{needsYouBlock}", "<TodayBrief />", '<LaneBlock lane="QUEUE"', "<InfoRow />"];
    // The desktop layout only: the phone branch hands the Brief over as a prop earlier.
    const desktop = V3.slice(V3.indexOf("{needsYouBlock}"));
    const at = order.map((needle) => desktop.indexOf(needle));
    for (const index of at) expect(index).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // PUSH and MEETING are rows of Needs you now, not blocks of their own.
    expect(V3).not.toMatch(/lane="PUSH"|lane="MEETING"/);
    expect(V3).not.toMatch(/<AssistantColumn|<CustomerReplies/);
  });
});

describe("Needs you", () => {
  it("reads GET /api/today/needs-you under the mail cache root", () => {
    expect(HOOK).toMatch(/\/api\/today\/needs-you\?lang=/);
    expect(HOOK).toMatch(/queryKeys\.email\.all, "today", "needs-you"/);
  });

  it("shows the server's count and never derives its own", () => {
    expect(V3).toMatch(/needYouPhrase\(needsYou\)/);
    expect(V3).not.toMatch(/items\.length/);
  });

  it("opens a review for approvals: the row itself never approves", () => {
    expect(NEEDS_YOU).not.toMatch(/\/approve/);
    expect(NEEDS_YOU).toMatch(/onReview\(intent\.actionId\)/);
    // The review is the existing approvals flow: same hook, card and reject sheet.
    expect(REVIEW).toMatch(/useApprovals\(\)/);
    expect(REVIEW).toMatch(/<ApprovalCard/);
    expect(REVIEW).toMatch(/<RejectSheet/);
    expect(REVIEW).toMatch(/approvals\.approve\(target\.id, target\.sendsMail\)/);
    expect(REVIEW).not.toMatch(/apiFetch/);
  });

  it("gives every row one primary action with a 44px touch target", () => {
    expect(NEEDS_YOU).toMatch(/pointer-coarse:min-h-11/);
    expect(NEEDS_YOU).toMatch(/aria-describedby=\{titleId\}/);
  });
});

describe("the Brief and the Full brief", () => {
  it("links the Brief to the Full brief", () => {
    expect(BRIEF).toMatch(/briefLink\(/);
    expect(existsSync(BRIEF_PAGE_PATH)).toBe(true);
  });

  it("serves /today/brief only under SHELL_V3 and hands back to the old page otherwise", () => {
    const page = read(BRIEF_PAGE_PATH);
    expect(page).toMatch(/todayShellV3\(user\)/);
    expect(page).toMatch(/ASSISTANT_BRIEFING/);
    expect(page).toMatch(/<BriefingView \/>/);
  });

  it("forwards the old Briefing page to /today/brief when the flag is on", () => {
    expect(OLD_BRIEFING).toMatch(
      /briefingRedirect\(v3, window\.location\.search, window\.location\.hash\)/,
    );
    expect(OLD_BRIEFING).toMatch(/v3 \? null : <BriefingView \/>/);
  });
});

describe("i18n", () => {
  const used = [
    ...new Set([
      ...keysIn(NEEDS_YOU),
      ...keysIn(REVIEW),
      ...keysIn(V3),
      ...keysIn(BRIEF),
      ...keysIn(read(BRIEF_PAGE_PATH)),
      ...keysIn(read(resolve(TODAY, "needs-you-model.ts"))),
    ]),
  ];
  const kinds = ["replyDeadline", "pushMail", "meeting", "approval", "account"];
  const actions = [
    "reply",
    "open",
    "respond",
    "setDeadline",
    "review",
    "reconnect",
    "checkAccount",
  ];
  const dynamic = [
    ...kinds.map((kind) => `today.needsYou.kind.${kind}`),
    ...actions.map((action) => `today.needsYou.action.${action}`),
  ];

  it.each(["en", "ko", "zh"])("%s has every new key", (code) => {
    expect(used.length).toBeGreaterThan(10);
    for (const key of [...used, ...dynamic]) {
      expect(LOCALES[code], `${code} is missing ${key}`).toContain(`"${key}":`);
    }
  });

  it("never names Needs you as a lane", () => {
    for (const code of ["en", "ko", "zh"]) {
      const line = LOCALES[code].split("\n").find((l) => l.includes('"today.needsYou.title"'));
      expect(line).toBeDefined();
      expect(line).not.toMatch(/lane|레인|通道/i);
    }
  });
});
