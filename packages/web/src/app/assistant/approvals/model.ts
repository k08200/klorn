/**
 * What an approval card says about a pending action (productization plan P7).
 *
 * Pure and import-light so the api vitest suite can pin it. Nothing here
 * returns a tool id or a record id as text: the title is an i18n key from
 * lib/tool-labels, and the "what" is the subject, title or resolved target the
 * server sent — never the raw argument that names a row.
 */

import type { SupportReplyFields } from "@klorn/contract";
import { KNOWN_TOOL_IDS, toolLabelKey } from "../../../lib/tool-labels";

/** One row of GET /api/chat/pending-actions. */
export interface PendingActionItem {
  id: string;
  conversationId: string;
  conversationTitle: string | null;
  status: "PENDING" | "REJECTED" | "EXECUTED" | "FAILED";
  toolName: string;
  /** Stored as JSON; arrives as an object, or as a string on older rows. */
  toolArgs: unknown;
  targetLabel: string | null;
  reasoning: string | null;
  result: string | null;
  createdAt: string;
  /** The version of a prepared mail; sent back when a support reply is approved. */
  draftVersion?: string | null;
  /** A reply to a support desk that the owner sends, edits first or leaves (SUPPORT_REPLY). */
  supportReply?: SupportReplyFields;
}

/** What the card of a support reply needs beside the text itself. */
export interface SupportReplyModel {
  /** To look at before sending; empty when there is nothing to doubt. */
  points: string[];
  /** Who wrote and what for, as the notice said it. */
  notice: string | null;
  /** The text as stored: what an edit starts from. */
  subject: string;
  body: string;
  /** What the owner sees is what is sent: the server refuses another version. */
  draftVersion: string | null;
}

/** A labelled line under the title: who it goes to, when, where. */
export interface ApprovalFact {
  /** i18n key of the label, for the lines a tool's own layout names. */
  labelKey?: string;
  /** The label as text: an argument's name, for a tool with no layout. */
  label?: string;
  /** Shown as written. */
  text?: string;
  /** An instant the card formats in the reader's locale and zone. */
  iso?: string;
}

export interface ApprovalModel {
  id: string;
  /** i18n key of the action's name ("Send email"). */
  titleKey: string;
  /**
   * A retired receipt-undo proposal (`undo_<tool>`): nothing can run it and the
   * server refuses to approve it (410). Undo now runs directly from Activity.
   */
  undo: boolean;
  /** Approving sends mail. A sent mail cannot be taken back. */
  sendsMail: boolean;
  /** The thing acted on: a subject, an event title, a resolved target. */
  subject: string | null;
  facts: ApprovalFact[];
  /** Why Klorn proposes it. */
  why: string | null;
  /** The proposed content itself: the draft body, the event description. */
  preview: string | null;
  createdAt: string;
  support: SupportReplyModel | null;
}

const UNDO_PREFIX = "undo_";
const KNOWN_TOOLS: ReadonlySet<string> = new Set(KNOWN_TOOL_IDS);
const MAIL_SENDING_TOOLS: ReadonlySet<string> = new Set(["send_email", "reply_to_email"]);

const FACT = {
  to: "assistantHub.approvals.fact.to",
  when: "assistantHub.approvals.fact.when",
  where: "assistantHub.approvals.fact.where",
  email: "assistantHub.approvals.fact.email",
} as const;

type Args = ReadonlyMap<string, unknown>;

/** Arguments as a Map, so a key such as "constructor" finds nothing inherited. */
function parseArgs(raw: unknown): Args {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return new Map();
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return new Map();
  return new Map(Object.entries(value));
}

function pick(args: Args, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = args.get(key);
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

const REASONING_LABELS = ["Situation", "Judgment", "Proposal"] as const;
type ReasoningLabel = (typeof REASONING_LABELS)[number];

function readSection(reasoning: string, label: ReasoningLabel): string | null {
  const others = REASONING_LABELS.filter((item) => item !== label).join("|");
  const match = reasoning.match(
    new RegExp(
      `(?:📋|💡|✅)?\\s*${label}\\s*[:：]\\s*([\\s\\S]*?)(?=(?:📋|💡|✅)?\\s*(?:${others})\\s*[:：]|$)`,
    ),
  );
  return match?.[1]?.trim() || null;
}

/**
 * The one paragraph of "why". The agent writes Situation / Judgment / Proposal;
 * the judgment is the reason, the situation a weaker stand-in. Unlabelled text
 * is shown whole.
 */
export function splitReasoning(reasoning: string | null): string | null {
  const text = reasoning?.trim();
  if (!text) return null;
  return readSection(text, "Judgment") || readSection(text, "Situation") || text;
}

interface Content {
  subject: string | null;
  facts: ApprovalFact[];
  preview: string | null;
}

const NO_CONTENT: Content = { subject: null, facts: [], preview: null };

function mailContent(args: Args): Content {
  const to = pick(args, "to", "recipient");
  return {
    subject: pick(args, "subject"),
    facts: to ? [{ labelKey: FACT.to, text: to }] : [],
    preview: pick(args, "body", "message"),
  };
}

function whenFact(start: string): ApprovalFact {
  const valid = Number.isFinite(new Date(start).getTime());
  return valid ? { labelKey: FACT.when, iso: start } : { labelKey: FACT.when, text: start };
}

function eventContent(args: Args): Content {
  const start = pick(args, "start_time", "startTime");
  const where = pick(args, "location");
  return {
    subject: pick(args, "summary", "title"),
    facts: [
      ...(start ? [whenFact(start)] : []),
      ...(where ? [{ labelKey: FACT.where, text: where }] : []),
    ],
    preview: pick(args, "description"),
  };
}

function titledContent(args: Args): Content {
  return { subject: pick(args, "title"), facts: [], preview: pick(args, "content", "description") };
}

function contactContent(args: Args): Content {
  const email = pick(args, "email");
  return {
    subject: pick(args, "name"),
    facts: email ? [{ labelKey: FACT.email, text: email }] : [],
    preview: null,
  };
}

const MAX_ARGUMENT_LINES = 8;
const MAX_LABEL_CHARS = 40;
const MAX_VALUE_CHARS = 200;
const RECORD_ID_KEY = /(^id$|_id$|Id$)/;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** "folder_name" / "folderName" -> "Folder name". */
function argumentLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return clip(words.charAt(0).toUpperCase() + words.slice(1), MAX_LABEL_CHARS);
}

