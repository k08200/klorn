/**
 * MAIL_V3 — the Mail redesign's API half (docs/design/redesign-2026-12/mail.md
 * §12 Phase A). OFF by default (repo doctrine). Takes the rollout cohort like
 * the other cohort-aware flags (config.ts `flagMode`): `on` opens it to
 * everyone, `cohort` only to ROLLOUT_COHORT_USER_IDS, anything else to no one.
 * Read per call, so a flip needs no redeploy.
 *
 * What it opens, per user:
 * - A2 the account-label PATCH (`PATCH /api/email/inboxes/label`);
 * - A3 undo send: a default 10 s hold on user-initiated sends, the send-delay
 *   setting, and `POST /api/email/outbox/:id/cancel`;
 * - A4 `GET /api/email?q=` with search operators;
 * - A6 notification Done / Later (`/api/notification-actions`);
 * - A8 suggested replies (`POST /api/email/:id/suggested-replies`).
 * While closed, each route answers the default 404 and the send paths behave
 * exactly as before the flag existed (no hold).
 *
 * A1 (the From account on `/compose`) is a fix, not a feature: it is not gated.
 */

import { featureOpenTo, flagMode } from "../config.js";

export const MAIL_V3_FLAG = "MAIL_V3";
export const MAIL_V3_FLAGS = [MAIL_V3_FLAG] as const;

/** Not off: the MAIL_V3 routes exist for someone (who exactly is mailV3OpenTo). */
export function mailV3Live(): boolean {
  return flagMode(MAIL_V3_FLAG) !== "off";
}

/** Whether MAIL_V3 is open to this user (on, or cohort and the user in it). */
export function mailV3OpenTo(userId: string): boolean {
  return featureOpenTo(userId, MAIL_V3_FLAGS);
}
