// Pins the web shell's device classes (docs/design/design-language-v2.md,
// "Device classes"): bottom tabs below 600px, the navigation rail from 600px,
// the full sidebar from 840px (a phone on its side keeps the rail to 1024px),
// and the mail list + reader split from 600px or on any two-segment (hinged)
// screen, with the seam on the hinge.
// The classes are Tailwind variants, so the guard reads the source: the
// shell pieces must switch at the same step or a width ends up with two
// navigations, or none. Run from the api suite because the web package has no
// unit-test runner (see web-tool-labels.test.ts).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = resolve(__dirname, "../../../web/src");
const read = (path: string) => readFileSync(resolve(WEB, path), "utf8");

const CSS = read("app/globals.css");
const SHELL = read("components/app-shell.tsx");
const TABS = read("components/bottom-tabs.tsx");
const RAIL = read("components/nav-rail.tsx");
const SIDEBAR = read("components/sidebar.tsx");
const MAIL_LAYOUT = read("app/email/layout.tsx");
const READER_ACTIONS = read("app/email/[id]/_v2/reader-actions.tsx");
const UNDO_BAR = read("app/email/_v2/undo-bar.tsx");

/** The CSS block that follows `selector` up to its matching close brace. */
function block(css: string, selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `${selector} missing from globals.css`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error(`unclosed block: ${selector}`);
}

/** The sidebar step, as the `shell-wide` variant and the CSS rules state it. */
const SHELL_WIDE =
  /@media \(min-width: 64rem\),\s*\(min-width: 52\.5rem\) and \(min-height: 500px\),\s*\(min-width: 52\.5rem\) and \(orientation: portrait\) {/g;

/** Offsets of every `shell-wide` @media query in globals.css. */
function shellWideAt(): number[] {
  return [...CSS.matchAll(SHELL_WIDE)].map((m) => m.index ?? -1);
}

describe("device-class breakpoints", () => {
  it("defines the rail step at 600px, in rem like Tailwind's own steps", () => {
    expect(CSS).toMatch(/--breakpoint-rail:\s*37\.5rem;/);
  });

  it("defines the sidebar step as the shell-wide variant: 1024px, or 840px unless short and landscape", () => {
    const [variantAt, ruleAt] = shellWideAt();
    expect(variantAt).toBeGreaterThan(CSS.indexOf("@custom-variant shell-wide {"));
    expect(variantAt).toBeLessThan(
      CSS.indexOf("@slot;", CSS.indexOf("@custom-variant shell-wide {")),
    );
    expect(ruleAt).toBeGreaterThan(variantAt);
  });

  it("gives the shell's nav column the rail width, 220px at the sidebar step and 260px from 1024px", () => {
    expect(block(CSS, "@media (min-width: 37.5rem) {")).toContain("72px");
    const ruleAt = shellWideAt()[1];
    expect(ruleAt).toBeGreaterThan(0);
    expect(block(CSS.slice(ruleAt), "@media")).toMatch(
      /--shell-nav-w:\s*calc\(220px \+ env\(safe-area-inset-left\)\)/,
    );
    expect(block(CSS, "@media (min-width: 64rem) {")).toMatch(
      /--shell-nav-w:\s*calc\(260px \+ env\(safe-area-inset-left\)\)/,
    );
    // 260px must come after 220px so it wins from 1024px.
    expect(CSS.indexOf("@media (min-width: 64rem) {")).toBeGreaterThan(ruleAt);
    expect(RAIL).toContain("w-[calc(72px+env(safe-area-inset-left))]");
    expect(SIDEBAR).toContain(
      "w-[calc(220px+env(safe-area-inset-left))] lg:w-[calc(260px+env(safe-area-inset-left))]",
    );
  });
});

describe("one navigation per width", () => {
  it("the tab bar hides from 600px, where the rail shows; the rail gives way to the sidebar at 840px (1024px for a phone on its side)", () => {
    expect(TABS).toMatch(/className="rail:hidden fixed bottom-0/);
    expect(RAIL).toMatch(/\bhidden\b[^"]*\brail:flex\b[^"]*\bshell-wide:hidden\b/);
    expect(RAIL).not.toMatch(/\blg:hidden\b/);
    expect(SIDEBAR).toMatch(/className="hidden shell-wide:block /);
    expect(SIDEBAR).not.toMatch(/\blg:block\b/);
  });

  it("the phone header and the tab bar's clearances switch at the same step", () => {
    // Also hidden, not removed, in the full-screen reader: its bell keeps running.
    expect(SHELL).toContain(
      '${phoneReader ? "hidden" : "flex"} relative z-10 rail:hidden items-center',
    );
    expect(SHELL).not.toMatch(/\bmd:(hidden|pb-|scroll-pb-)|max-md:/);
  });

  it("the reader's phone action bar and its desktop row never show together", () => {
    expect(READER_ACTIONS).toContain("max-rail:hidden");
    expect(READER_ACTIONS).toContain("shadow-menu rail:hidden");
    expect(READER_ACTIONS).not.toMatch(/\bmd:hidden|max-md:hidden/);
    expect(UNDO_BAR).not.toMatch(/\bmd:bottom|max-md:/);
  });
});

describe("mail split", () => {
  it("opens from 600px (the rail step), or on any screen the browser reports as two side-by-side segments", () => {
    expect(MAIL_LAYOUT).toContain(
      'SPLIT_QUERY = "(min-width: 37.5rem), (horizontal-viewport-segments: 2)"',
    );
    expect(MAIL_LAYOUT).toContain("mail-split-list");
    expect(MAIL_LAYOUT).toContain("mail-split-reader");
  });

  it("sizes the list by the space left, and puts the seam on the hinge when there is one", () => {
    expect(block(CSS, ".mail-split-list {")).toContain("clamp(280px, 45%, 440px)");
    const hinge = block(CSS, "@media (horizontal-viewport-segments: 2)");
    expect(hinge).toMatch(
      /\.mail-split-list\s*{[^}]*env\(viewport-segment-right 0 0, [^)]+\)[^}]*var\(--shell-nav-w\)/,
    );
    expect(hinge).toMatch(
      /\.mail-split-reader\s*{[^}]*env\(viewport-segment-left 1 0, [^)]+\)[^}]*env\(viewport-segment-right 0 0, [^)]+\)/,
    );
  });
});

