/**
 * Reply drafts that state what nobody told the drafter (HONEST_REPLY_DRAFTS_ENABLED,
 * off by default): "I'm reviewing it now", "받았습니다" for a file that never
 * came, "I'll send it by Thursday". The user reads a draft before it goes out,
 * but such a line is easy to miss and is sent in their name.
 *
 * A fixed scan, no model: it only picks out sentences to have rewritten, so a
 * false hit costs one call and never blocks a draft. What it cannot see (an
 * invented price, a wrong reason) is left to the wording of the prompt.
 */

import { stripQuotedReply } from "../judge/v3/due-refine.js";

export function honestReplyDraftsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HONEST_REPLY_DRAFTS_ENABLED === "true";
}

/** The user has done, is doing or has not yet done something. */
const DEEDS: readonly RegExp[] = [
  /\b(?:i|we)(?:'m| am|'re| are|'ve been| have been)\s+(?:(?:now|currently|already|just|still|actively)\s+)?(?:(?:review|check|read|verify|investigat|work|process|prepar|confirm|arrang|chas)\w*ing\b|looking\b(?!\s+forward)|going\s+(?:through|over)\b)/i,
  /\b(?:i|we)(?:'ve| have|'d| had)(?:n't| not)?\s+(?:(?:now|already|just|also|not|yet)\s+)?(?:review|check|look|read|sent|paid|sign|record|logg|noted|process|complet|finish|open|start|arrang|pass|forward|escalat|ask|contact|raised|been through|gone through|had a chance)\w*/i,
  /\b(?:i|we)\s+(?:(?:just|already)\s+)?(?:reviewed|checked|signed|paid|sent|read|looked)\b/i,
  /(?:확인|검토|조사|처리|준비|파악|점검|진행|논의|살펴)(?:을|를)?\s?(?:하고 있|해 보고 있|보고 있|중(?:이|입|에)|했습|하였습|했으(?!면)|했고|했는데|마쳤|완료)/,
  /(?:접수(?:했|하였|되었|됐)|보냈습|송금했|입금했|결제했|전달했|서명했)/,
  /(?:아직|미처)[^.!?\n]*(?:못했|못하였|않았)/,
  /正在(?:内部)?(?:向|与|和|为您)?[^,。,;;\n]{0,12}(?:核实|确认|核对|查|处理|审阅|跟进|安排|评估|了解|调查|准备)/,
  /(?:已经?|刚刚?)(?:查看|看过|看完|核对|核实|记录|审阅|处理|安排|填写|发货|寄出|付款|支付|联系|签|转告|反馈|通知)/,
];

/** Having something: true for a file listed on the mail. */
const RECEIPT =
  /\b(?:i|we)(?:'ve| have)?\s+(?:(?:now|just|already)\s+)?received\b|(?:받았습|받아 ?보았|수령했)|(?:已经?|刚刚?)收到/i;

/** "once I've checked it": still to come, not claimed. */
const LATER = /\b(?:once|until|after|when|as soon as|before)\s+(?:i|we)(?:'ve| have)\b/gi;

/** Having the sender's own message, or what it says, is true: "I received your email". */
const THE_MESSAGE =
  /(?:received|read)\s+(?:your|the)\s+(?:e-?mail|message|note|request|enquiry|inquiry)|(?:메일|문의|요청|연락|말씀|내용|점)[^.!?\n]{0,6}(?:받았|확인했|확인하였|접수)(?:습니다)?|收到(?:了)?(?:您|你)?的?(?:来信|邮件|消息|反馈|询问|咨询|留言|申请|请求)/gi;

/** The user's own instruction says what they did: "tell them I paid yesterday", "어제 보냈다고 해 줘". */
const USER_DID =
  /\b(?:already|paid|sent|done|got|had|did|read|(?!needed\b|proceed\b|agreed\b)\w{3,}ed|(?:i'm|i am|we're|we are)\s+\w+ing)\b|[았었했렸됐냈갔왔췄]|(?:하고|보고|는)\s?(?:있|중)|了|已|过|正在/i;

const PROMISES: readonly RegExp[] = [
  /\b(?:i|we)(?:'ll| will)\b/i,
  /(?:하|드리|보내|갚|두|가)겠습|(?:할|드릴|보낼|갈)게요/,
  /(?:我|我们)[^。\n]*(?:会|将)|(?:会|将)(?:尽快|及时|在|于)/,
];

const WHEN =
  /\b(?:by|before|within)\s+(?:the\s+)?(?:end|close|\d|mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|today|tomorrow|tonight|noon|next|this|your|then)|\b(?:today|tomorrow|tonight|this (?:week|morning|afternoon|evening)|on (?:mon|tue|wednes|thurs|fri|satur|sun)day)\b|오늘|내일|모레|이번 ?주|다음 ?주|[월화수목금토일]요일|\d+일(?:까지| 전|에)|(?:今天|今晚|明天|后天|本周|下周|这周|(?:周|星期)[一二三四五六日天]|\d+[日号])(?:下午|上午|下班|晚上|之|以)*(?:前|内|会|将|就|给|把|回|寄|发)/i;

/** "whether I can by Friday", "if today is not possible": no promise. */
const OPEN =
  /\b(?:whether|if|can't|cannot|can not|unable|not able|depend)\b|여부|어려|어렵|가능한지|있을지|없을|경우|能否|是否|如果|若|暂时|不能|无法/i;

const FILE_ANNOUNCED = /\b(?:attached|attachment|enclosed)\b|첨부|동봉|附件|附上|随附|随信附/i;
const FILE_NOT_SEEN =
  /\b(?:(?:re-?)?send|attach)\b[^.!?\n]*\bagain\b|\bresend\b|\bre-?attach\b|\b(?:can(?:'t|not)|don't|do not|not able to|unable to)\s+(?:see|find)\b|첨부[^.!?\n]*(?:보이지|없|빠|누락|확인되지)|다시[^.!?\n]*(?:보내|첨부)|(?:没有?|未)(?:能)?(?:看到|找到|见到|发现)|重新(?:发|添加|上传|附)|再发/i;

/** A Gmail message id. Every other source prefixes its own ("outlook:", "naver-imap:"). */
const GMAIL_ID = /^[0-9a-f]+$/i;

/**
 * The file names a reply draft may rely on, or null for "not known". Gmail's
 * list is read from the mail itself, so there an empty one means no file.
 * Outlook and IMAP mail can lack rows (older mail, a failed fetch), so there
 * an empty list proves nothing and a file must not be called missing.
 */
export function knownFileNames(
  gmailId: string,
  attachments: readonly { filename: string }[],
): string[] | null {
  if (attachments.length === 0 && !GMAIL_ID.test(gmailId)) return null;
  return attachments.map((file) => file.filename);
}

export interface KnownForReply {
  /** The sender, as the mail writes it: the reply must not be signed with this name. */
  from?: string;
  subject: string;
  body: string | null;
  /** File names on the mail; null when the caller does not know. */
  attachments: readonly string[] | null;
  /** The user said what to answer: a date in the reply is then theirs. */
  intent?: string;
}

const sentencesOf = (text: string) =>
  text
    .split(/(?<=[.!?。!?])\s+|(?<=[。!?])|\n+/u)
    .map((s) => s.trim())
    .filter(Boolean);

/** As much of a mail as is scanned: the scan must not walk a million letters. */
const OWN_TEXT_MAX = 20_000;
/** "This email and any attachment is confidential": a footer, no file. */
const FOOTER =
  /confidential|privileged|intended (?:only|solely|recipient|for)|\bvirus|disclaimer|기밀|수신인|수신자|바이러스|保密|机密|病毒|收件人/i;

/** The sender's own sentences: no quoted mail, no confidentiality footer. */
function ownSentences(body: string | null): string[] {
  const own = stripQuotedReply((body ?? "").slice(0, OWN_TEXT_MAX));
  return sentencesOf(own).filter((sentence) => !FOOTER.test(sentence));
}

/** Sentences of `draft` that claim a deed, promise a time, or take a missing file as read. Pure. */
export function findUnsupportedClaims(draft: string, known: KnownForReply): string[] {
  const fileHere = (known.attachments?.length ?? 0) > 0;
  // Then a deed in the reply is what they asked to have said.
  const userDid = USER_DID.test(known.intent ?? "");
  const found = sentencesOf(draft.replace(/[\u2018\u2019]/g, "'")).filter((sentence) => {
    const s = sentence.replace(LATER, "").replace(THE_MESSAGE, "");
    if (!userDid && (DEEDS.some((p) => p.test(s)) || (!fileHere && RECEIPT.test(s)))) return true;
    return !known.intent && PROMISES.some((p) => p.test(s)) && WHEN.test(s) && !OPEN.test(s);
  });
  if (missingFile(known) && !FILE_NOT_SEEN.test(draft)) {
    found.push(MISSING_FILE_NOTE);
  }
  if (fileHere) found.push(...sentencesOf(draft).filter((s) => SAID_MISSING.test(s)));
  if (known.from && signedAs(draft, known.from)) found.push(SENDER_SIGNATURE_NOTE);
  const language = missedLanguage(draft, known);
  if (language) found.push(`(the reply is in the wrong language: write it in ${language})`);
  return found;
}

const SCRIPTS: readonly [language: string, letter: RegExp, not?: RegExp][] = [
  ["Korean", /\p{Script=Hangul}/u],
  ["Chinese", /\p{Script=Han}/u, /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
];
/** The mail is in a language when half its letters are; a reply misses it below a fifth. */
const MAIL_SHARE = 0.5;
const REPLY_SHARE = 0.2;

/** The Korean or Chinese the mail is in and the draft is not, unless the user named a language. */
function missedLanguage(draft: string, known: KnownForReply): string | null {
  if (
    /english|korean|chinese|japanese|영어|한국어|중국어|일본어|英[语文]|中文|韩[语文]|日[语文]/i.test(
      known.intent ?? "",
    )
  )
    return null;
  const share = (text: string, letter: RegExp) => {
    const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
    return letters.length === 0
      ? null
      : letters.filter((ch) => letter.test(ch)).length / letters.length;
  };
  const mail = ownSentences(known.body).join(" ");
  for (const [language, letter, not] of SCRIPTS) {
    if ((share(mail, letter) ?? 0) < MAIL_SHARE || not?.test(mail)) continue;
    const got = share(draft, letter);
    return got !== null && got < REPLY_SHARE ? language : null;
  }
  return null;
}

/** The file is on the mail, and the draft says that it is not. */
const SAID_MISSING =
  /\b(?:can(?:'|’)?t|cannot|can not|don(?:'|’)?t|do not|unable to|not able to)\s+(?:see|find|open)\b[^.!?\n]*\b(?:attach\w*|file|document|it)\b|\bno attachment\b|\b(?:didn(?:'|’)?t|did not)\s+come through\b|첨부[^.!?\n]*(?:보이지|없|빠|누락|확인되지|열리지)|(?:没有?|未)(?:能)?(?:看到|找到|见到|收到)[^。\n]*(?:附件|文件)|附件[^。\n]*(?:没有|未能|无法|打不开)/i;

/** The draft ends with the name of the person it is written to. */
function signedAs(draft: string, from: string): boolean {
  const name = from
    .replace(/<[^>]*>/g, "")
    .replace(/["']/g, "")
    .trim();
  const last = draft
    .trim()
    .split(/\n+/)
    .at(-1)
    ?.replace(/(?:드림|올림|敬上|[.,])\s*$/u, "")
    .trim();
  if (!name || !last || !draft.trim().includes("\n")) return false;
  return last === name || last === name.split(/\s+/)[0];
}

export const SENDER_SIGNATURE_NOTE =
  "(the reply is signed with the name of the person it goes to: leave that name out)";

export const MISSING_FILE_NOTE =
  "(the file the email speaks of is not on it, and the reply does not say so: say you cannot see it, do not thank them for it, and ask for it again)";

/** The sender speaks of a file in their own words, not in a quote or a footer, and none is there. */
export function missingFile(known: KnownForReply): boolean {
  if (known.attachments?.length !== 0) return false;
  return [known.subject, ...ownSentences(known.body)].some((said) => FILE_ANNOUNCED.test(said));
}

export function rewriteRequest(
  claims: readonly string[],
  returns = "Return only the email body.",
): string {
  return `These parts of your reply state something you were not told, or get a file, a name or the language wrong:
${claims.map((c) => `- ${c}`).join("\n")}
Write the reply again without them, in the language of the email. Keep everything else and the length. Keep a part only when the facts above say it word for word. ${returns}`;
}

/** The drafter talking about its task instead of writing the reply. */
const ABOUT_THE_TASK =
  /\buser(?:'s|’s)? (?:intent|stated intent)\b|\bthe user, who\b|\bno greeting (?:or|and) (?:no )?sign-?off\b|\bsign-?off is omitted\b|\b(?:can(?:'|’)?t|cannot) sign with a name\b|\bthe (?:reply|email body) (?:should|must) be\b|\bemail is in (?:english|korean|chinese)\b|\bthat(?:'|’)?s a clear (?:yes|no)\b/i;

/** "Sentence: "Yes, …"": the reply itself, wrapped. */
const LABELLED = /^(?:sentence|reply|draft|answer)\s*[:：]\s*["“「](.+?)["”」]/iu;

/** The draft without such paragraphs, or out of its label. Pure. */
export function withoutTaskNotes(draft: string): string {
  const inside = LABELLED.exec(draft.trim())?.[1];
  if (inside) return inside.trim();
  if (!ABOUT_THE_TASK.test(draft)) return draft;
  return draft
    .split(/\n+/)
    .filter((paragraph) => !ABOUT_THE_TASK.test(paragraph))
    .join("\n\n")
    .trim();
}
