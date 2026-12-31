export interface DetailCase {
  id: string;
  situation: number;
  variant: string;
  lang: string;
  now: string;
  owner: string;
  settings: string;
  calendar: string;
  history: string;
  openMatters: { id: string; state: string; text: string }[];
  mail: {
    from: string;
    senderCheck: string;
    automaticHeaders: boolean;
    subject: string;
    body: string;
  };
  gold: { state: string; send: string; ring: boolean; matter: string | null; why: string };
  reply?: { must: string[]; mustNot: string[] };
}
export declare function loadDetailCases(set?: number): DetailCase[];
export declare function settle(
  given: Record<string, unknown>,
  mail: DetailCase["mail"],
): { state: string | null; send: string | null; ring: boolean; matter: string | null; situation: number | null };
export declare function scoreDetail(
  cases: DetailCase[],
  given: { id: string }[],
): Record<string, unknown>;
