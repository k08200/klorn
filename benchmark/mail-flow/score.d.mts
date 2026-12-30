export interface MailFlowCase {
  id: string;
  lang: string;
  now: string;
  owner: string;
  settings: string;
  calendar: string;
  history: string;
  mail: {
    from: string;
    senderCheck: string;
    automaticHeaders: boolean;
    subject: string;
    body: string;
  };
  gold: { road: string; answers: Record<string, string>; ring: boolean };
}
export declare function loadCases(set?: number): MailFlowCase[];
export declare function questionsText(): string;
export declare function score(
  cases: MailFlowCase[],
  given: { id: string; road?: string; answers: Record<string, string>; ring: boolean }[],
): Record<string, unknown>;
