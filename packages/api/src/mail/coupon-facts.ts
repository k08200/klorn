/**
 * Whether a mail hands its reader a coupon, credit or gift of their own, and
 * which: the value, the code to copy and the last day. Fixed rules on the mail's
 * own words, no model call.
 *
 * Shops rarely say "coupon": they write "a treat on us", "one free drink",
 * "1회 무료 이용권", "送您一张30元生日券". So no single word decides. A sentence that
 * names something of value is weighed by what stands around it: that it was put in
 * the reader's hands, why it is theirs (a birthday, an apology, a finished order), a
 * code, how it is used and until when. Mail about somebody else's coupon, one
 * already spent, a draw, a sale for everybody or a promise for later is set aside
 * first. A doubt means no: a missed coupon is still in the mail, a newsletter's
 * "20% off" on Home would be noise.
 *
 * A code alone makes no coupon: something must be handed over, or a coupon or a worth
 * named, and the code must belong to it. One that lets somebody in or proves who they
 * are (access-code.ts) belongs to none.
 */

import { isClearMarketing } from "../judge/keyword-policy.js";
import { stripQuotedReply } from "../judge/v3/due-refine.js";
import { type CodePurpose, isAboutAccess, purposeOf } from "./access-code.js";
import { lastDayIn } from "./day-text.js";
import { simplified } from "./han-text.js";
import { MONEY, type Money, readMoney } from "./money-text.js";
import { isVerificationSubject } from "./verification-code.js";

export type CouponKind = "coupon" | "credit" | "gift";

export interface CouponFacts {
  kind: CouponKind;
  percent: number | null;
  value: Money | null;
  code: string | null;
  /** YYYY-MM-DD, the last day it can be used; null when the mail names none. */
  lastDay: string | null;
}

export interface CouponMail {
  subject: string;
  body: string | null;
  labels: readonly string[];
  /** It came with a List-Unsubscribe header. */
  list: boolean;
  /** The local day it arrived, YYYY-MM-DD. */
  receivedDay: string;
}

const BODY_CHARS = 8_000;
/** An ordinary mail has far fewer; it bounds what a hostile one costs. */
const MAX_SENTENCES = 300;
const MAX_SENTENCE_CHARS = 600;
/** More lines naming something of value than one person is ever given: a flyer. */
const MAX_OFFERS = 14;
/** More of what is written like a code: a list, not one person's coupon. */
const MAX_CODES = 40;
/** Sentences on each side of the offer that may speak of it. */
const NEAR = 3;
const DAYS_NEAR = 6;
/** A longer code is nobody's to type, and not kept (KeptCoupon.code). */
export const MAX_CODE_CHARS = 40;
/** More than anybody is given: a slip of the pen, or a trick. */
const MAX_WORTH = 100_000_000;
/** What the evidence must weigh; mail sent to a list must prove more. */
const ENOUGH = 5;
const ENOUGH_FROM_A_LIST = 6;

// ── What is given ───────────────────────────────────────────────────────

const GIFT_NOUN =
  /\b(?:e-?)?gift\s?(?:cards?|certificates?|vouchers?)\b|기프트\s?카드|상품권|기프티콘|교환권|교환번호|님이\s?(?:보낸\s?)?선물|선물이\s?(?:있|도착)|礼品卡|购物卡|礼物卡|充值卡/iu;
