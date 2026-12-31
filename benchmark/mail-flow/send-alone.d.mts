export declare function stopReasons(x: {
  reply: string;
  mail: { from: string; senderCheck: string; subject: string; body: string };
  matter: string | null;
  facts: string;
  history?: string;
  approval?: boolean;
  otherMatters?: string[];
}): string[];
export declare function mayAnswerAlone(
  votes: { state: string | null; send: string | null; situation: number | null }[],
  mail: { senderCheck: string; automaticHeaders: boolean },
): boolean;
export declare function signedByAi(reply: string, lang: string, owner: string | null): string;
