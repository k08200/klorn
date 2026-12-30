/**
 * The mail action registry (redesign 2026-12, mail.md §12 W5, MD-8;
 * platform-design-system.md §5 / §6.2): ONE place that says what each mail
 * action is — its id, its label, its keyboard shortcut, which surfaces offer
 * it, and when it is available. The keyboard, the row's hover buttons, the
 * reader toolbar, the right-click menu and the command palette all read it,
 * so a key shown in a menu is the key that works, and every surface lists the
 * same actions in the same order.
 *
 * Shortcuts are not restated here: an action names its HOTKEYS entry
 * (lib/hotkeys.ts) and the key comes from that table, which is what the
 * keydown dispatcher matches. The keys are in table notation ("mod+f", "#");
 * `Kbd` / `hotkeyCaps` draw them per OS (⌘ on a Mac, Ctrl elsewhere) from
 * `usePlatform()`.
 *
 * Pure: no React, no DOM, no i18n at import. Pinned by the api vitest suite
 * (packages/api/src/__tests__/web-mail-actions.test.ts).
 */

import { HOTKEYS, type HotkeyDef, LANE_HOTKEY_ORDER, laneHotkeyId } from "../hotkeys";

/** Where an action can appear. Keyboard availability is the HOTKEYS table's own. */
export type ActionSurface = "row" | "toolbar" | "context" | "palette";

/**
 * Context-menu order (platform §5): Open · Reply · Forward · Done · Later ▸ · Move to
 * lane ▸ · Mark unread · Copy link · Ask about this · ─ · Clean up (delete and
 * spam last, destructive). The section is the group the action renders in.
 */
export type ActionSection = "open" | "triage" | "later" | "lane" | "more" | "assistant" | "cleanup";

export type MailActionId =
  | "open"
  | "reply"
  | "forward"
  | "done"
  | "later"
  | "moveLane"
  | "toggleRead"
  | "copyLink"
  | "askAbout"
  | "delete"
  | "spam";

export interface MailActionDef {
  id: MailActionId;
  /** i18n key of the action's name (menus, tooltips, the palette). */
  labelKey: string;
  /** The HOTKEYS entry that carries the shortcut, when the action has one. */
  hotkeyId?: string;
  section: ActionSection;
  surfaces: readonly ActionSurface[];
  /** Drawn in danger ink and listed last (delete, spam). */
  destructive?: true;
  /** Acts on every selected mail when several are selected (right-click on a selection). */
  multi?: true;
}

export const MAIL_ACTIONS: readonly MailActionDef[] = [
  {
    id: "open",
    labelKey: "mailV3.action.open",
    hotkeyId: "mail.open",
    section: "open",
    surfaces: ["context"],
  },
  {
    id: "reply",
    labelKey: "keys.reply",
    hotkeyId: "mail.reply",
    section: "open",
    surfaces: ["context", "palette"],
  },
  {
    id: "forward",
    labelKey: "keys.forward",
    hotkeyId: "mail.forward",
    section: "open",
    surfaces: ["context", "palette"],
  },
  {
    id: "done",
    labelKey: "mailV2.reader.done",
    hotkeyId: "mail.done",
    section: "triage",
    surfaces: ["row", "toolbar", "context", "palette"],
    multi: true,
  },
  {
    id: "later",
    labelKey: "mailV2.reader.later",
    hotkeyId: "mail.later",
    section: "later",
    surfaces: ["row", "toolbar", "context", "palette"],
    multi: true,
  },
  {
    id: "moveLane",
    labelKey: "mailV2.reader.moveTo",
    section: "lane",
    surfaces: ["row", "context"],
    multi: true,
  },
  {
    id: "toggleRead",
    labelKey: "keys.toggleRead",
    hotkeyId: "mail.toggleRead",
    section: "more",
    surfaces: ["row", "context", "palette"],
    multi: true,
  },
  {
    id: "copyLink",
    labelKey: "mailV3.action.copyLink",
    section: "more",
    surfaces: ["context"],
  },
  {
    id: "askAbout",
    labelKey: "keys.askAbout",
    hotkeyId: "assistant.askAbout",
    section: "assistant",
    surfaces: ["context", "palette"],
    multi: true,
  },
  {
    id: "delete",
    labelKey: "keys.delete",
    hotkeyId: "mail.delete",
    section: "cleanup",
    surfaces: ["context", "palette"],
    destructive: true,
    multi: true,
  },
  {
    id: "spam",
    labelKey: "keys.spam",
    hotkeyId: "mail.spam",
    section: "cleanup",
    surfaces: ["context", "palette"],
    destructive: true,
    multi: true,
  },
];

export const ACTION_SECTION_ORDER: readonly ActionSection[] = [
  "open",
  "triage",
  "later",
  "lane",
  "more",
  "assistant",
  "cleanup",
];

