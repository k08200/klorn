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
export declare function stateOf(result: string | null): string | null;
export declare function comesBackAt(input: {
  sentAt: string;
  deadline?: string | null;
  urgent?: boolean;
}): Date;
