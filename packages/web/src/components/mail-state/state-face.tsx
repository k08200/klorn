"use client";

import { faceColour } from "../../lib/mail-state";
import { faceLetters } from "../../lib/person-mail";
import { SenderFace } from "../ui/sender-face";

/** Who wrote: the same circle beside a row and above the open mail. */
export function StateFace({ name, emailId }: { name: string; emailId: string }) {
  return (
    <span aria-hidden="true" className="ms-face" style={{ background: faceColour(name) }}>
      <SenderFace emailId={emailId}>{faceLetters(name, true)}</SenderFace>
    </span>
  );
}
