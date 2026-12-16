"use client";

/**
 * Drag mail rows onto a lane (MAIL_V3, mail.md §12 W6; platform §5). The row
 * side: `rowDragProps(email)` makes a row a drag source that carries its id —
 * or the whole selection when the grabbed row is selected — under the Klorn
 * mail type (lib/actions/mail-drag.ts). The lane side lives in the lane
 * switcher (components/mail/lane-switcher.tsx, `onDropMail`).
 *
 * Mouse and pen only: on a touch screen the row's swipe and its action sheet
 * stay the gestures, and HTML drag would fight the scroll. Every drop has a
 * keyboard and single-pointer equivalent (Lane ▾, the context menu's "Move to
 * lane", 1–5), as WCAG 2.5.7 asks.
 */

import type { EmailListItem } from "@klorn/contract";
import type { DragEvent } from "react";
import { dragIds, encodeMailDrag, MAIL_DRAG_TYPE } from "../../../lib/actions/mail-drag";

export interface RowDragProps {
  draggable: boolean;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
}

export function useRowDrag(options: {
  enabled: boolean;
  emails: readonly EmailListItem[];
  pickedIds: ReadonlySet<string>;
}): ((email: EmailListItem) => RowDragProps) | null {
  const { enabled, emails, pickedIds } = options;
  if (!enabled) return null;
  return (email) => ({
    draggable: true,
    onDragStart: (event) => {
      const ids = dragIds(
        email.id,
        pickedIds,
        emails.map((row) => row.id),
      );
      event.dataTransfer.setData(MAIL_DRAG_TYPE, encodeMailDrag(ids));
      event.dataTransfer.effectAllowed = "move";
    },
  });
}
