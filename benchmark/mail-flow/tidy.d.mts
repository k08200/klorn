import type { NewMail, ThreadMail } from "./reply-plan.d.mts";
export declare function tidyText(text: string): string;
export declare function tidy<M extends NewMail, T extends ThreadMail>(x: {
  mail: M;
  mails: T[];
}): { mail: M; mails: T[] };
