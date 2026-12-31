/**
 * What a code in a mail is for. A code that lets somebody in or proves who they are (an
 * address to confirm, an account to activate, a door, a parcel, a booking) is no
 * coupon's, however kind the mail around it is, and is never kept.
 *
 * The code's own label decides first ("door code: 48A", "쿠폰번호 48A"), then its own
 * sentence, then the nearest sentence that says either: letting in, or something of
 * value; last the mail's subject. Letting in wins a tie. Han text is expected simplified.
 */

export type CodePurpose = "access" | "value" | null;

/** Sentences on each side of the code that may say what it is for. */
const NEAR = 3;
const LABEL_CHARS = 40;

/** What such a code opens, proves or fetches. */
const ACCESS =
  /\b(?:verif(?:y|ies|ied|ying|ication)|authenticat\w*|two-?(?:factor|step)|(?:confirm|validate)(?:s|ing)?\s+(?:your|the|this|that|it.?s|an?)\b(?!\s+(?:discount|coupon|offer))|(?:e-?mail|address|account)\s+confirmation|(?:sign|log)(?:ging|ing)?[ -]?(?:in|into|on)|(?:to|finish|complete|completing)\s+(?:sign(?:ing)?[ -]?up|regist(?:er|ering|ration))|(?:registration|sign-?up|invitation|invite)\s+(?:code|key)|(?:set\s+up|create|finish\s+creating)\s+your\s+(?:account|profile|password)|reset\s+(?:code|your)|passw(?:ord|d)|passcode|unlock(?:s|ing)?\s+(?:the|your)\s+(?:\w+\s+)?(?:door|gate|room|bike|scooter|car|account|device|phone|flat|apartment|building)|doors?|gates?|entry|entrance|lobby|intercom|(?:key|lock)\s?(?:box|safe)|lockers?|self\s+check-?in|check[ -]?in\s+(?:code|is|from|online|at)|(?:ready|waiting)\s+(?:for\s+(?:pick-?\s?up|collection)|to\s+(?:be\s+)?(?:pick|collect)\w*)|pick-?up\s+(?:code|point|number|pin|desk|counter)|(?:pick(?:\s+it|\s+them)?\s+up|picking\s+up|collect(?:ing)?)\s+(?:it|them|(?:your|the)\s+(?:order|parcel|package|delivery|items?|prescription))|(?:parcel|package|courier)s?|boarding|webinar|(?:join|enter)\s+the\s+(?:meeting|call|room|building|session|event|class)|(?:open|in|to)\s+the\s+(?:\w+\s+){0,3}safe|(?:un)?lock|link\s+(?:it|your|this)\s+(?:to\s+)?(?:your\s+)?(?:tv|television|device|phone|account|app)|(?:place|seat|spot)\s+is\s+(?:held|booked|reserved|confirmed)|when\s+you\s+arrive|orders?\s+(?:\S+\s+)?(?:is|are)\s+(?:here|ready|waiting)|meeting\s+(?:id|code|link|number|pin)|wi-?fi|network|pair(?:ing)?\s+(?:code|the|your|a)|(?:new|this|your)\s+device|(?:booking|reservation)\s+(?:is|code|ref\w*|number|id|no\.?|confirmed|details)|(?:reservation|booking|appointment)\s+confirmed|(?:e-?)?tickets?\s+(?:is|are|code|number|for|to))\b|인증|로그인|로그온|비밀번호|패스워드|본인\s?확인|(?:이메일|메일|주소|계정)[을를]?\s?확인|(?:회원)?가입[을를]?\s?(?:완료|마치|마무리)|출입|공동\s?현관|현관|도어\s?락|문\s?(?:앞|을\s?여|열)|객실\s?(?:문|키|번호|코드)|(?:셀프|온라인)\s?체크인|체크인\s?(?:코드|번호)|입장\s?(?:코드|번호|시|하실)|(?:수령|픽업|보관|보관함|락커|사물함)\s?(?:코드|번호|함|하|장소|가능)|보관함|사물함|무인함|락커|잠금|열림|문에서|택배\s?(?:함|보관|번호)|택배[가를]?\s?(?:도착|찾)|찾아\s?가|찾으(?:러|실|시)|예약\s?(?:이\s?확정|확정|코드|번호|확인)|회의|와이파이|접속\s?(?:코드|번호|정보)|(?:새|새로운|낯선)\s?기기|기기\s?(?:등록|연결)|탑승|티켓|예매\s?(?:코드|번호|확인|완료)|验证|登录|登陆|注册|密码|绑定|确认(?:您|你)?的?(?:邮箱|账号|账户|身份)|门禁|开门|大门|院门|单元门|房门|门锁|电子锁|柜门|快递|包裹|取件|取货|取餐|自提|驿站|寄存|(?:办理|自助)入住|入住(?:码|密码|凭证)|入场|入园|进场|检票|门票|电影票|预订|预约(?:号|码|成功|已|确认)|会议|无线网|连接网络|新设备|设备(?:登录|绑定|配对)/iu;
