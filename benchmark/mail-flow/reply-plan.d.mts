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
  x: { mail: NewMail; mails: ThreadMail[]; now: string; owner: string },
): string[];
export declare function render(
  plan: Record<string, unknown>,
  x: { mail: NewMail; mails: ThreadMail[]; lang: string; owner: string },
): string;