describe("the mail split fills the height", () => {
  // <main> pads its end for the tab bar and the assistant button. The split's
  // panes scroll themselves, so inside that padding they stopped short and
  // left a strip of <main>'s background under the reader (Fold 717, iPad).
  it("the shell publishes its bottom clearance as --main-clear and pads <main> with it", () => {
    expect(SHELL).toMatch(/const DOCK_CLEARANCE =\s*"[^"]*\[--main-clear:[^"]*pb-\(--main-clear\)/);
    expect(SHELL).toMatch(
      /const DOCKLESS_CLEARANCE =\s*"[^"]*\[--main-clear:[^"]*pb-\(--main-clear\)/,
    );
  });

  it("runs the split through that clearance and pads each pane's scroll end instead", () => {
    expect(MAIL_LAYOUT).toContain('"mail-split flex min-h-0"');
    expect(MAIL_LAYOUT).not.toMatch(/split \? "flex h-full/);
    const split = block(CSS, ".mail-split {");
    expect(split).toContain("height: calc(100% + var(--main-clear, 0px))");
    expect(split).toContain("margin-bottom: calc(-1 * var(--main-clear, 0px))");
    const panes = block(CSS, ".mail-split-list,\n.mail-split-reader {");
    expect(panes).toContain("padding-bottom: var(--main-clear, 0px)");
    expect(panes).toContain("scroll-padding-bottom: var(--main-clear, 0px)");
  });
});

describe("lane segments never overlap", () => {
  const SEGMENTED = read("components/ui/segmented-control.tsx");

  it("a segment keeps its content width: auto basis, no shrink, even under the coarse 44px floor", () => {
    // flex-1 (a 0% basis) plus pointer-coarse:min-w-11 replacing min-w-fit let
    // a segment shrink below its label, so "Push 2" ran into "Meeting".
    expect(SEGMENTED).toMatch(/pointer-coarse:min-w-11 grow shrink-0 basis-auto/);
    expect(SEGMENTED).not.toMatch(/\bflex-1 shrink-0\b/);
  });

  it("a row wider than its column scrolls with snap and fades the edge that hides segments", () => {
    expect(SEGMENTED).toMatch(
      /segmented-track flex min-w-0 snap-x snap-proximity[^`]*overflow-x-auto/,
    );
    expect(SEGMENTED).toContain("snap-start");
    expect(SEGMENTED).toContain("data-more-start=");
    expect(SEGMENTED).toContain("data-more-end=");
    // The phone's lane chips (components/ui/toggle-chips.tsx) share the fade.
    expect(CSS).toMatch(
      /\.segmented-track\[data-more-end\],\s*\.chip-track\[data-more-end\]\s*{\s*mask-image:/,
    );
    expect(CSS).toMatch(
      /\.segmented-track\[data-more-start\],\s*\.chip-track\[data-more-start\]\s*{\s*mask-image:/,
    );
    expect(read("components/ui/toggle-chips.tsx")).toMatch(/chip-track[^`]*overflow-x-auto/);
  });
});

describe("touch targets on the tablet widths", () => {
  // A tablet is a coarse pointer at desktop widths, so the desktop-sized
  // controls need their own 44px floor (WCAG 2.5.8), not just the phone ones.
  it("calendar, composer and reader controls reach 44px on a coarse pointer", () => {
    const calendar = read("app/calendar/page.tsx");
    expect(calendar).not.toContain("flex h-10 w-10 items-center justify-center rounded-full");
    expect(calendar).toMatch(/h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11/);
    expect(calendar).toContain("pointer-coarse:after:-inset-2.5");
    const compose = read("components/compose-modal.tsx");
    expect(compose).toMatch(/const fieldClass =\s*"[^"]*pointer-coarse:min-h-11/);
    expect(compose).toContain("h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11");
    expect(read("components/ui/segmented-control.tsx")).toContain("pointer-coarse:min-w-11");
    expect(read("components/notification-bell.tsx")).toContain("pointer-coarse:size-11");
  });
});

describe("phone Today (< 600px): the MB1 brief, compact below 360px", () => {
  const TODAY = read("app/today/today-view.tsx");
  const PHONE = read("app/today/phone-today.tsx");
  const CARD = read("app/today/push-brief-card.tsx");
  const NEXT = read("app/today/next-events.tsx");
  // The Reply · Later card stays on Today's "Held back" group.
  const HELD_CARD = read("app/today/reply-later-card.tsx");
  const HELD = read("app/today/held-back.tsx");

  it("switches to the brief below 600px and its compact form below 360px", () => {
    expect(TODAY).toContain('PHONE_QUERY = "(max-width: 599.98px)"');
    expect(TODAY).toContain('COVER_QUERY = "(max-width: 359.98px)"');
    expect(TODAY).toMatch(/useMediaQuery\(PHONE_QUERY\)/);
    expect(TODAY).toMatch(/<PhoneToday time=\{time\} accounts=\{accounts\} compact=\{cover\} \/>/);
  });

  it("counts and lists PUSH through Today's locked 72h window — the same lane read as the PUSH block", () => {
    expect(PHONE).toMatch(/useLaneMail\("PUSH", true\)/);
    expect(PHONE).not.toMatch(/useLaneMail\("(MEETING|QUEUE|INFO|SILENT)"/);
    expect(PHONE).toMatch(/briefHeadlineKey\(mail\.total\)/);
  });

  it("gives each card Reply and Later as 44px targets wired to the existing actions", () => {
    expect(PHONE).toMatch(/<PushBriefCard\b/);
    expect(CARD).toContain('t("keys.reply")');
    expect(CARD).toContain('t("mailV2.reader.later")');
    expect(CARD).toContain("focus=reply");
    expect(CARD).toMatch(/postReminder\(/);
    expect(CARD).toMatch(/min-h-11/);
    // Compact: Later is an icon with its name, still 44px.
    expect(CARD).toMatch(/size="icon"\s+aria-label=\{laterLabel\}\s+className="size-11"/);
    expect(HELD_CARD.match(/min-h-11/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it("renders why it rang as text only, Klorn's call prefixed", () => {
    expect(CARD).toContain('t("notifCenter.judgment", { text: why.text })');
    expect(CARD).not.toMatch(/dangerouslySetInnerHTML/);
    expect(NEXT).not.toMatch(/dangerouslySetInnerHTML/);
  });

  it("shows the 'Held back' group below the cards, collapsed behind an aria-expanded disclosure", () => {
    expect(PHONE).toMatch(/<HeldBackGroup\b/);
    expect(HELD).toMatch(/aria-expanded=\{open\}/);
    expect(HELD).toMatch(/aria-controls=\{listId\}/);
    expect(HELD).toMatch(/size="lg"/);
    // Only asked for once the PUSH read carries the budget (policy on).
    expect(HELD).toMatch(/useHeldMail\(Boolean\(budget\)\)/);
    expect(HELD).toMatch(/if \(!group\) return null;/);
    expect(HELD).toMatch(/<ReplyLaterCard\b/);
  });

  it("draws the interruption meter only from the server's budget, else nothing", () => {
    expect(PHONE).toMatch(/coverMeter\(mail\.interruptBudget\)/);
    expect(PHONE).toMatch(/meter && <InterruptMeter/);
    expect(PHONE).not.toMatch(/of 5|\b5\b interruptions/);
  });

  it("compact ends with a full-width link to the whole inbox, never 'unfold'", () => {
    expect(PHONE).toContain('t("today.cover.openInbox")');
    expect(PHONE).not.toMatch(/unfold/i);
  });

  it("the reader honours ?focus=reply from any entry, not only the keyboard path", () => {
    const READER_PAGE = read("app/email/[id]/email-detail-page.tsx");
    expect(READER_PAGE).toMatch(
      /const focusReplyOnOpen = searchParams\?\.get\("focus"\) === "reply";/,
    );
  });
});

describe("phone landscape (landscape, < 500px tall, from 600px wide): compact rail and mail header", () => {
  const LANDSCAPE = "(orientation: landscape) and (max-height: 499px) and (min-width: 37.5rem)";
  const HEADER = read("app/email/_v2/mail-header.tsx");

  // The variant's own copy of the query sits in @custom-variant; the plain
  // CSS rules are the occurrences after it.
  const variant = block(CSS, "@custom-variant phone-landscape {");
  const afterVariant = CSS.indexOf(variant) + variant.length;
  const ruleAt = (from: number) => CSS.indexOf(`@media ${LANDSCAPE} {`, from);

  it("names the class once, as a Tailwind variant and matching CSS blocks", () => {
    expect(variant).toMatch(
      new RegExp(`@media ${LANDSCAPE.replace(/[().]/g, "\\$&")} {\\s*@slot;`),
    );
    const railAt = ruleAt(afterVariant);
    const rail = block(CSS.slice(railAt), `@media ${LANDSCAPE} {`);
    expect(rail).toMatch(/--shell-nav-w:\s*calc\(56px \+ env\(safe-area-inset-left\)\)/);
    const list = block(CSS.slice(ruleAt(railAt + 1)), `@media ${LANDSCAPE} {`);
    expect(list).toMatch(/\.mail-split-list\s*{\s*width:\s*min\(360px, 50%\);/);
  });

  it("orders the rules so the sidebar, the base list width and a hinge still win where they apply", () => {
    // Same specificity, so source order decides: the rail width yields to the
    // sidebar step; the list width overrides the base clamp and yields to a hinge.
    const first = ruleAt(afterVariant);
    const second = ruleAt(first + 1);
    const sidebarRule = shellWideAt()[1];
    expect(first).toBeGreaterThan(0);
    expect(sidebarRule).toBeGreaterThan(0);
    expect(first).toBeLessThan(sidebarRule);
    expect(first).toBeLessThan(CSS.indexOf("@media (min-width: 64rem) {"));
    expect(second).toBeGreaterThan(CSS.indexOf(".mail-split-list {"));
    expect(second).toBeLessThan(CSS.indexOf("@media (horizontal-viewport-segments: 2)"));
  });

  it("narrows the rail to 56px with 44px icon targets and visually hidden labels", () => {
    expect(RAIL).toContain("phone-landscape:w-[calc(56px+env(safe-area-inset-left))]");
    expect(RAIL).toContain("phone-landscape:min-h-11");
    expect(RAIL).toContain("phone-landscape:sr-only");
    expect(RAIL).toContain("phone-landscape:overflow-y-auto");
  });

  it("folds the mail header into one 52px row: title, lane select with counts, search button", () => {
    expect(HEADER).toContain("phone-landscape:h-13");
    expect(HEADER).toMatch(/<select[\s\S]*?hidden[^"]*phone-landscape:block/);
    expect(HEADER).toMatch(
      /aria-label=\{t\("mailV2\.lanes\.label"\)\}[\s\S]*?<select|<select[\s\S]*?aria-label=\{t\("mailV2\.lanes\.label"\)\}/,
    );
    expect(HEADER).toMatch(/aria-expanded=\{searchOpen\}/);
    // The segmented row and the tally give way to the select.
    expect(HEADER.match(/phone-landscape:hidden/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("keeps the account, filter and sync controls reachable from More in landscape", () => {
    expect(HEADER).toContain("useMediaQuery(PHONE_LANDSCAPE_QUERY)");
    expect(HEADER).toContain(`PHONE_LANDSCAPE_QUERY =\n  "${LANDSCAPE}"`);
  });
});