const CREDIT_NOUN =
  /\b(?:store|account|shop|promotional|promo|service|travel|bonus|courtesy|ride|wallet)\s+credits?\b|\bcredits?\s+(?:of|worth)\b|(?:\d|\d\.\d\d)\s+(?:in\s+|of\s+)?(?:[a-z]+\s+)?credits?\b(?!\s*(?:card|note|score|hours?|limit|period))|\bto\s+your\s+(?:[a-z&']+\s+){0,4}wallet\b|적립금|크레딧|购物金|抵用金|储值金|代金(?!券)|旅游金/iu;
const COUPON_NOUN =
  /\bcoupons?\b|\bvouchers?\b|\b(?:promo(?:tion(?:al)?)?|discount|offer|reward|personal)\s+codes?\b|\brewards?\b|\b(?:free|guest|day)\s+pass(?:es)?\b|\bfreebies?\b|\b(?:gift|store|drink)\s+tokens?\b|\ba\s+(?:little\s+|small\s+)?(?:treat|bonus|perk)\b|쿠폰|바우처|할인\s?(?:코드|권|번호)|이용권|수업권|관람권|초대권|입장권|무료\s?배송권|시식권|체험권|식사권|음료권|사은품|할인\s?혜택|优惠[券码]|折扣[券码]|代码|抵用券|代金券|现金券|兑换券|换领券|生日券|运费券|镜片券|老客券|无门槛券|红包|赠券|礼券|折价券|体验券|优待券|通用券|满减券|赠品|\d\s?折券|\d\s?元(?:[\u4e00-\u9fff]{0,4})券|张[\u4e00-\u9fff“”「」0-9a-zA-Z（）()]{0,14}券/iu;
/** Nouns that say as much of a ticket somebody bought, or are only "code". */
const NOT_A_COUPON_ALONE = /\b(?:free|guest|day)\s+pass(?:es)?\b|관람권|초대권|입장권|代码/giu;
/** Something for nothing, or for less, without any noun for it. */
const FREE =
  /\b(?:free|complimentary)\s+(?!wi-?fi|account|plan|version|download|breakfast|of\b|to\b|from\b|shipping\s+(?:across|on|over|for)|delivery\s+(?:on|over|for)|cancellation|parking|trial)(?:[a-z]+\s+){0,2}[a-z]+|\b(?:delivery|drink|coffee|item|one|dessert|class|session|bag|cup)(?:\s+is|.s)\s+free\b|\bhalf\s+price\b|\bon\s+(?:us|the\s+house)\b|\d+\s?(?:회|잔|개|장|매|시간|권)\s?(?:이용\s?)?무료|무료\s?(?:이용|수업|음료|쿠폰|관람|체험|교환|배송권|스케일링)|무료로\s?(?:관람|이용|드)|공짜|서비스로\s?(?:드|넣)|免单|免费[\u4e00-\u9fff]{1,8}|[一两二三四五六七八九十\d]\s?(?:个月|天|年)[^。\n]{0,6}会员|送(?:您|你)[\u4e00-\u9fff]{0,2}[一两二三四五六七八九十\d]+[瓶杯份件个盒包张组]/iu;

const PERCENT_RES: [RegExp, (n: number) => number][] = [
  [/(?<![\d.])(\d{1,3}(?:\.5)?)\s?%\s?(?:off\b|discount\b|할인|쿠폰|折扣|优惠)/iu, (n) => n],
  [/(?:discount|할인)[^.\n\d]{0,12}(?<![\d.])(\d{1,2})\s?%/iu, (n) => n],
  [/\bhalf\s+price\b|반값|半价/iu, () => 50],
  [/(?<!\d)(\d{2})\s?折/u, (n) => 100 - n],
  [/(?<![\d.])(\d(?:\.\d)?)\s?折/u, (n) => Math.round(100 - n * 10)],
];
/** Mails write "3천원" and "1만 원" as well as "3,000원". */
const KO_ROUND = String.raw`\d{1,3}\s?[천만]\s?원`;
const AMOUNT = `(?:${KO_ROUND}|${MONEY})`;
const VALUE_THEN_NOUN = new RegExp(
  String.raw`(${AMOUNT})(?:의|짜리|권|的)?(?:\s?(?:(?:in|of|worth)\s+)?(?:[a-z]+\s+){0,2}(?:off\b|discount|credits?\b|coupon|voucher|gift|reward|to\s+spend|할인|쿠폰|상품권|기프트|적립|크레딧|折扣|优惠|代金|抵用|礼品|红包|购物|现金|无门槛)|[\u4e00-\u9fff ]{0,8}券)`,
  "iu",
);
const NOUN_THEN_VALUE = new RegExp(
  String.raw`(?:credits?|coupon|voucher|gift\s?card|쿠폰|상품권|기프트\s?카드|적립금|크레딧|优惠券|代金券|礼品卡|抵用券|现金券|红包)(?:\s?[(（:：]?\s?|\s+(?:of|for|worth)\s+)(${AMOUNT})`,
  "iu",
);
const INTO_ACCOUNT = new RegExp(
  String.raw`(?:added|put|credited|存入|入账)[^.\n]{0,30}?(${AMOUNT})|(${AMOUNT})[^.\n]{0,40}(?:to|in|on)\s+your\s+(?:[a-z&']+\s+){0,4}(?:account|wallet)`,
  "iu",
);
/** "满100减20": what it takes off, not what must be spent. */
const MINUS_ZH = /减\s?(\d{1,6})\s?元?/u;

// ── Around it ───────────────────────────────────────────────────────────

/** It is in the reader's hands already. */
const HANDED =
  /\b(?:(?:we|i)(?:.?ve|\s+have)?\s+(?:just\s+|also\s+)?(?:added|credited|issued|applied|put|attached|included|sent|created|given|turned)|(?:has|have)\s+been\s+(?:added|credited|issued|deposited)|was\s+(?:added|credited|issued)|has\s+sent\s+you|sent\s+you|you(?:.?ve|\s+have)\s+(?:just\s+)?(?:received|been\s+given|got)|(?:we|i).?d\s+like\s+to\s+(?:offer|give|send)|please\s+(?:accept|use|enjoy)|here(?:.?s|\s+is|\s+are)\s+(?:a|an|your|the|[^\w\s]?\w{0,3}[^\w\s]?\d+)|(?:is|are)\s+yours|(?:is|are)\s+waiting\s+(?:for\s+you|in)|we.?re\s+giving\s+you|(?:popped|dropped|loaded|tucked|slipped)\s+[^.\n]{0,40}\b(?:in|into|on)\b|enclosed\s+(?:is|you)|take\s+[^.\n]{0,12}\boff\s+your\s+next|have\s+(?:a|one|this|the\s+next)\s+[^.\n]{0,30}\bon\s+us|let\s+us\s+(?:treat|make)|gift\s+from\s+(?:us|all)|(?:his|her|your)\s+(?:present|gift|reward)\b|in\s+your\s+account|in\s+the\s+app\s+already|you\s+will\s+find\s+your|we\s+do\s+have\s+something\s+for\s+you|your\s+(?:next\s+)?(?:[a-z]+\s+){1,3}is\s+(?:free|half\s+price|\d{1,2}%\s+off)|next\s+[a-z]+\s+is\s+half\s+price|on\s+(?:us|the\s+house))\b|(?:발급|지급|적립|발송|제공|등록|충전)(?:해\s?|하여\s?)?(?:드렸|드립|드리|되었|됐|했|완료|두었)|(?:보내|넣어|준비해|준비했|담아|함께|챙겨)\s?(?:드렸|드립|드리|드려|어요|습니다)|(?:계정|쿠폰함|앱|전화번호)[에으로]{1,2}\s?(?:들어갔|들어왔|등록|넣어)|(?:을|를|권|쿠폰|코드|매)\s?(?:드립니다|드려요|드릴게요|드리는)|(?:드리는)[^.\n]{0,14}(?:쿠폰|코드|할인|이용권)|(?:님이|께서)[^.\n]{0,10}(?:보냈|보낸|보내)|선물이\s?(?:도착|있)|드릴게요|전해\s?드|쏩니다|쏠게요|마련했|마련해|(?:为|给|向|替)(?:您|你)[^。\n]{0,16}(?:发放|存入|赠|送|留|奉上)|(?:补|留)给(?:您|你)|(?:送|赠送|赠与|送给|补给)(?:您|你|了您|了你|下单)|(?:送|附|奉)上(?:一|[1-9])|(?:附|奉|送)上[^。\n]{0,12}[一两二三\d]张|(?:您|你)(?:已)?(?:收到|获得)|(?:已|已经)(?:自动)?(?:发放|存入|放进|到账|入账)|(?:放|存)(?:进|入)(?:您|你)[^。\n]{0,4}(?:账户|帐户|账号|户口)|(?:账户|帐户)(?:里|中)?(?:加入|存入|了)|给你留了|(?:特|奉)送|为您准备|请(?:您|你)?收下|回馈(?:您|给您)|给(?:您|你)(?:备|准备)了/iu;
/** Why it is this person's: what they did, or what happened to them. */
const CAUSE =
  /\b(?:receipt\s+(?:for|from)|sorry|apolog\w+|inconvenience|frustrat\w+|hassle|mix-?up|our\s+(?:mistake|fault|slip)|long\s+wait|delay(?:ed)?|let-?down|make\s+up\s+for|let\s+you\s+down|make\s+(?:it\s+up|this\s+right|things\s+right)|goodwill|birthday|turns\s+\d+\s+today|anniversary|one\s+year\s+in|been\s+a\s+(?:year|while)|missed\s+you|welcome\s+back|see\s+you\s+again|(?:\d+(?:st|nd|rd|th)|tenth|fifth)\s+(?:cup|visit|order|coffee)|you\s+hit\s+\d+|loyal(?:ty)?|customer\s+since|regulars?|valued\s+customer|congratulations\s+on|graduat\w+|new\s+(?:home|baby|job)|get\s+well|as\s+promised|as\s+a\s+(?:small\s+)?thank|(?:in\s+)?thanks?\s+for|has\s+sent\s+you|from\s+your\s+friend|thank\s+you\s+for|welcome\s+to|welcome!|for\s+next\s+time|your\s+(?:recent\s+|last\s+|first\s+)?(?:order|purchase|stay|visit|booking|flight|trip|claim|ticket|case|complaint|feedback|review|return|patience|birthday|anniversary|loyalty|delivery)|(?:your\s+friend|\w+)\s+(?:joined|signed\s+up)\s+(?:with|using|through))\b|죄송|미안|사과|불편을?\s?(?:드|끼)|생일|태어난|기념일|축하|환영|가족이\s?되|반가|감사|고맙|(?:도장|시간|회)[^.\n]{0,8}(?:꽉|채우|넘|모으|달성)|달성|다시\s?만나|오랜만|이사\s?도와|늦어|지연|기다리|단골|합격|입학|졸업|개업|돌잔치|님이\s?보낸|주문하신|후원|抱歉|歉意|对不起|过意不去|不便|致歉|补偿|生日|感谢|谢谢|谢意|多谢|欢迎|好久不见|满(?:了)?[一二三五十\d]+年|(?:集|储)(?:齐|满)|满三次|续订|搬新家|久等|延误|延迟|弄错|寄错|发错|心意|周年|乔迁|毕业|老顾客|老朋友|熟客|老客|会员礼|(?:赠)?送(?:了)?(?:您|你)|给(?:您|你)寄来/iu;
/** Only for them, or good once. */
const PERSONAL =
  /\b(?:just\s+for\s+you|made\s+for\s+you|reserved\s+for\s+you|your\s+(?:personal\s+)?code|only\s+works\s+once|works\s+once|one\s+(?:use|time)|good\s+for\s+one|once\s+per|one\s+per|single\s+use|in\s+your\s+name|for\s+your\s+eyes)\b|고객님(?:께만|\s?이름으로)|분(?:들)?께만|아이디당|1회\s?사용|1인\s?1회|仅限(?:你|您)?本人|限用一[次张]|每(?:单|次)限[用]?一张|一单一张|限用一次|使用一次/iu;
/** How it is used. */
const USE =
  /\b(?:at\s+(?:the\s+)?(?:checkout|till)|when\s+you\s+(?:book|order|sign\s+in)|next\s+(?:order|visit|purchase|booking|treatment|trip|stay|delivery|bowl|time)|(?:use|show|quote|enter|redeem|key\s+in|pop|type)\b[^.\n]{0,24}\b(?:it|code|this|online|in|when|at|by|[A-Z0-9-]{5,})|comes?\s+off|take\s+it\s+off|applied\s+automatically|to\s+spend|spend\s+it)\b|다음(?:에|\s?(?:주문|구매|방문|이용|결제))|첫\s?주문|사용\s?(?:가능|하실|기한|기간)|쓰실|쓸\s?수|쓰세요|입력하|말씀(?:만|하|해)|보여\s?주|(?:下次|下回|下單|下单|结账|结帐|结算|落单)(?:时)?|就能用|可用|能用|用得|使用(?:方式|期限)|可以使用|自动抵扣|兑换/iu;
const UNTIL =
  /\b(?:valid|expir\w+|until|till|through|by|before|good\s+(?:for|until|through)|within|use\s+(?:it|by|before)|ends?|runs?\s+(?:out|until)|up\s+to\s+and\s+including|never\s+(?:go|expire)|have\s+\d+\s+days)\b|까지|유효|만료|이내|동안|사용\s?기[간한]|기한|有效|截止|之前|前使用|前兑换|天内|月内|日前|点前|到期|期限|~\s?\d|\d\s?[~–]/iu;

// ── Set aside ───────────────────────────────────────────────────────────

/** For everybody: never one person's. */
const EVERYONE =
  /\b(?:(?:everyone|everybody)(?!\s+(?:at|from|here|in)\b)|anyone|all\s+(?:of\s+)?(?:our\s+)?(?:customers|members|subscribers|users|shoppers|readers)|(?:20|25|30|40|50|60|70)%\s+off\s+(?:everything|sitewide|all)|no\s+code\s+needed|the\s+first\s+\w+\s+people)\b|(?:전|모든|전체)\s?(?:회원|고객|구독자|이용자|직원|품목)|누구나|선착순|점주님|(?:所有|全体)(?:客户|会员|用户|顾客)|人人|全[场馆店]|即日起|\(광고\)|\[광고\]|\(AD\)/iu;
/** A draw, a game, an invitation to bring others, or a promise for later. */
const NOT_YET =
  /\b(?:chance\s+to|entered\s+(?:to|into)|prize\s+draw|draw\b|have\s+won|won\s+a|raffle|sweepstakes?|lucky|refer|recommend|(?:bring|invite|tell)\s+(?:a|your)\s+(?:friend|neighbou?r|colleague)|personal\s+link|both\s+get|coming\s+(?:soon|on)|(?:is|are)\s+coming\s+back|on\s+hold|release\s+your|points\s+away|if\s+you\s+(?:complete|join|sign|refer|leave|write|upgrade|renew)|sign\s+up\s+and|we.ll\s+send\s+you\s+a|attendees)\b|추첨|응모|당첨|룰렛|추천\s?링크|초대하|친구(?:가|와)\s?(?:가입|함께\s?운동|첫)|예정(?!보다)|오픈|(?:작성|가입|참여|등록|남겨)\s?(?:하시?면|주시면)|(?:가입|초대|추천|구매\s?확정)\s?시\s|지급\s?대상|지원[^.\n]{0,8}바우처|상담(?:만|을|\s?받)|모집|抽奖|获奖|幸运|参加|参与活动|推荐(?:好友|码)|邀请|各得|即可获得|可获得|即将|敬请期待|预告|届时|资料不全|冻结|恭喜您(?:获得|在)/iu;
/** Spent, over, taken back or refused: when the mail is about that, nothing is left to keep. */
const GONE =
  /\b(?:has\s+been\s+(?:used|redeemed|cancell?ed|withdrawn)|(?:was|were)\s+(?:used|redeemed|not\s+claimed|fully\s+used)|have\s+expired|has\s+expired|expired\s+on|run\s+out|ran\s+out|lapsed|used\s+up|can(?:no|.?)t\s+(?:send|be\s+used\s+again|be\s+brought)|didn.?t\s+(?:go\s+through|claim)|voucher\s+received|stop\s+sharing|stopped\s+giving)\b|만료(?:되었|됐|된)|기간이\s?끝|사용이\s?완료|사용되었|사용하셨|발급\s?취소|(?:쿠폰|이용권)[^.\n]{0,8}취소|소멸(?:되었|됐)|연장\s?불가|재발급|已(?:被)?(?:使用|过期|失效|作废|用完|核销)|作废|无法再次|(?:兑换|核销)(?:成功|完成)|用掉了|已于[^。\n]{0,24}(?:到期|兑换|核销)/iu;
/** Work about coupons, a customer's question about one, a fraud, or money of another kind. */
const ABOUT =
  /\b(?:drafts?|campaigns?|mock-?ups?|copy\s+deck|a\/b\s+test|client\s+has|proof\s+of|printer|we\s+print|the\s+team|hi\s+(?:all|team)|checkout\s+(?:box|field|bug)|promo\s+codes|redeemed,|raffle|(?:please|to|can\s+you|could\s+you|kindly)\s+(?:buy|purchase|send\s+(?:me|us))|send\s+me|do(?:es)?n?.?t\s+work|invalid|corporate\s+rate|credit\s+(?:notes?|limit|period|account|score|card\s+(?:balance|statement))|store\s+card|under\s+section|figures?|points?\s+(?:are\s+worth|balance|summary)|payslip|statement\s+balance)\b|시안|초안|차안|(?:쿠폰|발송)\s?문구|캠페인|정산\s?자료|기획안|제휴|제안|담당자|팀장님|과장님|총무팀|복지몰|할인율|테스트|(?:쿠폰|코드)[^.\n]{0,20}오류|(?:안\s?(?:돼|되|먹))|(?:구매|구입|사서|보내)\s?(?:해\s?)?(?:주세요|부탁)|있을까요|한도|캐시백|신용(?:카드|점수)|세금계산서|현금영수증|포인트|명세|잔여|잔액|草稿|文案|初稿|方案|结算单|核销率|预算|投放|后台|叠加|采购|额度|分期|积分|折让单|信用卡|能用吗|有没有|请教|请问/iu;
/** A sentence that takes the amount off a bill, or gives it back to a card. */
const TAKEN_OFF =
  /\b(?:applied\s+-|coupon\s+[^.\n]{0,14}-\s?[$£€]|(?:discount|credit|coupon|voucher|code|promo)s?\s+(?:\S+\s+)?(?:applied|used|redeemed|expired)(?!\s+to\s+your\s+(?:account|next))|to\s+your\s+(?:original\s+)?(?:card|bank|payment)|(?:may|will)\s+appear|you\s+(?:sent|bought|purchased|ordered|paid)|against\s+(?:invoice|your)|remaining\s+balance|refund\w*)\b|(?<![A-Za-z0-9])[-−]\s?[$£€₩¥]?\s?\d|적용\s?(?:되었|됐|된|완료|가)|할인\s?-|차감|(?:적립|지급)될|환불|抵扣\s?-|已抵扣|立减|退款|退回/iu;
/** What it is not good for names other things of value. */
const NOT_FOR =
  /\b(?:not\s+(?:valid|good|for)|excludes?|excluding|can.?t\s+be\s+(?:used|combined)|except)\b|제외|적용되지|중복은|사용하실\s?수\s?없|不适用|不与|除外|不得|不限/iu;
const UP_TO_SALE = /\bup\s+to\s+[^\s]{0,3}\d+%|최대\s?\d+\s?%|低至/iu;
const QUESTION = /[?？]\s*$/u;

// ── The code ────────────────────────────────────────────────────────────

const TOKEN = String.raw`[A-Za-z0-9]{2,16}(?:[-_][A-Za-z0-9]{1,16}){0,4}`;
const LABELLED = new RegExp(
  String.raw`(?:\b(?:coupon|promo(?:tion(?:al)?)?|discount|voucher|gift\s?card|card|offer|reward|redemption|claim|personal)\s+(?:code|number|no\.?)|\bcodes?\b(?:\s+(?:is|below|here))?|\b(?:use|quote|enter|show|key\s+in|pop|type\s+in)(?:\s+the\s+code)?|\b(?:coupon|voucher)\b[^.:：\n]{0,60}[:：]|\bcodes?\b[^.:：\n]{0,60}[:：]|(?:\boff\b|\bdiscount\b|할인|折|券)[^.:：\n]{0,40}[:：]|(?:쿠폰|할인|교환|관람권|상품권|기프트\s?카드|핀|pin)\s?(?:번호|코드)|코드|에서|优惠[码券]|兑换码|券码|券号|代码|折扣码|卡号|换领码)(?:은|는|为|是|\s+is)?\s*[:：]?\s*["'“‘「[(*]{0,3}(${TOKEN})(?![A-Za-z0-9_-])`,
  "giu",
);
const CODE_FIRST = new RegExp(
  String.raw`(?<![A-Za-z0-9_-])(${TOKEN})["'”’*]{0,3}\s*(?:쿠폰\s?)?(?:코드|을\s?넣|를\s?넣|优惠码|code\b)`,
  "gu",
);
const ALONE = new RegExp(`^${TOKEN}$`, "u");
const LOOSE = new RegExp(String.raw`(?<![A-Za-z0-9_-])(${TOKEN})(?![A-Za-z0-9_-])`, "gu");
/** Numbers of other things. */
const OTHER_NUMBER =
  /\b(?:(?<!\b(?:next|first)\s)order|booking|tracking|return|invoice|ticket|confirmation|flight|case|ref(?:erence)?)\s*(?:no\.?|number|code|id)?\s*[:#]?\s*#?$|\b(?:zip|postal|area|verification|security|source|sign-?in|access)\s+code\s*(?:is)?\s*[:：]?\s*$|(?:주문|예약|송장|운송장|우편|인증|전화)\s?(?:번호|코드)\s*[:：]?\s*$|(?:订单|单号|验证码|门号|电话)号?\s*[:：]?\s*$|#$/iu;
/** "AB12CD34, EF56GH78": a batch, not one person's code. */
const CODE_LIST =
  /(?<![A-Z0-9_-])(?=[A-Z0-9_-]*\d)[A-Z0-9_-]{5,20}(?:\s*[,;、]\s*)(?=[A-Z0-9_-]*\d)[A-Z0-9_-]{5,20}(?![A-Z0-9_-])/u;

/** Written as a code: capitals or digits, not an ordinary word after "code". */
function looksLikeCode(text: string): boolean {
  if (/^20\d\d-\d{1,2}(?:-\d{1,2})?$/.test(text)) return false; // a day
  if (/^[\d-]+$/.test(text)) return text.replaceAll("-", "").length >= 8;
  if (text !== text.toUpperCase()) return false;
  return text.length >= 4 && /[A-Z]/.test(text);
}
/** Not an ordinary word in capitals: it has a digit or parts. */
const isUnique = (code: string): boolean => /\d/.test(code) || code.includes("-");

/** The codes a text names, and what only looks like one. Han text simplified. */
export function codesIn(text: string): { labelled: Set<string>; loose: Set<string> } {
  const collect = (pattern: RegExp) => {
    const found = new Set<string>();
    for (const match of text.matchAll(pattern)) {
      const code = match[1];
      const at = match.index + match[0].lastIndexOf(code);
      if (looksLikeCode(code) && !OTHER_NUMBER.test(text.slice(Math.max(0, at - 30), at))) {
        found.add(code);
      }
    }
    return found;
  };
  const labelled = new Set([...collect(LABELLED), ...collect(CODE_FIRST)]);
  const alone = text.split("\n").flatMap((line) => {
    const word = line.trim();
    const numbers = /^[\d-]+$/.test(word) && !/^\d{4}(?:-\d{4})+$/.test(word);
    return ALONE.test(word) && looksLikeCode(word) && !numbers ? [word] : [];
  });
  // Digits alone, unlabelled, are a phone number as often as a code.
  const loose = [...collect(LOOSE)].filter((code) => isUnique(code) && /[A-Z]/.test(code));
  return { labelled: new Set([...labelled, ...alone]), loose: new Set(loose) };
}

// ── The value ───────────────────────────────────────────────────────────

function readAmount(text: string, wholeMail: string): Money | null {
  const round = /(\d{1,3})\s?([천만])\s?원/u.exec(text);
  if (round) {
    return { amount: Number(round[1]) * (round[2] === "천" ? 1_000 : 10_000), currency: "KRW" };
  }
  return readMoney(text, wholeMail);
}

function worthIn(text: string, wholeMail: string): Pick<CouponFacts, "percent" | "value"> {
  for (const [pattern, percentOf] of PERCENT_RES) {
    const match = pattern.exec(text);
    const percent = match ? percentOf(Number(match[1])) : 0;
    if (percent > 0 && percent <= 100) return { percent, value: null };
  }
  const minus = MINUS_ZH.exec(text);
  if (minus) return { percent: null, value: { amount: Number(minus[1]), currency: "CNY" } };
  const match = VALUE_THEN_NOUN.exec(text) ?? NOUN_THEN_VALUE.exec(text) ?? INTO_ACCOUNT.exec(text);
  const found = match ? (match[1] ?? match[2]) : undefined;
  const value = found ? readAmount(found, wholeMail) : null;
  return { percent: null, value: bounded(value) };
}
/**
 * What a few words copied from the mail say it is worth. Two amounts, or an amount
 * and a percentage, compete ("$10 off orders over $50"): then neither.
 */
export function statedWorth(
  words: string,
  wholeMail: string,
): Pick<CouponFacts, "percent" | "value"> {
  const round = new RegExp(KO_ROUND, "u").exec(words)?.[0];
  const amounts = round ? [round] : (words.match(new RegExp(MONEY, "giu")) ?? []);
  const { percent } = worthIn(words, wholeMail);
  const bare = percent ?? Number(/^\D*(\d{1,3})\s?%\D*$/u.exec(words)?.[1] ?? 0);
  if (amounts.length + (bare > 0 && !HALF.test(words) ? 1 : 0) > 1) {
    return { percent: null, value: null };
  }
  if (bare > 0 && bare <= 100) return { percent: bare, value: null };
  const value = amounts[0] ? readAmount(amounts[0], wholeMail) : null;
  return { percent: null, value: bounded(value) };
}
const HALF = /\bhalf\s+price\b|반값|半价/iu;
/** An amount that can be kept and shown. */
const bounded = (value: Money | null): Money | null =>
  value && value.amount > 0 && value.amount <= MAX_WORTH ? value : null;
const hasWorth = (worth: Pick<CouponFacts, "percent" | "value">): boolean =>
  worth.percent !== null || worth.value !== null;

// ── Reading a mail ──────────────────────────────────────────────────────

/** Sentences and lines, in order. */
function sentencesOf(text: string): string[] {
  return text
    .split(/\r?\n|(?<=[.!?])(?<!\b(?:Rs|No|St|Mr|Ms|Dr)\.)\s+(?=\S)|(?<=[。！？])/u)
    .map((part) => part.slice(0, MAX_SENTENCE_CHARS).replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function lastDayOf(sentences: readonly string[], at: number, from: string): string | null {
  const near = sentences
    .map((text, i) => ({ text, away: Math.abs(i - at) }))
    .filter(({ text, away }) => away <= DAYS_NEAR && UNTIL.test(text))
    // How long a door code or a parcel waits is no coupon's last day.
    .filter(({ text, away }) => away === 0 || !isAboutAccess(text) || kindOf(text) !== null)
    .sort((a, b) => a.away - b.away);
  for (const { text } of near) {
    const day = lastDayIn(text, from);
    if (day) return day;
  }
  return null;
}

function kindOf(sentence: string): CouponKind | null {
  if (GIFT_NOUN.test(sentence)) return "gift";
  if (CREDIT_NOUN.test(sentence)) return "credit";
  return COUPON_NOUN.test(sentence) || FREE.test(sentence) ? "coupon" : null;
}

/** A coupon, a credit or a worth is named: more than "free". */
const namesValue = (sentence: string, text: string): boolean =>
  GIFT_NOUN.test(sentence) ||
  CREDIT_NOUN.test(sentence) ||
  COUPON_NOUN.test(sentence.replace(NOT_A_COUPON_ALONE, " ")) ||
  hasWorth(worthIn(sentence, text));

/** What a code beside this sentence can be for: something named, or free and handed over. */
const givesValue = (sentence: string, text: string): boolean =>
  namesValue(sentence, text) || (FREE.test(sentence) && HANDED.test(sentence));

/**
 * What a code found by somebody else (the model) is for, by the words around it, and
 * whether `words` name a coupon or a worth. `mark`: the code as it stands in the text.
 */
export function codePurpose(mark: string, text: string): CodePurpose {
  const sentences = sentencesOf(text).slice(0, MAX_SENTENCES);
  return purposeOf(mark, sentences, (one) => givesValue(one, text));
}
export const isNamedValue = (words: string, text: string): boolean => namesValue(words, text);

/** The mail is about an order or a payment: where a coupon of the same shop is of use. */
const ORDER_OR_PAYMENT =
  /\b(?:orders?|purchase|payment|receipt|invoice|checkout|cart)\b|주문|결제|구매|장바구니|영수증|订单|支付|付款|购买|收据/iu;
export function isShopMail(subject: string, body: string | null): boolean {
  return ORDER_OR_PAYMENT.test(simplified(`${subject}\n${(body ?? "").slice(0, 1_500)}`));
}

interface Offer {
  at: number;
  sentence: string;
  kind: CouponKind;
}

/**
 * `markup`: what the shop wrote for machines (mail-markup.ts). It fills in a code or a
 * last day the words do not give; it never makes a mail a coupon.
 */
export function readCoupon(
  mail: CouponMail,
  markup: { code: string | null; lastDay: string | null } | null = null,
): CouponFacts | null {
  if (mail.labels.includes("SPAM") || mail.labels.includes("TRASH")) return null;
  if (isVerificationSubject(mail.subject)) return null;
  const subject = simplified(mail.subject);
  const body = simplified(stripQuotedReply((mail.body ?? "").slice(0, BODY_CHARS)));
  const sentences = sentencesOf(`${subject}\n${body}`).slice(0, MAX_SENTENCES);
  // From the bounded sentences: a line of thousands of characters is no mail to a person.
  const text = sentences.join("\n");
  const offers = sentences.flatMap((sentence, at): Offer[] => {
    const kind = kindOf(sentence) ?? (hasWorth(worthIn(sentence, text)) ? "coupon" : null);
    return kind ? [{ at, sentence, kind }] : [];
  });
  if (offers.length === 0 || offers.length > MAX_OFFERS) return null;
  if (EVERYONE.test(text) || NOT_YET.test(text) || GONE.test(text) || ABOUT.test(text)) return null;
  const toMany = mail.list || isClearMarketing({ labels: [...mail.labels], subject: mail.subject });

  const written = codesIn(text);
  const codes = [...new Set([...written.labelled, ...written.loose])];
  if (codes.length > MAX_CODES) return null;
  const letsIn = new Set(
    codes.filter((code) => purposeOf(code, sentences, (one) => givesValue(one, text)) === "access"),
  );
  const usable = (found: Iterable<string>) =>
    new Set([...found].filter((code) => !letsIn.has(code) && code.length <= MAX_CODE_CHARS));
  // A gift card's number often stands below the giver's own words.
  const far = usable(written.labelled);
  const [marked] = usable(markup?.code ? [markup.code] : []);
  const farCode = far.size === 1 ? [...far][0] : far.size === 0 ? (marked ?? null) : null;

  let best: { facts: CouponFacts; score: number } | null = null;
  for (const { at, sentence, kind } of offers) {
    if (TAKEN_OFF.test(sentence) || UP_TO_SALE.test(sentence) || QUESTION.test(sentence)) continue;
    if (NOT_FOR.test(sentence) && !HANDED.test(sentence)) continue;
    const near = sentences
      .slice(Math.max(0, at - NEAR), at + NEAR + 1)
      .filter((part) => !TAKEN_OFF.test(part));
    const around = near.join("\n");
    const { labelled, loose } = codesIn(around);
    // Several codes to choose from is a flyer or a batch.
    const [ofCoupon, unlabelled] = [usable(labelled), usable(loose)];
    if (ofCoupon.size > 1 || CODE_LIST.test(around)) return null;
    const code =
      [...ofCoupon][0] ?? (unlabelled.size === 1 ? [...unlabelled][0] : null) ?? farCode ?? null;
    const own = worthIn(sentence, text);
    const worth = hasWorth(own) ? own : worthIn(around, text);
    const free = FREE.test(sentence);
    if (code === null && !hasWorth(worth) && !free) continue;
    const handed = HANDED.test(sentence) ? 3 : HANDED.test(around) ? 2 : 0;
    const cause = CAUSE.test(around) ? 2 : CAUSE.test(text) ? 1 : 0;
    // An offer nobody handed over and no code goes with, or a list's without a reason.
    const named = hasWorth(worth) || namesValue(sentence, text);
    if (handed === 0 && (code === null || !named)) continue;
    // "Your free ticket, entry code …": the free thing is what the code lets in to.
    if (!named && letsIn.size > 0) continue;
    if (toMany && cause === 0) continue;
    const score =
      handed +
      cause +
      (code === null ? 0 : isUnique(code) ? 2 : 1) +
      (hasWorth(own) || free ? 1 : 0) +
      (PERSONAL.test(text) ? 1 : 0) +
      (USE.test(around) ? 1 : 0) +
      (UNTIL.test(around) ? 1 : 0);
    if (score < (toMany ? ENOUGH_FROM_A_LIST : ENOUGH) || (best && best.score >= score)) continue;
    const lastDay = lastDayOf(sentences, at, mail.receivedDay) ?? markup?.lastDay ?? null;
    if (lastDay !== null && lastDay < mail.receivedDay) return null;
    best = { score, facts: { kind, ...worth, code, lastDay } };
  }
  return best?.facts ?? null;
}
