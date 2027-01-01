/**
 * The checklist (CHECKLIST_ENABLED): what has to be done, what is being done and
 * what is finished. One item is one Task row; a promise the user confirmed has
 * one item too, and ticking either off settles both. Absent while the flag is off
 * for the user: the routes answer the default 404.
 */

export type ChecklistState = "todo" | "doing" | "done";
export type ChecklistArea = "work" | "personal";

/** A day, and a time on the person's own clock; no time = the whole day. */
export interface ChecklistDue {
  /** "2027-01-05" */
  date: string;
  /** "09:00" */
  time: string | null;
}

export interface ChecklistItem {
  id: string;
  title: string;
  state: ChecklistState;
  area: ChecklistArea;
  due: ChecklistDue | null;
  /** The time has passed, or for a whole day the day has. False once done. */
  overdue: boolean;
  dueToday: boolean;
  /** ISO instant of the notification still to come; null = none. */
  remindAt: string | null;
  /** That notification falls in the quiet hours: "08:00", when it comes instead. */
  quietUntil: string | null;
  doneAt: string | null;
  /** Finished on the person's own today. */
  doneToday: boolean;
  /** The mail it came from, while Klorn still has it. */
  mail: { id: string; subject: string; from: string } | null;
  /** It is a promise read from mail: who it was made to, when known. */
  promise: { to: string | null } | null;
  /** A later sent mail suggests it is finished. A question, never an answer. */
  askDone: boolean;
}

/** A promise Klorn read in a mail; not on the list until the person adds it. */
export interface ChecklistSuggestion {
  /** The Commitment id (PATCH /api/commitments/:id confirms or dismisses it). */
  id: string;
  title: string;
  due: ChecklistDue | null;
  /** The words it was read from. */
  evidence: string | null;
  from: string | null;
  mailId: string | null;
}

/** GET /api/checklist */
export interface ChecklistResponse {
  /** Open ones first, soonest due first; then the finished ones, newest first. */
  items: ChecklistItem[];
  suggestions: ChecklistSuggestion[];
  /** The zone every date and time here is in. */
  timeZone: string;
  /** That zone's today, "2027-01-05". */
  today: string;
}

/** POST /api/checklist */
export interface ChecklistCreateRequest {
  title: string;
  due?: ChecklistDue | null;
  area?: ChecklistArea;
}

/** POST /api/checklist/from-mail */
export interface ChecklistFromMailRequest {
  emailId: string;
  title?: string;
  due?: ChecklistDue | null;
}

/** PATCH /api/checklist/:id */
export interface ChecklistPatchRequest {
  title?: string;
  due?: ChecklistDue | null;
  area?: ChecklistArea;
  state?: ChecklistState;
  /** "Not yet" to askDone. */
  notYet?: true;
}

/** POST /api/checklist/:id/later */
export type ChecklistLater = "hour" | "tomorrow";

export interface ChecklistItemResponse {
  item: ChecklistItem;
  /** from-mail: false when that mail was on the list already. */
  created?: boolean;
}
