"use client";

/**
 * Mail split view (design detail pass X3, Reader.dc; MAIL_V2 only): from
 * 600px (the rail step) — a Fold opened, an iPad in portrait, anything wider — the list
 * stays on the left and the reader opens beside it. The list takes 45% of
 * the space beside the shell's navigation, 280–440px (globals.css,
 * .mail-split-list); on a two-segment screen (a book-style foldable or a
 * dual-screen phone) the seam sits on the hinge instead, and the split is on
 * whatever the width. A layout, so the list — its scroll, view and
 * selection — survives moving between mails. Below 600px, without MAIL_V2,
 * and on /email/candidates this renders the route alone: the list → page
 * flow is unchanged.
 *
 * In the split the list's own hotkeys stand down while a mail is open, so the
 * reader's J / K / E are the only ones listening.
 *
 * MAIL_V3 (redesign 2026-12, mail.md §6.1 / §12 W2): the split is the v3
 * SplitPane — a draggable, keyboard-resizable list width remembered as
 * `klorn.split.mail` — and the undo-send toast is mounted here, so a held send
 * can be taken back from the list or the reader alike. The layout waits for
 * the width query to resolve before it renders (one frame), so the reader is
 * never mounted outside the split and then again inside it.
 *
 * PEOPLE_HOME (founder design v10): with no mail open the list is a table over
 * the whole sheet and the reader's side is folded away; opening a mail brings
 * the split back around the same, still mounted list.
 */

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { mailV3On } from "../../components/mail/mail-v3-model";
import { UndoSendToast } from "../../components/mail/undo-send-toast";
import { useMediaMatch } from "../../components/mail/use-media-match";
import { useAssistantBeside } from "../../components/shell-v3/right-panel";
import EmptyState from "../../components/ui/empty-state";
import { SplitPane } from "../../components/ui/split-pane";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { mailReaderId } from "../../lib/mail-routes";
import { fourStatesOn } from "../../lib/mail-state";
import { peopleHomeOn } from "../../lib/people-home-flag";
import { useMediaQuery } from "../../lib/use-media-query";
import { MailV2 } from "./_v2/mail-v2";
import { StatesMail } from "./_v2/states-mail";

// From the rail step (globals.css, --breakpoint-rail), or on a hinge.
const SPLIT_QUERY = "(min-width: 37.5rem), (horizontal-viewport-segments: 2)";

/** The open mail stays this wide (480px at the default text size) while it can. */
const READER_ROOM_REM = 30;

/** The v3 list column: 440px by default, 280–640px by drag or arrow keys. */
const V3_LIST = { defaultSize: 440, min: 280, max: 640 } as const;

/** FOUR_STATES_ENABLED: two panes from 840px, the list 400px wide. */
const STATES_SPLIT_QUERY = "(min-width: 52.5rem), (horizontal-viewport-segments: 2)";
const STATES_LIST = { defaultSize: 400, min: 320, max: 560 } as const;

export default function EmailLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (mailV3On(user)) return <EmailLayoutV3>{children}</EmailLayoutV3>;
  return <EmailLayoutV2>{children}</EmailLayoutV2>;
}

function EmailLayoutV3({ children }: { children: ReactNode }) {
  const { t } = useT();
  const { user } = useAuth();
  const peopleHome = peopleHomeOn(user);
  // The four states are a list of matters beside the mail, never a table.
  const states = fourStatesOn(user);
  const pathname = usePathname() ?? "";
  const wide = useMediaMatch(states ? STATES_SPLIT_QUERY : SPLIT_QUERY);
  const selectedId = mailReaderId(pathname);
  const splitRoute = pathname === "/email" || selectedId !== null;
  // The Assistant beside the page can take the room of three columns: then the
  // list folds away beside an open mail, and the empty reader beside the list.
  const assistantBeside = useAssistantBeside();
  const table = peopleHome && !states && selectedId === null;
  const size = states ? STATES_LIST : V3_LIST;
  if (wide === null) return <UndoSendToast />;
  if (!wide || !splitRoute) {
    return (
      <>
        {children}
        <UndoSendToast />
      </>
    );
  }
  return (
    <div className="mail-split flex min-h-0">
      <SplitPane
        storageKey={states ? "mail-states" : "mail"}
        defaultSize={size.defaultSize}
        min={size.min}
        max={size.max}
        label={t("mailV3.split.resize")}
        className="h-full w-full flex-1"
        keepRoom={READER_ROOM_REM}
        foldWhenTight={assistantBeside ? (selectedId ? "start" : "end") : undefined}
        fold={table ? "end" : undefined}
        start={
          <section
            data-mail-scroll
            className={`h-full overflow-y-auto pb-[var(--main-clear,0px)] ${
              table ? "" : "border-r border-hairline bg-surface-panel"
            }`}
          >
            {states ? (
              <StatesMail pane={{ selectedId }} />
            ) : (
              <MailV2 pane={{ selectedId, table }} />
            )}
          </section>
        }
        end={
          <div
            data-reader-scroll
            className="h-full min-w-0 overflow-y-auto bg-surface-app pb-[var(--main-clear,0px)]"
          >
            {selectedId ? children : table ? null : <SplitEmpty />}
          </div>
        }
      />
      <UndoSendToast />
    </div>
  );
}

function EmailLayoutV2({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const { user } = useAuth();
  const wide = useMediaQuery(SPLIT_QUERY);
  const selectedId = mailReaderId(pathname);
  const splitRoute = pathname === "/email" || selectedId !== null;
  const split = wide && user?.mailV2 === true && splitRoute;
  // `children` keeps the same place in the tree whether or not the split is
  // on (the wrappers turn into display: contents), so the media query
  // resolving after the first paint does not remount the reader.
  return (
    <div className={split ? "mail-split flex min-h-0" : "contents"}>
      {split && (
        <section
          data-mail-scroll
          className="mail-split-list h-full shrink-0 overflow-y-auto border-r border-line bg-surface-panel"
        >
          <MailV2 pane={{ selectedId }} />
        </section>
      )}
      <div
        data-reader-scroll={split || undefined}
        className={
          split
            ? "mail-split-reader h-full min-w-0 flex-1 overflow-y-auto bg-surface-app"
            : "contents"
        }
      >
        {split && !selectedId ? <SplitEmpty /> : children}
      </div>
    </div>
  );
}

function SplitEmpty() {
  const { t } = useT();
  return (
    <EmptyState
      headingLevel="h2"
      title={t("mailV2.split.empty.title")}
      description={t("mailV2.split.empty.body")}
    />
  );
}
