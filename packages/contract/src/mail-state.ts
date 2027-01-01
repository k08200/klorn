/**
 * The four states of a matter (FOUR_STATES_ENABLED). Every mail belongs to one matter, a
 * matter is one conversation of one mail account (joined with another only by the same order
 * or case number from a checked sender), and a mail shows the state of its matter.
 *
 * Not a lane: `tier` stays inside, for alerts and the calendar, and is not shown to anybody
 * who has the states.
 */
export type MailState = "mine" | "waiting" | "see" | "done";

/**
 * What a screen can show beside the four, each as a small group of its own and in none of the
 * four numbers. `unsorted`: Klorn has not read it yet (never shown as `see`). `later`: put off
 * by the user until a day.
 */
export type ShownMailState = MailState | "later" | "unsorted";

/** Who decided the state: the AI's reading, a rule, a reply that went out, or the user by hand. */
export type MailStateSource = "model" | "rule" | "reply" | "user";

/** On a mail row and on the open mail. */
export interface MailStateInfo {
  state: ShownMailState;
  /** One line in the reader's language; null when there is nothing to say. */
  why: string | null;
  /**
   * Words of the mail itself that say so; when the state is `mine` only because the mail
   * could not be decided, the sentence in doubt. Null when none is stored.
   */
  quote: string | null;
  /** The last day the mail names for the owner's part (ISO); only on `mine`. */
  dueAt: string | null;
  /** False when the mail's words give no hour for `dueAt`: show the day alone. */
  dueTimeKnown?: false;
  /** `done` because the time for it has run out. */
  missed: boolean;
  /** `see` with a warning: the sender is not who they say, or that is in doubt. */
  caution: boolean;
  source: MailStateSource;
  /**
   * Klorn could not decide and asks the owner once. The answer is an ordinary move, `mine`
   * included, and teaches where the next one like it belongs.
   */
  ask?: true;
  /** Placed here by the user's earlier moves: `POST /api/email/:id/state/not-this` ends that. */
  learned?: true;
  /** Mail of which a list shows one line for all: adverts, and parcels on their way. */
  pile?: "ads" | "parcels";
  /** How many mails the matter holds. */
  mails: number;
}

/** A mail the user wrote first and nobody has answered: it waits, though no mail came in. */
export interface SentMatter {
  /** "sent:" and the gmailId: what `POST /api/email/:id/state` takes for it. */
  id: string;
  gmailId: string;
  to: string;
  subject: string;
  /** ISO. */
  sentAt: string;
  /** "primary" or a linked inbox id. */
  inbox: string;
  mailState: MailStateInfo;
}

/** One thing the user's own moves taught, as Settings lists it. */
export interface LearnedThing {
  address: string;
  /** With `address`, what `POST /api/email/states/learned/forget` and `/restore` take. */
  kind: string;
  /** What kind of mail it is about, in the reader's language. */
  about: string | null;
  /** Where such mail now goes. */
  state: MailState;
  /** ISO. */
  at: string;
}

/** `GET /api/email/states/learned` */
export interface LearnedThingsResponse {
  things: LearnedThing[];
}

/** What a list and a search can be asked for: one state, or `all` mail whatever its state. */
export type MailStateView = ShownMailState | "all";

/** Matters per state, each counted once. `mine` is the one number every screen shows. */
export type MailStateCounts = Record<ShownMailState, number>;

/** `GET /api/email/states?inbox=` */
export interface MailStateCountsResponse {
  counts: MailStateCounts;
  /** Another value when something in these lists changed: only then read a list again. */
  version: string;
}

/** `POST /api/email/:id/state` with `{ state }`: moves the whole matter. */
export interface MailStateMoveResponse {
  ok: true;
  info: MailStateInfo;
  /** For `POST /api/email/:id/state/undo`; null when nothing changed. */
  undoToken: string | null;
}
