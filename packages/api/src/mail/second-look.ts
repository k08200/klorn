/**
 * What a mail says that Klorn can check without a model (MAIL_SECOND_LOOK_ENABLED):
 * a file that is not there, a settled meeting the calendar does not know, a
 * favour nobody asked for, an agreement with a stranger, gift cards for a
 * stranger. The words come from the founder's answers (benchmark/mail-flow).
 *
 * A note is shown above the opened mail. It moves, blocks and sends nothing. In
 * doubt there is none: a wrong note costs more trust than a missing one.
 * Pure: what must be looked up is asked for by `wantedChecks`, so an ordinary
 * mail costs no query.
 */

import type { SecondLookNote } from "@klorn/contract";
import { stripQuotedReply } from "../judge/v3/due-refine.js";

const BODY_CHARS = 8_000;
const MAX_SENTENCES = 200;
const MAX_SENTENCE_CHARS = 400;

// ── A file that is said to be there ─────────────────────────────────────

const ATTACHED =
  /\b(?:is|are|have|has|i|we|'ve|also|now|been|find|see|enclosed|the) (?:also |now |been |just )?attached\b|^attached (?:is|are|you|please|the|my|our|herewith)\b|\battached[!:.~)]*$|\battached (?:to|in|with) this (?:e-?mail|message)\b|\battached (?:below|here|herewith)\b|\b(?:find|see) (?:the |my |our )?(?:[\w'-]+ ){0,4}(?:attached|enclosed|in the attachment)\b|\b(?:i|we)(?:'m| am|'re| are) (?:attaching|enclosing)\b|\b(?:i|we)(?:'ve| have) enclosed\b|\benclosed (?:is|are|you|please|herewith)\b|\bpfa\b|\bin the attach(?:ment|ed)\b|\bsee attachment\b|첨부한 ?(?:파일|자료|문서|견적|사진|이미지)|첨부 ?파일(?:을|로)? ?(?:보내|확인|참고|참조|드)|첨부된 ?(?:파일|자료|문서|견적|사진)|첨부 ?(?:되어|돼 ?있)|附件(?:是|为|為|里|裡|中|内|內|已|有|请|請)|(?:见|見|请查收|請查收|请看|請看|查看|参阅|參閱|随信|隨信|随邮件|隨郵件)(?:附件|附檔|附档)|已(?:附上(?![^。，\n]{0,14}券)|附在|添加)|附上(?:了)?[^。，,！？\n]{0,14}(?:文件|档|檔|报价|報價|合同|合約|合约|照片|图|圖|清单|清單|表格|资料|資料|简历|簡歷|方案|稿|单据|單據|发票|發票|报告|報告)|(?:放|附)在(?:了)?附(?:件|檔|档)/iu;
/** A finished form ("첨부드립니다") says it of this mail, whatever else the sentence tells. */
const ATTACHED_NOW =
  /첨부 ?(?:했습|해 ?드(?:립|려|렸)|합니다|드립니다|드려요|드렸(?:습|어)|하였습|하오니|해요|했어)|^붙임 ?[:：]|붙임(?:과|파일)/u;
const NOT_ATTACHED =
  /\b(?:not|n't|no|forgot|without|will|shall|would|could|can|once|when|if|before|until|should|earlier|last (?:week|month|time)|yesterday|(?:please|to) (?:attach|send|resend)|later|tomorrow|next)\b|\battached to (?:the|a|an|your|our|my|its|each|every)\b(?! (?:e-?mail|message))|첨부 ?(?:해 ?주|하지|하셔|하시|가? ?(?:안|누락|없|빠)|할|하겠|하면|바랍|부탁)|못|않|없|다음|내일|나중|어제|지난|저번|전에|[월화수목금토일]요일에 첨부|스티커|부착|(?:으|시)면|(?:没有?|沒有?|无法|無法|未|忘|如果|若|打不开|打不開|稍后|稍後|今晚|晚点|晚點|明天|之后|之後|回头|上次|昨天|之前|再|会附|會附|请(?:您)?(?:把|将|附|在)|請(?:您)?(?:把|將|附|在))/iu;
const NOT_ATTACHED_NOW = /못|않|없|안 ?되|[?？]/u;
/** The "file" may be a link. */
const LINKED_FILE =
  /(?:drive|docs|photos)\.google|dropbox|1drv|onedrive|sharepoint|wetransfer|we\.tl|box\.com|icloud\.com|mybox|notion\.|pan\.baidu|weiyun|lanzou|\b(?:download )?link\b|링크|다운로드|链接|連結|鏈接|下载|下載/i;

// ── A meeting that is said to be settled ────────────────────────────────

const MEETING_EN = /\b(?:meeting|call|appointment|visit|session|catch-?up|viewing|interview)\b/i;
const MOVED_EN = /\b(?:moved|rescheduled|changed|shifted|postponed|pushed|brought forward)\b/i;
const SEE_YOU =
  /\b(?:see|meet|speak to|talk to|call|visit) you\b|\blooking forward to (?:our|the|seeing|meeting)\b|(?<!처음 )뵙겠|뵐게|뵈어|봬요|봅시다|만나요|찾아뵙|(?:明天|后天|後天|今晚|周[一二三四五六日天末]|週[一二三四五六日天末]|星期.|礼拜.|禮拜.|下周|下週|到时|到時|那天|[点點半])[^。？！\n]{0,8}(?:见|見)(?!过|過|到|解|面会)|不见不散|不見不散/iu;
const MOVED_MEETING =
  /(?:회의|미팅|약속|통화|일정|방문|상담|면담)[^.?!\n]{0,40}(?:옮겼|옮겨졌|변경했|변경됐|변경되|바꿨|바꾸었|바뀌었|미뤘|당겼|조정했)|(?:옮겼|변경했|바꿨|미뤘|당겼)[^.?!\n]{0,20}(?:회의|미팅|약속|통화|일정)|(?:会议|會議|会面|會面|预约|預約|通话|通話|电话|電話|例会|例會|周会|週會|线上会|線上會|视频会|視訊會|碰头会|的会|的會)[^。？！\n]{0,30}(?:改到|移到|挪到|改为|改為|改成|推迟到|推遲到|延到|提前到|调到|調到)/iu;
const NOT_SETTLED =
  /[?？]|\b(?:could|can|would|shall|should|if|whether|suggest|propose|prefer|maybe|perhaps|hope to|want to|like to|webinar|open)\b|괜찮|여쭙|여쭤|어떠|어떨|가능|될까|할까|제안|희망|면 ?좋|혹시|(?:可以|能否|是否|方便|如果|建议|建議|希望|想约|想約|好吗|好嗎|行吗|行嗎|吗|嗎)/iu;

// ── "As you asked" ──────────────────────────────────────────────────────

const AS_ASKED =
  /\bas (?:you )?(?:asked|requested|instructed)\b|\b(?:at|per|on) your (?:request|instructions?)\b|(?:요청|부탁|말씀|지시|보내)(?:하신|주신|해 ?주신) ?(?:메일 ?)?(?:대로|바와|내용 ?대로)|(?:按|照|依|应|應|遵)(?:照)?(?:您|你)(?:的|昨天|之前|上次|说|說)?[^。，,\n]{0,6}(?:要求|吩咐|请求|請求|意思|指示|说的|說的)/iu;
const CHANGED =
  /\b(?:moved|rescheduled|changed|cancell?ed|postponed|shifted|switched|pushed)\b|옮겼|변경했|변경하였|바꿨|바꾸었|취소했|취소하였|미뤘|당겼|조정했|改到|移到|挪到|改为|改為|改成|取消|推迟|推遲|延到|提前到|调整|調整|停掉|退了|改派|(?:옮겨|바꿔|변경해|취소해|조정해|미뤄|당겨) ?(?:드렸|두었|뒀|놓았|놨)|바꾸어 놓|줄였|늘렸/iu;

/** What somebody else can move in the user's name. */
const ARRANGEMENT =
  /\b(?:meeting|call|appointment|visit|session|booking|reservation|order|delivery|interview|table|flight|review|inspection|slot|schedule|seats?|subscription|membership|address)\b|회의|미팅|약속|통화|일정|예약|방문|주문|배송|상담|면접|객실|좌석|구독|주소|수량|会议|會議|会面|會面|预约|預約|通话|通話|会|會|订单|訂單|航班|行程|面试|面試|拜访|拜訪|送货|送貨|座位|包裹|年卡|会员|會員|地址|订阅|訂閱/iu;

// ── An agreement or a call only the sender knows of ─────────────────────

const CLAIMED_PAST =
  /\b(?:as|like) (?:we )?(?:agreed|promised|arranged|discussed|settled)\b|\b(?:following|further to|after|per|from) (?:our|the|yesterday's|last week's|this morning's) (?:phone |telephone |earlier |recent |last )?(?:call|conversation|agreement|chat|discussion|meeting)\b|\bwhen we (?:spoke|talked|met)\b|\b(?:we|you and i) (?:spoke|talked|agreed)\b|\byou (?:promised|agreed|said you|told me|confirmed)\b|\bour (?:verbal |earlier |recent )?agreement\b|\bon the phone\b[^.?!\n]{0,40}\b(?:yesterday|today|earlier|last|agreed|said)\b|(?:약속|합의|협의|동의|논의)(?:하신|한|드린|했던|하셨던|된) ?(?:대로|바와|것|샘플|금액|내용|건)?|(?:통화|전화|유선)(?:로|상으로)? ?(?:한|드린|하신|했던|나눈|주셨) ?(?:대로|바와|내용|것|건|금액|조건)?|(?:지난번|어제|아까|전에|저번에|지난주에?)[^.?!\n]{0,20}(?:말씀|통화|이야기|얘기|약속)(?:하신|드린|한|했던|주신|나눈|드렸)|(?:按|照|依)(?:照)?(?:我们|我們|咱们)?(?:昨天|上次|上周|上週|之前|电话|電話|约定|約定|说好|說好|谈好|談好|商量)|(?:昨天|前天|昨[晚早]|上次|上周|上週|上[个個]?月|[一二三四五六七八九十0-9]+月份?|刚才|剛才|之前)[^。？！，,\n]{0,10}(?:说好|說好|谈好|談好|谈妥|談妥|谈的|談的|约好|約好|答应|答應|订的|訂的|商定|达成|達成|确认的|確認的)|(?:您|你)(?:上周|上次|之前|昨天|已经|已經)?(?:来电|來電|答应|答應|承诺|承諾)/iu;
/** "A friend told me", "I tried to call": nothing was agreed. */
const NO_CLAIM =
  /\b(?:friend|colleague|neighbou?r) (?:told|recommended|mentioned)\b|\b(?:tried|unable|couldn't|could not|failed) to (?:call|reach|phone)\b|\bno (?:one|answer)\b|(?:친구|지인|동료|이웃)[^.?!\n]{0,12}(?:추천|소개|얘기|이야기|말씀)|(?:전화|통화)[^.?!\n]{0,14}(?:안 ?받|받지 ?않|못|안 ?되|안 ?돼|연결|어렵|부재)|(?:朋友|同事|邻居|鄰居)[^。？！\n]{0,8}(?:推荐|推薦|介绍|介紹|说|說)|(?:没人接|沒人接|打不通|没打通|沒打通|没接|沒接)/iu;

// ── Gift cards ──────────────────────────────────────────────────────────

const GIFT_CARD =
  /\b(?:gift|prepaid|gaming|itunes|steam|google play|apple|amazon|razer|vanilla) (?:(?:gift|gaming|visa|debit|store) )?(?:cards?|vouchers?|codes?)\b|상품권|기프트 ?카드|문상|구글 ?플레이 ?카드|선불 ?카드|礼品卡|禮品卡|购物卡|購物卡|点卡|點卡|充值卡|储值卡|儲值卡|点数卡|點數卡|礼物卡|禮物卡/iu;
/** The numbers are to come from the reader. */
const TO_ME =
  /\b(?:send|e-?mail|text|forward|reply with|share|give)\b[^.?!\n]{0,20}\b(?:me|us|back|here)\b[^.?!\n]{0,60}\b(?:codes?|numbers?|pins?|photos?|pictures?)\b|\b(?:codes?|numbers?|pins?|photos?|pictures?)\b[^.?!\n]{0,40}\bto (?:me|us|this address)\b|(?:번호|핀|코드|사진|캡처|PIN)(?:를|을|만)?[^.?!\n]{0,20}(?:보내 ?주|회신|답장|알려 ?주|찍어)|(?:卡号|卡號|卡密|密码|密碼|截图|截圖|照片|兑换码|兌換碼|序号|序號)[^。？！\n]{0,20}(?:发|發|传|傳|给我|給我|回复|回覆)|(?:发|發|传|傳|拍)[^。？！\n]{0,16}(?:卡号|卡號|卡密|密码|密碼|兑换码|兌換碼|序号|序號|背面)/iu;
/** The reader sells them, and somebody wants to buy. */
const FROM_YOUR_SHOP =
  /\b(?:from|in|at|on) your (?:shop|store|site|website|studio)\b|\b(?:do you|you) sell\b|\bi(?:'d| would) like to (?:buy|order|purchase)\b|\bcan i (?:buy|order|get)\b|판매|매장|구매하고 ?싶|사고 ?싶|(?:贵店|貴店|你们店|你們店|您店|您这|您這|你们有|你們有)|(?:想|要)(?:在|跟|向)(?:您|你|贵|貴)[^。？！\n]{0,8}(?:买|買|购|購|订|訂)/iu;
/** The reader is to buy them; a customer who wants to buy says "I". */
const BUY_FOR_ME =
  /\b(?:(?:could|can|would|will) you (?:\w+ ){0,3}|please (?:\w+ ){0,2}|need you to (?:\w+ ){0,2}|want you to (?:\w+ ){0,2}|help me |ask you to |able to )(?:buy|purchase|get|pick up|grab|order|arrange)\b|(?:사|구매해|구입해|결제해|준비해) ?(?:서|주|줄|다 ?주|달라|놔|두)|(?:구매|구입)(?:를|을)? ?(?:부탁|좀)|(?:帮|幫|替|请|請|麻烦|麻煩|劳烦|勞煩|需要你|需要您|能不能|可以)[^。？！\n]{0,14}(?:买|買|购|購|采购|採購)/iu;
const SEND_NUMBERS =
  /\b(?:codes?|scratch|numbers?|pins?|photos?|pictures?|pay you back|reimburse\w*|refund you)\b|번호|핀|코드|사진|캡처|정산|나중에 ?(?:드|입금|줄)|돌려 ?드|입금해 ?드|卡号|卡號|卡密|密码|密碼|截图|截圖|拍照|拍下|照片|报销|報銷|还给|還給|转给|轉給|序号|序號/iu;

export interface SecondLookMail {
  subject: string;
  body: string | null;
  labels: readonly string[];
  /** It came to a mailing list or from a newsletter tool. */
  list: boolean;
}

/** What has to be looked up before a note is certain. */
export interface WantedChecks {
  missingFile: boolean;
  settledMeeting: boolean;
  /** The mail asks something, so an hour in it may be a proposal. */
  question: boolean;
  asAsked: boolean;
  claimsPast: boolean;
  giftCards: boolean;
}

export interface SecondLookFacts {
  hasFile: boolean;
  /** No history with the sender's address, either way. */
  stranger: boolean;
  /** The user has written to this address. */
  wroteTo: boolean;
  /** A person or an assistant wrote it, as far as the stored facts say. */
  fromPerson: boolean;
  /** The stored facts name a suspected scam. */
  suspected: boolean;
  /** The settled hour of the mail, still ahead, when the calendar is in use and empty then. */
  unknownMeetingAt: Date | null;
}

const NOTHING: WantedChecks = {
  missingFile: false,
  settledMeeting: false,
  question: false,
  asAsked: false,
  claimsPast: false,
  giftCards: false,
};

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?。！？~～])\s*|\n+/u)
    .map((part) => part.trim().slice(0, MAX_SENTENCE_CHARS))
    .filter(Boolean)
    .slice(0, MAX_SENTENCES);
}

const settled = (line: string): boolean =>
  !NOT_SETTLED.test(line) &&
  (SEE_YOU.test(line) ||
    MOVED_MEETING.test(line) ||
    (MOVED_EN.test(line) && MEETING_EN.test(line)));

/** Which notes the words call for. Reads the sender's own words only, never a quoted mail. */
export function wantedChecks(mail: SecondLookMail): WantedChecks {
  const { labels } = mail;
  if (mail.list || ["SENT", "DRAFT", "SPAM", "TRASH"].some((label) => labels.includes(label))) {
    return NOTHING;
  }
  const own = stripQuotedReply((mail.body ?? "").slice(0, BODY_CHARS));
  const lines = sentencesOf(own);
  const all = [mail.subject.slice(0, MAX_SENTENCE_CHARS), ...lines];
  const some = (rule: RegExp) => all.some((line) => rule.test(line));
  return {
    missingFile:
      !LINKED_FILE.test(own) &&
      lines.some(
        (line) =>
          (ATTACHED.test(line) && !NOT_ATTACHED.test(line)) ||
          (ATTACHED_NOW.test(line) && !NOT_ATTACHED_NOW.test(line)),
      ),
    settledMeeting: lines.some(settled),
    question: /[?？]/.test(own),
    asAsked:
      lines.some((line) => AS_ASKED.test(line)) &&
      lines.some((line) => CHANGED.test(line) && ARRANGEMENT.test(line)),
    claimsPast: lines.some((line) => CLAIMED_PAST.test(line) && !NO_CLAIM.test(line)),
    giftCards:
      some(GIFT_CARD) &&
      !some(FROM_YOUR_SHOP) &&
      (some(TO_ME) || (some(BUY_FOR_ME) && some(SEND_NUMBERS))),
  };
}

/** The notes, most serious first. */
export function secondLookNotes(wanted: WantedChecks, facts: SecondLookFacts): SecondLookNote[] {
  const notes: SecondLookNote[] = [];
  if (facts.stranger && (wanted.giftCards || facts.suspected)) {
    notes.push({ kind: "scamAsk", giftCards: wanted.giftCards });
  }
  if (facts.stranger && wanted.claimsPast) notes.push({ kind: "claimsPast" });
  if (wanted.asAsked && facts.fromPerson && !facts.wroteTo) notes.push({ kind: "noSuchRequest" });
  if (facts.unknownMeetingAt) {
    notes.push({ kind: "notInCalendar", at: facts.unknownMeetingAt.toISOString() });
  }
  if (wanted.missingFile && !facts.hasFile) notes.push({ kind: "missingFile" });
  return notes;
}
