/**
 * @klorn/contract — the API wire contract, shared by the server
 * (packages/api) and its clients (packages/web, and eventually the native
 * apps' codegen). Types only: this package ships no runtime code and has no
 * build step (`exports` points straight at the .ts source), so consumers
 * MUST use `import type` — a value import would fail at runtime.
 *
 * Why it exists: clients used to hand-mirror server response types with
 * "keep in sync" comments. A drifting mirror compiles fine and breaks at
 * runtime; a shared type makes the compiler catch server/client contract
 * drift in the same commit that introduces it.
 */

export type * from "./answer-choices.js";
export type * from "./api-keys.js";
export type * from "./approvals.js";
export type * from "./attention-v3.js";
export type * from "./auth-providers.js";
export type * from "./briefing.js";
export type * from "./calendar.js";
export type * from "./chat.js";
export type * from "./checklist.js";
export type * from "./connected-apps.js";
export type * from "./coupons.js";
export type * from "./customer-replies.js";
export type * from "./drive.js";
export type * from "./due-soon.js";
export type * from "./email.js";
export type * from "./email-rules.js";
export type * from "./firewall.js";
export type * from "./inbox-summary.js";
export type * from "./kept-bills.js";
export type * from "./lane-beside.js";
export type * from "./mail-notes.js";
export type * from "./mail-state.js";
export type * from "./meeting-prep.js";
export type * from "./mobile-update.js";
export type * from "./needs-you.js";
export type * from "./notification-center.js";
export type * from "./orgs.js";
export type * from "./profile-photo.js";
export type * from "./provider-failure.js";
export type * from "./providers.js";
export type * from "./push.js";
export type * from "./receipt.js";
export type * from "./reply-needed.js";
export type * from "./reply-options.js";
export type * from "./rules-dsl.js";
export type * from "./smart-actions.js";
export type * from "./teams.js";