const byId = new Map(MAIL_ACTIONS.map((def) => [def.id, def]));

export function mailAction(id: MailActionId): MailActionDef {
  const def = byId.get(id);
  if (!def) throw new Error(`unknown mail action ${id}`);
  return def;
}

/**
 * The action's shortcut in HOTKEYS notation — the FIRST key of its table
 * entry, which is the one menus and tooltips show — or undefined when it has
 * none. Read from the table, never restated.
 */
export function actionShortcut(
  id: MailActionId,
  defs: readonly HotkeyDef[] = HOTKEYS,
): string | undefined {
  const hotkeyId = byId.get(id)?.hotkeyId;
  if (!hotkeyId) return undefined;
  return defs.find((def) => def.id === hotkeyId)?.keys[0];
}

/** The key that moves a mail to `lane` (1–5), from the same table. */
export function laneShortcut(
  lane: (typeof LANE_HOTKEY_ORDER)[number],
  defs: readonly HotkeyDef[] = HOTKEYS,
): string | undefined {
  return defs.find((def) => def.id === laneHotkeyId(lane))?.keys[0];
}

/** What a mail needs to say for its actions to be decided. */
export interface ActionMail {
  id: string;
  tier: string | null;
  isRead: boolean;
}

/** Everything outside the mail that decides availability. */
export interface ActionAvailability {
  /** Demo data, or no handler: nothing may be changed. */
  readOnly: boolean;
  /** An action is running. */
  busy: boolean;
  /** MAIL_CLEANUP: Delete exists. */
  cleanup: boolean;
  /** MAIL_CLEANUP + spam actions: Report spam exists. */
  spam: boolean;
  /** The Assistant panel can take a context (SHELL_V3 shell + CHAT_PANEL_V2). */
  ask: boolean;
  /** The reader's mail can be forwarded (the server's `canForward`); absent elsewhere. */
  forward?: boolean;
}

export type ActionState =
  /** Not offered at all here (its flag is off, or it makes no sense). */
  | { kind: "hidden" }
  /** Offered but unavailable; the reason (an i18n key) is shown instead. */
  | { kind: "disabled"; reasonKey: string }
  | { kind: "enabled" };

const HIDDEN: ActionState = { kind: "hidden" };
const ENABLED: ActionState = { kind: "enabled" };
const disabled = (reasonKey: string): ActionState => ({ kind: "disabled", reasonKey });

/**
 * Whether an action is offered for these mails, and whether it can run.
 * `mails` is the target: the row right-clicked, or the whole selection when
 * the click landed on a selected row. Actions without `multi` are hidden for
 * a multi-mail target (Reply to three mails is not a thing).
 */
export function actionState(
  id: MailActionId,
  mails: readonly ActionMail[],
  avail: ActionAvailability,
): ActionState {
  const def = byId.get(id);
  if (!def || mails.length === 0) return HIDDEN;
  if (mails.length > 1 && !def.multi) return HIDDEN;
  switch (id) {
    case "open":
    case "copyLink":
      return ENABLED;
    case "askAbout":
      return avail.ask ? ENABLED : HIDDEN;
    case "forward":
      if (!avail.forward) return HIDDEN;
      break;
    case "delete":
      if (!avail.cleanup) return HIDDEN;
      break;
    case "spam":
      if (!avail.spam) return HIDDEN;
      break;
    case "moveLane":
      if (mails.every((mail) => mail.tier === null)) {
        return avail.readOnly
          ? disabled("keys.reason.demo")
          : disabled("keys.reason.notClassified");
      }
      break;
    default:
      break;
  }
  if (avail.readOnly) return disabled("keys.reason.demo");
  if (avail.busy) return disabled("keys.reason.busy");
  return ENABLED;
}

/** The actions a surface offers for a target, in registry (= menu) order. */
export function actionsFor(
  surface: ActionSurface,
  mails: readonly ActionMail[],
  avail: ActionAvailability,
): Array<{ def: MailActionDef; state: Exclude<ActionState, { kind: "hidden" }> }> {
  return MAIL_ACTIONS.flatMap((def) => {
    if (!def.surfaces.includes(surface)) return [];
    const state = actionState(def.id, mails, avail);
    return state.kind === "hidden" ? [] : [{ def, state }];
  });
}

/**
 * A tooltip that names the key: "Done (E)", "Delete (#)". The caps are the
 * OS's (⌘ / Ctrl). `caps` is lib/hotkeys `hotkeyCaps`, passed in to keep this
 * file free of platform reads.
 */
export function actionTitle(
  label: string,
  shortcut: string | undefined,
  caps: (keys: string) => string[],
): string {
  if (!shortcut) return label;
  return `${label} (${caps(shortcut).join("+")})`;
}

/** The lanes a mail can be moved to (all five, in display order; the current one is checked). */
export const MOVE_LANES = LANE_HOTKEY_ORDER;