/**
 * Activating is said of a new account and of a gift alike ("激活码" on a game card): it
 * lets in unless something of value stands beside it.
 */
const ACTIVATES = /\bactivat(?:e|es|ion|ing)\b|활성화|정품\s?인증|激活/iu;
/** A sentence beside the code speaks of the code itself, not only of a door or a parcel. */
const OF_THE_CODE =
  /\b(?:codes?|pin|number|key|password|enter|use|show|type|give|quote|scan|ready|waiting|below|above)\b|코드|번호|비밀|입력|보여|제시|누르|아래|위의|도착|码|密码|输入|出示|报|凭|到了|已到|以下|下方/iu;
/** The label of a code right before it, when it names such a thing. */
const ACCESS_LABEL =
  /(?:\b(?:door|gate|entry|entrance|lobby|building|room|locker|key\s?box|lock\s?box|safe|check-?in|pick-?\s?up|collection|parcel|package|delivery|locator|booking|reservation|confirmation|verification|security|sign-?\s?in|sign-?\s?up|log-?\s?in|login|access|registration|invitation|invite|meeting|wi-?fi|network|pairing|device|ticket|seat|boarding|pass)\s+(?:code|key|pin|number|no\.?|id|ref(?:erence)?)|\b(?:password|passcode)|(?:인증|출입|현관|입장|체크인|수령|픽업|보관함|락커|택배|예약|예매|회의|접속|로그인|확인|가입|비밀)\s?(?:코드|번호)|비밀번호|(?:验证|门禁|开门|取件|取货|取餐|提货|自提|入住|入场|检票|预订|预约|会议|登录|注册|邀请)(?:号|码|号码|代码|密码|凭证)|密码)(?:\s?(?:is|은|는|为|是))?\s*[\]】)）]?\s*[:：]?\s*["'“‘「[(（*]{0,3}$/iu;
/** The label of a coupon's code. */
const VALUE_LABEL =
  /(?:\b(?:coupon|promo(?:tion(?:al)?)?|discount|voucher|gift\s?card|gift|card|offer|reward|redemption|claim|credit)\s+(?:code|number|no\.?|pin)|(?:쿠폰|할인|교환|관람권|이용권|상품권|기프트\s?카드|바우처|적립)\s?(?:번호|코드)|(?:优惠|兑换|折扣|换领|抵用|礼品)(?:号|码|券码|卡号)|券[码号]|卡号)(?:\s?(?:is|은|는|为|是))?\s*[\]】)）]?\s*[:：]?\s*["'“‘「[(（*]{0,3}$/iu;

/**
 * `sentences`: the mail's, in order, its subject first. `ofValue`: the sentence states something of value
 * (a coupon, a credit, an amount off), or hands over something free.
 */
export function purposeOf(
  code: string,
  sentences: readonly string[],
  ofValue: (sentence: string) => boolean,
): CodePurpose {
  const own = sentences.flatMap((sentence, at) => (standsIn(code, sentence) ? [at] : []));
  let found: CodePurpose = null;
  for (const at of own) {
    const purpose = purposeAt(code, sentences, at, ofValue);
    // Said once that it lets somebody in, it does wherever it stands.
    if (purpose === "access") return "access";
    found ??= purpose;
  }
  return found;
}

const WORD = /[A-Za-z0-9_-]/;
function standsIn(code: string, sentence: string): boolean {
  const at = sentence.indexOf(code);
  return (
    at >= 0 && !WORD.test(sentence.charAt(at - 1)) && !WORD.test(sentence.charAt(at + code.length))
  );
}

function purposeAt(
  code: string,
  sentences: readonly string[],
  at: number,
  ofValue: (sentence: string) => boolean,
): CodePurpose {
  const start = sentences[at].indexOf(code);
  const before = sentences[at].slice(Math.max(0, start - LABEL_CHARS), start);
  if (VALUE_LABEL.test(before)) return "value";
  if (ACCESS_LABEL.test(before)) return "access";
  if (ofValue(sentences[at])) return "value";
  if (ACCESS.test(sentences[at])) return "access";
  let activates = ACTIVATES.test(sentences[at]);
  for (let away = 1; away <= NEAR; away += 1) {
    const beside = [sentences[at - away], sentences[at + away]].filter((one) => one !== undefined);
    if (beside.some((one) => ACCESS.test(one) && OF_THE_CODE.test(one) && !ofValue(one))) {
      return "access";
    }
    if (beside.some(ofValue)) return "value";
    activates ||= beside.some((one) => ACTIVATES.test(one));
  }
  // Nothing beside it says; the subject, which stands first, says what the mail is for.
  return activates || (ACCESS.test(sentences[0]) && !ofValue(sentences[0])) ? "access" : null;
}

/** The sentence is about getting in, or fetching something, and not about a coupon. */
export const isAboutAccess = (sentence: string): boolean =>
  ACCESS.test(sentence) || ACTIVATES.test(sentence);
