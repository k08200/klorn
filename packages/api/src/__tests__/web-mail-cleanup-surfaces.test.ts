/**
 * docs/design/mail-cleanup-actions.md, PR3 — guards on the web surfaces that
 * render the clean-up (read as source: the API's vitest has no DOM):
 *   - flag off: the list archives through use-mail-actions (POST /api/email/bulk)
 *     and renders none of the new pieces; the reader still confirms a delete;
 *   - WCAG 2.2 AA: every new touch target is 44px on a phone, the reader's phone
 *     bottom bar stays exactly Reply · Later · Done, Restore buttons are named
 *     after their visible text;
 *   - copy: en/ko/zh say Trash and 30 days, and never "permanently deleted".
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";

const EMAIL = join(__dirname, "../../../web/src/app/email");
const read = (path: string) => readFileSync(join(EMAIL, path), "utf8");

/** The body of `function name(` up to the next top-level `\nexport function` / `\nfunction`. */
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const rest = source.slice(start + 1);
  const end = rest.search(/\n(export )?function /);
  return end === -1 ? rest : rest.slice(0, end);
}

describe("flag off: the list and reader are as before", () => {
  const list = read("_v2/mail-v2.tsx");

  it("archives through the legacy hook unless the clean-up flag is on", () => {
    expect(list).toMatch(
      /if \(flags\.cleanup\) void cleanup\.act\("archive", picks\);\s*else void actions\.archive\(picks\);/,
    );
    // Every archive entry point goes through that one switch.
    expect(list).not.toMatch(/actions\.archive\(\[email\]\)/);
    expect(list).not.toMatch(/actions\.archive\(picked\)/);
  });

  it("renders the sheets, entries, header and selection pieces only under the flag", () => {
    expect(list).toMatch(/\{flags\.cleanup && \(\s*<>\s*<CleanupSheet/);
    expect(list).toMatch(/entriesFor=\{flags\.cleanup \? /);
    expect(list).toMatch(/cleanup=\{\s*flags\.cleanup\s*\?/);
    expect(list).toMatch(/cleanup=\{flags\.cleanup \? cleanup : null\}/);
  });

  it("keeps the reader's delete confirm with the flag off (decision 7 drops it only when on)", () => {
    const page = read("[id]/email-detail-page.tsx");
    expect(page).toMatch(/if \(!cleanup\.cleanup\) \{\s*const confirmed = await confirm\(/);
    // The clean-up flags only reach the v2 reader.
    expect(page).toMatch(/const cleanup = mailV2 \? cleanupFlags\(authUser\) : CLEANUP_OFF;/);
    expect(page).toMatch(/runReaderMailAction\(cleanup, "archive", serviceId\(\)\)/);
    expect(page).toMatch(/runReaderMailAction\(cleanup, "trash", serviceId\(\)\)/);
  });

  it("keeps the reader's lone Delete in More when no entries are passed", () => {
    const actions = read("[id]/_v2/reader-actions.tsx");
    expect(actions).toMatch(/props\.mailEntries\?\.length\s*\?/);
    expect(actions).toMatch(/id: "delete",\s*label: t\("common\.delete"\)/);
  });
});

describe("the reader's Delete button (from 768px)", () => {
  it("stands in the action row, and More there does not repeat it", () => {
    const actions = read("[id]/_v2/reader-actions.tsx");
    const row = functionBody(actions, "ReaderActionsRow");
    expect(row).toMatch(/onClick=\{props\.onDelete\}/);
    // Only where the row has no room for the button does More take Delete in.
    expect(row).toMatch(/sections=\{\[few \? fewMore : rowMore\]\}/);
    // The phone has no such button: its More keeps Delete.
    expect(functionBody(actions, "ReaderPhoneMore")).toMatch(
      /sections=\{\[remind, lanes, more\]\}/,
    );
  });
});

describe("Block sender… and Unsubscribe… (PR4 / PR5 wiring), each behind its own flag", () => {
  const list = read("_v2/mail-v2.tsx");
  const page = read("[id]/email-detail-page.tsx");
  const sheet = readFileSync(
    join(__dirname, "../../../web/src/components/unsubscribe-sheet.tsx"),
    "utf8",
  );

  it("the list mounts each sheet only under its flag, inside the clean-up fragment", () => {
    expect(list).toMatch(/\{flags\.senderBlock && \(\s*<BlockSenderSheet/);
    expect(list).toMatch(/\{flags\.unsubscribe && \(\s*<UnsubscribeSheet/);
    const fragment = list.slice(list.indexOf("{flags.cleanup && (\n        <>"));
    expect(fragment.indexOf("<BlockSenderSheet")).toBeGreaterThan(-1);
    expect(fragment.indexOf("<UnsubscribeSheet")).toBeGreaterThan(-1);
  });

  it("a sheet entry opens its sheet and never reaches the action service", () => {
    expect(list).toMatch(
      /entry\.kind === "sheet"\s*\?\s*openSheet\(entry, email\)\s*:\s*void cleanup\.runEntry\(entry, \[email\]\)/,
    );
    const run = page.slice(page.indexOf("const runMailEntry = async"));
    expect(run.indexOf('entry.kind === "sheet"')).toBeGreaterThan(-1);
    expect(run.indexOf('entry.kind === "sheet"')).toBeLessThan(run.indexOf("runReaderMailAction"));
  });

  it("the reader mounts Block sender only under its flag; Unsubscribe stays in its header", () => {
    expect(page).toMatch(/\{cleanup\.senderBlock && \(\s*<BlockSenderSheet/);
    // The reader passes no `unsubscribable`, so its More never lists Unsubscribe twice.
    expect(page).toMatch(/mailEntries\(\{ labels: email\.labels \?\? \[\] \}, cleanup\)/);
  });

  it("the unsubscribe sheet offers Also block only when both flags are on, unticked by default", () => {
    expect(sheet).toMatch(
      /const blockOffered = alsoBlockOffered\(user\) && preview\?\.sender != null;/,
    );
    expect(sheet).toMatch(/\{blockOffered && \(/);
    expect(sheet).toMatch(/setAlsoBlock\(false\);/);
    expect(sheet).toMatch(/blockOffered && alsoBlock/);
    // The note (mail already here is not moved) is the switch's description.
    expect(sheet).toMatch(/describedBy=\{blockNoteId\}/);
    expect(sheet).toMatch(/<p id=\{blockNoteId\}/);
  });
});

describe("WCAG 2.2 AA targets and names", () => {
  it("phone row sheet rows are at least 44px and entries end the sheet", () => {
    const sheet = read("_v2/row-action-sheet.tsx");
    expect(functionBody(sheet, "SheetAction")).toMatch(/min-h-12/);
    expect(sheet.lastIndexOf("entries.map")).toBeGreaterThan(sheet.lastIndexOf("CORE_TIERS.map"));
  });

  it("the lane's Clean up… is 44px on a phone and sits outside the chip track", () => {
    const header = read("_v2/mail-header.tsx");
    const chip = header.slice(header.indexOf("{cleanLane && cleanup && ("));
    expect(chip).toMatch(/max-rail:min-h-11/);
    // Not a child of <LaneChips …/> (the scrolling track): it comes after it, beside the menus.
    expect(header.indexOf("{cleanLane && cleanup && (")).toBeGreaterThan(
      header.indexOf("<LaneChips"),
    );
  });

  it("Restore buttons are 44px on a phone and named after their visible text", () => {
    const recent = read("_v2/recently-cleaned.tsx");
    expect(recent).toMatch(/className="shrink-0 max-rail:min-h-11"/);
    expect(recent).toMatch(
      /aria-label=\{`\$\{t\(choice === "retry" \? "mailClean\.recent\.retry" : "mailClean\.recent\.restore"\)\}: \$\{label\}`\}/,
    );
  });

  it("the reader's phone bottom bar stays exactly three buttons", () => {
    const actions = read("[id]/_v2/reader-actions.tsx");
    const bar = functionBody(actions, "ReaderBottomBar");
    expect(bar.match(/<Button\b/g)?.length).toBe(3);
    expect(bar).not.toMatch(/mailEntries|onMailEntry|onDelete/);
  });

  it("the clean-up sheet's chip groups carry a name and the review uses headings", () => {
    const sheet = read("_v2/cleanup-sheet.tsx");
    expect(sheet).toMatch(/label=\{t\("mailClean\.olderThan\.label"\)\}/);
    expect(sheet).toMatch(/label=\{t\("mailClean\.action\.label"\)\}/);
    expect(sheet).toMatch(/aria-labelledby="cleanup-senders"/);
    expect(sheet).toMatch(/role="alert"/);
  });
});

describe("copy (en / ko / zh)", () => {
  const tables = { en, ko, zh } as Record<string, Record<string, string>>;
  const cleanKeys = Object.keys(en).filter((key) => key.startsWith("mailClean."));
  const wiringKeys = [
    "mailClean.entry.unsubscribe",
    "mailClean.entry.blockSender",
    "senderUnsubscribe.alsoBlock",
    "senderUnsubscribe.alsoBlockNote",
    "senderUnsubscribe.toast.blockFailed",
    "senderUnsubscribe.error.blockUnavailable",
  ];

  it("has the Block sender / Also block copy in all three languages", () => {
    for (const [code, table] of Object.entries(tables)) {
      for (const key of wiringKeys) expect(table[key], `${code} ${key}`).toBeTruthy();
    }
    // The entries open a sheet: their labels end with an ellipsis.
    for (const table of Object.values(tables)) {
      expect(table["mailClean.entry.unsubscribe"]).toMatch(/…$/);
      expect(table["mailClean.entry.blockSender"]).toMatch(/…$/);
    }
  });

  it("has every clean-up key in all three languages", () => {
    expect(cleanKeys.length).toBeGreaterThan(50);
    for (const [code, table] of Object.entries(tables)) {
      for (const key of cleanKeys) expect(table[key], `${code} ${key}`).toBeTruthy();
    }
  });

  it("never says permanently deleted", () => {
    for (const [code, table] of Object.entries(tables)) {
      for (const key of cleanKeys) {
        expect(table[key], `${code} ${key}`).not.toMatch(/permanent|forever|영구|永久/i);
      }
    }
  });

  it("says mail goes to Trash and Gmail empties it after 30 days", () => {
    for (const key of ["mailClean.trashNote", "mailClean.confirm.trash.body"]) {
      expect(en[key]).toMatch(/Trash/);
      expect(en[key]).toMatch(/Gmail empties Trash after 30 days/);
      expect(ko[key]).toMatch(/휴지통/);
      expect(ko[key]).toMatch(/Gmail은 30일/);
      expect(zh[key]).toMatch(/回收站/);
      expect(zh[key]).toMatch(/Gmail 会在 30 天后清空回收站/);
    }
  });

  it("keeps placeholders identical across languages", () => {
    const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join(",");
    for (const key of cleanKeys) {
      expect(holes(ko[key]), key).toBe(holes(en[key]));
      expect(holes(zh[key]), key).toBe(holes(en[key]));
    }
  });
});