const isPlain = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** A value as one line of text, or null when it has no plain reading (an object, an empty string). */
function argumentText(value: unknown): string | null {
  const parts = (Array.isArray(value) ? value : [value])
    .filter(isPlain)
    .map((part) => String(part).replace(/\s+/g, " ").trim());
  const text = parts.filter(Boolean).join(", ");
  return text ? clip(text, MAX_VALUE_CHARS) : null;
}

/**
 * A tool with no layout of its own still says what it would do: its arguments
 * as labelled lines of plain text — never a JSON dump, never nested data, and
 * capped in count and length. A tool Klorn has a name for leaves out record
 * ids (the resolved target says what they point at); a tool it has no name for
 * shows them, because there the arguments are all the reader has.
 */
function argumentFacts(args: Args, withIds: boolean): ApprovalFact[] {
  return [...args.entries()]
    .filter(([key]) => withIds || !RECORD_ID_KEY.test(key))
    .flatMap(([key, value]): ApprovalFact[] => {
      const text = argumentText(value);
      const label = argumentLabel(key);
      return text && label ? [{ label, text }] : [];
    })
    .slice(0, MAX_ARGUMENT_LINES);
}

export const UNKNOWN_APPROVAL_TITLE_KEY = "assistantHub.approvals.unknownTitle";

/** How each tool's arguments read as a card. A tool not listed lists its arguments. */
const CONTENT_BY_TOOL: ReadonlyMap<string, (args: Args) => Content> = new Map([
  ["send_email", mailContent],
  ["reply_to_email", mailContent],
  ["draft_reply", mailContent],
  ["create_event", eventContent],
  ["schedule_meeting", eventContent],
  ["create_note", titledContent],
  ["create_task", titledContent],
  ["create_contact", contactContent],
  ["update_contact", contactContent],
]);

function supportModel(action: PendingActionItem, args: Args): SupportReplyModel | null {
  if (!action.supportReply || action.toolName !== "send_email") return null;
  const raw = (key: string) => {
    const value = args.get(key);
    return typeof value === "string" ? value : "";
  };
  const { points } = action.supportReply;
  return {
    points: Array.isArray(points) ? points.filter((p) => typeof p === "string" && p !== "") : [],
    notice: action.reasoning?.trim() || null,
    subject: raw("subject"),
    body: raw("body"),
    draftVersion: action.draftVersion ?? null,
  };
}

/** The mail a prepared reply answers. */
export function approvalMailId(action: PendingActionItem | undefined): string | null {
  const id = action && parseArgs(action.toolArgs).get("in_reply_to_email_id");
  return typeof id === "string" && id !== "" ? id : null;
}

/** The PATCH body of an edited support reply: only what changed. The address is not the owner's to change. */
export function supportReplyPatch(
  model: Pick<SupportReplyModel, "subject" | "body">,
  edited: { subject: string; body: string },
): { subject?: string; body?: string } {
  const subject = edited.subject.trim();
  return {
    ...(subject !== model.subject ? { subject } : {}),
    ...(edited.body !== model.body ? { body: edited.body } : {}),
  };
}

export function approvalModel(action: PendingActionItem): ApprovalModel {
  const raw = action.toolName || "";
  const undo = raw.startsWith(UNDO_PREFIX);
  const tool = undo ? raw.slice(UNDO_PREFIX.length) : raw;
  const known = KNOWN_TOOLS.has(tool);
  const args = parseArgs(action.toolArgs);
  const content = CONTENT_BY_TOOL.get(tool)?.(args) ?? {
    ...NO_CONTENT,
    facts: argumentFacts(args, !known),
  };
  const support = supportModel(action, args);
  return {
    id: action.id,
    titleKey: known ? toolLabelKey(tool) : UNKNOWN_APPROVAL_TITLE_KEY,
    undo,
    sendsMail: !undo && MAIL_SENDING_TOOLS.has(tool),
    subject:
      content.subject || action.targetLabel?.trim() || action.conversationTitle?.trim() || null,
    facts: content.facts,
    // The card of a support reply says it in its own place.
    why: support ? null : splitReasoning(action.reasoning),
    preview: content.preview,
    createdAt: action.createdAt,
    support,
  };
}

/** No key sends mail: an approval that does is left to its own button. */
export const approveKeyWorks = (model: Pick<ApprovalModel, "sendsMail">): boolean =>
  !model.sendsMail;

/**
 * The card j / k lands on. Nothing is selected until the first press, and the
 * ends stop rather than wrap, so holding a key never loops past the list.
 */
export function nextSelection(
  ids: readonly string[],
  current: string | null,
  step: 1 | -1,
): string | null {
  if (ids.length === 0) return null;
  const index = current === null ? -1 : ids.indexOf(current);
  if (index === -1) return step === 1 ? ids[0] : ids[ids.length - 1];
  return ids[Math.min(ids.length - 1, Math.max(0, index + step))];
}
