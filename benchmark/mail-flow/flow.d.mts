export type YesNo = "yes" | "no";
export declare const FLOW: Record<
  string,
  { questions: [id: string, text: string, leaves: YesNo, result: string][]; end: string }
>;
export declare const ROADS: string[];
export declare function walk(
  road: string,
  answers: Record<string, string>,
): { result: string | null; asked: string[]; unanswered: string | null };
export declare function holdsRecord(mail: { subject: string; body: string }): boolean;
export declare function decide(
  given: { road?: string; answers?: Record<string, string>; ring?: boolean } | undefined,
  mail: { senderCheck: string; subject: string; body: string },
): { result: string | null; asked: string[]; unanswered: string | null; ring: boolean };
export declare function stateOf(result: string | null): string | null;
export declare function comesBackAt(input: {
  sentAt: string;
  deadline?: string | null;
  urgent?: boolean;
  promised?: boolean;
}): Date;
