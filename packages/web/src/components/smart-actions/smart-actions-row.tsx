"use client";

// The two things to do with one mail — "Draft reply" and "Add to calendar" — on
// a briefing pick and in the mail reader, for every plan. In the reader
// (`onDraft`) the draft goes into the reader's own reply box, the one place a
// reply is written; on a briefing pick it opens a card of its own. "Add to
// calendar" stands there only for a mail that names a day or a time, and only
// while the server opened smart actions to this user (SMART_ACTIONS_ENABLED).
// Nothing happens without a tap.
//
// All card state belongs to ONE mail: the panels are keyed by the mail id, so
// moving to the next mail (the reader stays mounted) or a pick changing under
// the same rank starts from nothing — an edited reply can never be sent under
// another mail's recipient. A card stays mounted once opened, so closing it
// and opening it again keeps the edits instead of drafting anew.

import { useState } from "react";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import Button from "../ui/button";
import { smartActionsVisible } from "./model";
import { SmartEventCard } from "./smart-event-card";
import { SmartReplyCard } from "./smart-reply-card";
import { useCalendarOffered } from "./use-calendar-offered";

type Panel = "reply" | "event";

interface RowProps {
  emailId: string;
  /** The reader's own draft action; absent = the draft opens in a card here. */
  onDraft?: () => void;
  drafting?: boolean;
  disabled?: boolean;
  /** A reply is offered beside this row already. */
  calendarOnly?: boolean;
}

function SmartActionsPanels({ emailId, onDraft, drafting, disabled, calendarOnly }: RowProps) {
  const { t } = useT();
  const calendar = useCalendarOffered(emailId);
  const [open, setOpen] = useState<Panel | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<Panel>>(() => new Set());
  if (calendarOnly && !calendar) return null;

  const toggle = (panel: Panel) => {
    setOpened((prev) => (prev.has(panel) ? prev : new Set([...prev, panel])));
    setOpen((prev) => (prev === panel ? null : panel));
  };
  const card = (panel: Panel) => ({
    variant: open === panel ? ("primary" as const) : ("secondary" as const),
    "aria-expanded": open === panel,
    onClick: () => toggle(panel),
  });
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {!calendarOnly && (
          <Button
            className={TOUCH}
            disabled={disabled}
            {...(onDraft
              ? { variant: "secondary" as const, loading: drafting, onClick: onDraft }
              : card("reply"))}
          >
            {t("smartActions.draftReply")}
          </Button>
        )}
        {calendar && (
          <Button className={TOUCH} {...card("event")}>
            {t("smartActions.addToCalendar")}
          </Button>
        )}
      </div>
      {opened.has("reply") && (
        <div hidden={open !== "reply"}>
          <SmartReplyCard emailId={emailId} />
        </div>
      )}
      {opened.has("event") && (
        <div hidden={open !== "event"}>
          <SmartEventCard emailId={emailId} />
        </div>
      )}
    </>
  );
}

/** 44px wherever a finger is used, and on every phone-wide window. */
const TOUCH = "max-rail:min-h-11 pointer-coarse:min-h-11";

export function SmartActionsRow({ className = "", ...row }: RowProps & { className?: string }) {
  const { t } = useT();
  const { user } = useAuth();
  if (!row.onDraft && !smartActionsVisible(user, row.emailId)) return null;
  return (
    <div role="group" aria-label={t("smartActions.label")} className={className}>
      <SmartActionsPanels key={row.emailId} {...row} />
    </div>
  );
}
