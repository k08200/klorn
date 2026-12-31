export interface ThreadMail {
  id: string;
  at: string;
  dir: "out" | "in" | "other";
  from: string;
  text: string;
}
export interface NewMail {
  from: string;
  senderCheck: string;
  automaticHeaders: boolean;
  subject: string;
  body: string;
}
export declare function unwrap(x: unknown): Record<string, unknown> | null;
export declare function keepBefore(x: { mail: NewMail; mails: ThreadMail[] }): string[];
export declare function keepAfter(
  plan: Record<string, unknown>,
  second: Record<string, unknown>,
  x: { mail: NewMail; mails: ThreadMail[]; now: string; owner: string; calendar?: unknown },
): string[];
export declare function render(
  plan: Record<string, unknown>,
  x: {
    mail: NewMail;
    mails: ThreadMail[];
    lang: string;
    owner: string;
    calendar?: unknown;
    byOwner?: boolean;
  },
): string;
export declare function choiceText(plan: Record<string, unknown>, calendar: unknown): string;
export declare function keepChoice(
  plan: Record<string, unknown>,
  check: Record<string, unknown> | null,
  x: { calendar?: unknown; owner?: string; mail?: NewMail; mails?: ThreadMail[] },
): string[];
export declare function holdsPersonal(text: string): boolean;
export declare function sentNotice(
  plan: { kind: string } | null,
  ctx: { mail: { from: string }; lang: string },
): { state: "done" | "waiting"; text: string } | null;
export declare function noticeFor(
  plan: Record<string, unknown> | null,
  why: string[],
  x: { mail: NewMail; lang: string; now?: string; calendar?: unknown },
): string | null;
/** Every field that the format wants as a list is a list, or was left out. */
export declare function listsHold(
  answer: Record<string, unknown>,
  properties: Record<string, unknown>,
): boolean;
export declare const DRAFT_ACTIONS: string[];
export declare function liesReady(why: string[]): boolean;
/** Lines for the owner beside a question about an appointment: the calendar entry, and a condition. */
export declare function besideAppointment(
  plan: Record<string, unknown> | null,
  x: { mail: NewMail; lang: string; now: string; calendar?: unknown },
): string[];
export declare function lookAt(
  plan: Record<string, unknown>,
  why: string[],
  lang: string,
): string[] | null;
