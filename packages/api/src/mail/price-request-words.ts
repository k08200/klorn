/**
 * Price requests classifyCustomerRequest does not read, in English, Korean and
 * Chinese: "Could you quote window decals for my cafe by 5 PM today?", "How much
 * would two window decals be?", "스티커 300장 얼마예요?", "上门修一下要多少？".
 *
 * That reader wants one whole sentence of a known shape. This one wants three
 * things of the mail, and says no when one is missing:
 * 1. a sentence that asks the reader for a price (not one that names a price),
 * 2. a job or a thing a small business is asked to do, anywhere in the mail,
 * 3. nothing that shows another kind of mail: a seller's pitch, a price that
 *    was already given, an invoice, press, pay, tickets, talk among colleagues,
 *    money settled between people who know each other.
 * The price must be the reader's own to name, for a job still to come: not a
 * third party's, and not what something has cost.
 *
 * Listing a mail that asks for no price is the error to avoid, so a doubtful
 * mail is left to the model read (quote-request-model-read.ts).
 *
 * Only the sender's own words count: callers pass sentences with the quoted
 * and forwarded part cut off.
 */

export interface PriceRequest {
  /** The asking sentence. */
  sentence: string;
  /**
   * A deadline in the asking sentence is the answer's ("quote 60 shirts by 5 PM").
   * False for "how much are 60 shirts by Friday": there it is the job's.
   */
  ownDeadline: boolean;
}

const any = (parts: readonly string[], flags = "i") => new RegExp(`(?:${parts.join("|")})`, flags);

// ---------------------------------------------------------------- the work

const WORK = any([
  // print, signs, clothes
  "\\b(?:re)?print(?:s|ed|ing)?\\b|\\b(?:vinyl|vehicle|van|truck|car|fleet|window|fence)\\s+(?:wrap|letter|graphic|decal|sign)|\\bwrap(?:ped|ping)\\b|\\bembroider|\\bengrav|\\blaminat|\\blettering\\b|\\bletterheads?\\b",
  "\\b(?:banners?|signage|signs?(?!\\s+(?:up|in|off|on)\\b)|decals?|stickers?|magnets?|posters?|flyers?|leaflets?|brochures?|postcards?|booklets?|programmes?|bookmarks?|buttons?|(?:photo|poster|foam)\\s+boards?|raffle\\s+tickets?|drinkware|table\\s+covers?|tents?|invites?|invitations?|menus?|door\\s+hangers?|envelopes?|notebooks?|business\\s+cards?|labels?|logos?|murals?|backdrops?|plaques?|badges?|lanyards?|wristbands?|koozies|keychains?|trophies|medals?)\\b",
  "\\b(?:t-?shirts?|sweatshirts?|shirts?|tees?|hoodies?|polos?|jerseys?|jackets?|uniforms?|aprons?|vests?|hats?|caps|beanies|totes?|tote\\s+bags?|mugs?|coasters?|tumblers?|pens)\\b",
  // repairs and trades
  "\\b(?:repair|fix(?:ed|ing)?|replac(?:e|ed|ing)|install(?:ed|ing|ation)?|remodel|renovat|refinish|repaint|paint(?:ed|ing)?|retil|tiling|plumb|drywall|gutters?|roof(?:ing)?|fenc(?:e|ing)|deck|faucet|tap|toilet|tiles?\\b|carpet|floor(?:ing|s)?\\b|boiler|water\\s+heater|furnace|radiator|brakes?|bumper|windshield|tyres?|tires?|transmission|alternator|oil\\s+change|weld|rewir|sockets?|outlets?|haul|junk\\s+removal|landscap|mow|trees?|hedges?|driveway|patio|kitchen|bathroom|basement)",
  // food, events, services
  "\\b(?:cater(?:ing|ed)?|buffet|cakes?|cupcakes?|cookies?|pastr(?:y|ies)|pies|platters?|boxed\\s+lunch(?:es)?|sandwich(?:es)?|canap[eé]s|bouquets?|centerpieces?|flowers?|florist|dj|photographer|photograph(?:s|ed|y)|headshots?|photos\\b|photo\\s+(?:shoot|booth)|videograph|clean(?:ed|ing|ers?)?|tailor|hem(?:med|ming)?|upholster|translat|proofread|website|web\\s+design|bookkeep|\\d\\s+(?:pieces|pcs|units)\\b|\\bhire\\b|\\brental|\\blessons?\\b|\\btutor|mov(?:e|ing)\\s+(?:my|our|a|the)\\b)",
]);
const WORK_KO =
  /백월|사진판|[핀손]?버튼|배지|뱃지|천막|응모권|테이블보|판촉물|안내판|표지판|명패|인쇄|스티커|현수막|배너|간판|명함|전단|포스터|메뉴판|책자|브로[슈셔]|리플렛|팜플렛|초대장|엽서|봉투|라벨|명찰|상패|트로피|메달|시트지|랩핑|래핑|썬팅|선팅|티셔츠|단체티|반티|유니폼|후드|조끼|앞치마|모자|볼캡|자수|에코백|머그|텀블러|수건|타월|키링|굿즈|로고|디자인|홈페이지|수리|고치|고쳐|교체|교환|설치|시공|철거|도색|도배|장판|타일|방수|누수|배관|보일러|에어컨|변기|수전|싱크|욕실|인테리어|리모델링|전기\s*공사|청소|이사|용달|촬영|스냅|케이터링|출장\s*뷔페|뷔페|도시락|케이크|떡|다과|답례품|꽃다발|화환|화분|번역|제작|맞추|맞춤|주문\s*제작|수선|세탁|가공|용접|블라인드|커튼|대관|대여|과외|레슨|부품|방충망|유리|판금|타이어|브레이크|엔진오일/;
const WORK_ZH =
  /印|貼紙|贴纸|不干胶|橫額|横幅|海[报報]|名片|[传傳][单單]|[画畫]册|菜[单單]|招牌|[灯燈]箱|易拉[宝架寶]|展架|背景板|T恤|t恤|班服|工[作]?服|[围圍]裙|帽|[刺绣繡]|[马馬]克杯|帆布袋|徽章|[奖獎][牌杯]|包[装裝]|彩盒|LOGO|logo|[设設][计計]|定做|定制|[订訂][做制製]|修|[换換]|安[装裝]|[装裝]修|[刷粉]漆|刷[墙牆]|防水|漏|空[调調]|水管|[马馬]桶|[门門][锁鎖窗]|保洁|清[洁潔]|打[扫掃]|搬|牌|刻|拍[摄攝照]|攝影|摄影|跟拍|到[会會]|茶歇|自助餐|外[卖賣]|盒[饭飯]|便當|蛋糕|甜品|花[束篮籃]|翻[译譯]|校[对對]|焊|加工|地坪|吊[顶頂]|窗[帘簾]|[沙]发|租|[网網]站/;

// ---------------------------------------------------------------- the asking sentence

const YOU = "(?:you|u|ya|y['’]?all|you\\s+guys)";
const CAN_YOU = `(?:(?:can|could|would|will)\\s+${YOU}|(?:are|would)\\s+you\\s+(?:be\\s+)?able\\s+to|(?:please|pls|plz|kindly)|would\\s+it\\s+be\\s+possible\\s+(?:for\\s+you\\s+)?to|any\\s+chance\\s+you\\s+(?:can|could)|(?:grateful|appreciate\\s+it|great|helpful|lovely)\\s+if\\s+you\\s+could)(?:\\s+(?:please|pls|plz|possibly|maybe|also|just|kindly|quickly|be\\s+able\\s+to)){0,2}`;
const SUM =
  "(?:quotes?|quotations?|estimates?|bids?|prices?|pricing|ballpark|costs?|rates?|fees?|charges?)";
const HAND =
  "(?:send|give|get|provide|share|email|text|shoot|tell|work\\s+up|put\\s+together|prepare|submit|do|draw\\s+up|throw|drop)";
/** Up to n words that open no new clause. */
const words = (n: number) =>
  `(?:\\s+(?!(?:if|because|since|after|once|when|which|who|and\\s+then)\\b)[^\\s,;:!?()]+){0,${n}}`;
// "that", "me on that", a person or a passage: words to repeat, not work to price.
const NOT_WORDS = `(?!\\s+(?:(?:me|us|him|her|them)\\s+(?:on|in|as|saying)\\b(?!\\s+(?:(?:a|an|some|new|these|the\\s+following|about)\\b|\\d))|(?:that|him|her|them)\\b|(?:from|where|what)\\b|.*\\b(?:said|saying|says|number|reference|ref|code|line|passage|verse|paragraph|article|chapter|statement|words|email|exactly|verbatim|accurately|directly\\s+in)\\b))`;

/** A quote, a price or an estimate asked to be handed over: its deadline is the answer's. */
const HAND_OVER_EN = [
  `${CAN_YOU}\\s+(?:re-?)?quote\\b${NOT_WORDS}(?=\\s+\\S)`,
  `${CAN_YOU}\\s+${HAND}(?:\\s+(?:me|us))?${words(5)}\\s+${SUM}\\b`,
  `${CAN_YOU}\\s+(?:price|cost)\\s+(?!(?:is|are|was|will|match|in|the\\s+(?:risk|options?))\\b)\\S`,
  // "Could you come take a look and provide a written estimate"
  `${CAN_YOU}${words(9)}\\s+${HAND}(?:\\s+(?:me|us))?${words(3)}\\s+(?:quote|quotation|estimate|bid)\\b`,
  `${CAN_YOU}\\s+${HAND}(?:\\s+(?:me|us))?${words(2)}\\s+(?:how\\s+much|what)${words(12)}\\s+(?:costs?|runs?|charge|go(?:es)?\\s+for)\\b`,
  `\\b(?:trouble|bother)\\s+you\\s+for${words(3)}\\s+${SUM}\\b`,
  "\\b(?:i|we)\\s+(?:just\\s+|also\\s+)?need\\s+(?:pricing|prices|quotes)\\s+(?:for|on)\\b",
  `^${CAN_YOU}\\s+send\\s+(?:me|us)\\s+your\\s+best\\s+(?:number|price)\\b|^send\\s+(?:me|us)\\s+your\\s+best\\s+(?:number|price)\\b`,
  "\\b(?:quote|estimate|ballpark)\\s+(?:for\\s+\\S+\\s+(?:\\S+\\s+){0,5})?would\\s+be\\s+(?:appreciated|great|helpful|lovely)\\b",
  "\\bwhat\\s+(?:i|we)\\s+should\\s+expect\\s+to\\s+pay\\b",
  // "Quote pls" and the like, after the job
  "^(?:(?:a\\s+)?quote|price)\\s+(?:please|pls|plz)$|^(?:please\\s+)?quote\\s+me(?:$|\\s+(?:for|and)\\b)|,\\s+quote\\s+me\\b|\\bhit\\s+me\\s+with\\s+(?:a|your)\\s+(?:quote|price)\\b",
  "\\b(?:would|do)\\s+you\\s+mind\\s+(?:quoting|pricing)\\b",
  `${CAN_YOU}${words(9)}\\s+and\\s+(?:quote|price)\\s+(?:it|this|that|me|us|to|for)\\b`,
  `\\b(?:kindly|please)\\s+(?:furnish|supply|forward)${words(4)}\\s+(?:quote|quotation|estimate|prices?)\\b`,
  `\\b(?:writing|like|wish)\\s+to\\s+request${words(3)}\\s+(?:quote|quotation|estimate|prices?)\\b`,
  "\\b(?:i|we)(?:\\s+would|['’]d)\\s+(?:really\\s+)?(?:love|like|appreciate)\\s+(?:a|your)\\s+(?:quote|quotation|estimate)$",
  `^if\\s+you\\s+could\\b${words(6)}\\s+(?:send|give|do)(?:\\s+(?:me|us))?${words(2)}\\s+(?:quote|quotation|estimate|price)\\b`,
  "\\b(?:a|your)\\s+(?:quote|quotation|estimate)\\b.{0,60}\\bwould\\s+be\\s+(?:much\\s+|greatly\\s+|very\\s+)?(?:appreciated|great|helpful|lovely)\\b",
  "\\bdo\\s+you\\s+have\\s+(?:a|any)\\s+(?:\\S+\\s+)?price\\s+list\\b",
  "^quote\\s+(?:please|pls|plz)\\s+(?:for|on)\\b|^(?:quote|estimate|pricing)\\s+(?:needed|request)\\b",
  `${CAN_YOU}\\s+(?:let\\s+(?:me|us)\\s+know|tell\\s+(?:me|us)|advise)${words(4)}\\s+(?:${SUM}|how\\s+much|what${words(12)}\\s+(?:cost|run|charge|be))\\b`,
  `^(?:(?:hi|hey|hello)\\s+)?(?:send|give|get|shoot|text|email|throw)\\s+(?:me|us)\\s+(?:over\\s+)?(?:a|an|your|some)${words(3)}\\s+${SUM}\\b`,
  `^(?:let\\s+(?:me|us)\\s+know|lmk|tell\\s+(?:me|us))\\s+(?:how\\s+much|what${words(12)}\\s+(?:cost|run|charge)|(?:the|your)${words(1)}\\s+${SUM})\\b`,
  `\\b(?:i|we)(?:\\s+would|['’]d)?\\s+(?:(?:really|just|also)\\s+)?(?:need|want|like|love|appreciate)(?:\\s+to\\s+(?:get|have|request|receive|see))?\\s+(?:a|an|some)${words(2)}\\s+(?:quote|quotation|estimate|bid|price|pricing)\\s+(?:for|on|to)\\b`,
  `\\b(?:looking|hoping)\\s+(?:for|to\\s+get)\\s+(?:a|an|some)${words(2)}\\s+(?:quote|quotation|estimate|bid|price|pricing)\\b`,
  `\\b(?:can|could|may)\\s+(?:i|we)\\s+(?:please\\s+)?(?:get|have)\\s+(?:a|an|some|your)${words(2)}\\s+(?:quote|quotation|estimate|bid|price|pricing)\\b`,
  `^(?:need|looking\\s+for|after|want)\\s+(?:a|an|some)${words(2)}\\s+(?:quote|quotation|estimate|bid|price|pricing)\\b`,
];
/** A question for the price: a date in it is when the job is needed. */
const HOW_MUCH_EN = [
  "\\bhow\\s*much\\s+(?:would|will|does|do|might|is|are)\\b(?=.*\\b(?:be|cost|charge|run|set|for|to|need|want|each)\\b)",
  "\\bhow\\s*much\\s+(?:is|are)\\s+(?:(?:a|an|your)\\b|\\d)",
  `\\bhow\\s*much\\s+(?:do\\s+|would\\s+|d['’]?)?${YOU}\\s+(?:charge|want)\\b`,
  "\\bhow\\s*much\\s+(?:per|each|a)\\s+(?!(?:year|month|week|hour|day)\\b)\\S",
  "\\bwhat\\s+(?:would|will|does)\\s+(?:\\S+\\s+){1,5}come\\s+to\\b",
  "\\bwhat\\s+you(?:['’]d|\\s+would)\\s+(?:want|charge|ask)\\s+(?:per|for)\\b",
  "\\bhow\\s+do\\s+your\\s+prices\\s+work\\b|\\bknow\\s+your\\s+(?:\\S+\\s+)?(?:fees?|prices?|rates?)\\b",
  "\\bhow\\s*much\\s+should\\s+(?:i|we)\\s+(?:budget|set\\s+aside|expect|plan)\\b",
  "\\bhow\\s*much\\s+(?:extra\\s+)?(?:for|to)\\s+\\S",
  "\\bhow\\s*much\\s*(?:[?]|$|(?:and|n|&)\\s+(?:how|when|do|can)\\b)",
  `\\bwhat\\s+(?:would|will|do|does|might)\\s+(?:${YOU}(?:\\s+(?:usually|normally|typically|guys))?\\s+(?:charge|want\\s+for|hit\\s+me)|(?:(?:it|that|this|those|these|something|one|an?|the)\\b|\\d)${words(12)}\\s+(?:cost|run|come\\s+to|set\\s+(?:me|us)\\s+back))\\b`,
  `\\bwhat(?:['’]?s|\\s+is|\\s+are|\\s+would)\\s+(?:be\\s+)?(?:the|your|ur)${words(2)}\\s+(?:prices?|pricing|costs?|rates?|fees?|charges?)\\b(?:\\s+be\\b)?(?=\\s*(?:$|,)|\\s+(?:for|on|to|per|be|if|and|with|of\\s+(?:a|an|\\d))\\b)`,
  "\\bwhat(?:['’]?s|\\s+is)\\s+(?:the\\s+damage\\b|(?:that|this|it)\\s+(?:gonna|going\\s+to)\\s+(?:cost|run|set)\\b)",
  "^(?:total\\s+)?(?:cost|price)$",
  `\\b(?:wondering|curious|like\\s+to\\s+know|love\\s+to\\s+know|need\\s+to\\s+know|idea\\s+of|sense\\s+of)\\s+(?:how\\s+much|what)(?:\\s+${YOU}(?:\\s+would|['’]d)?\\s+charge|${words(12).slice(0, -6)}{1,12}(?:\\s+might|\\s+would)?\\s+(?:cost|run|be))\\b`,
  "^(?:rough\\s+|ballpark\\s+)?(?:price|pricing|cost|quote|estimate)\\s+(?:for|on|to)\\s+(?!.*\\b(?:is|are|was|were|has|have|will|attached|below|approved|accepted|ready|sent|paid)\\b)\\S",
];
const handOverEn = any(HAND_OVER_EN);
const howMuchEn = any(HOW_MUCH_EN);
/** The same words, asking something else. */
const NOT_ASKING_EN = any([
  "\\bguess\\s+how\\s+much|\\bhow\\s*much\\s+(?:more\\s+|extra\\s+)?(?:time|notice|longer|space|room|storage|detail|experience|do\\s+(?:i|we)\\s+owe|is\\s+(?:left|due|owed|outstanding)|did|was|were|have|has|of|we|they|i)\\b",
  "\\b(?:cost|charge[ds]?|run|set)\\s+you\\b|\\b(?:did|have)\\s+(?:you|they|we)\\b.*\\b(?:pay|paid|cost|charge)|\\b(?:you|they|we)\\s+(?:paid|pay|charged)\\b",
  "\\bestimates?\\s+(?:of|for|on)\\s+(?:when|how\\s+(?:long|many|soon)|days|time|hours|arrival|(?:the\\s+)?delivery|the\\s+(?:time|timeline|hours|date))|\\b(?:time|delivery|arrival)\\s+estimate",
  "\\b(?:you\\s+(?:sent|gave|quoted|mentioned)|we\\s+(?:sent|gave|quoted|agreed)|already\\s+(?:sent|quoted)|(?:sent|gave)\\s+(?:me|us|them|him|her))\\b(?!.*\\b(?:revised|updated|new)\\b)",
  // Someone else asked, and this mail tells of it
  "\\b(?:he|she|they|someone|somebody|(?:a|one|another|the)\\s+(?:lady|guy|man|woman|caller|walk-in|neighbou?r))\\s+(?:just\\s+)?(?:asked|asking|asks|wants|wanted|called|was\\s+asking)\\b",
  "\\b(?:re-?send|send\\b.{0,30}\\bagain)\\b",
  "\\b(?:thanks?|thank\\s+you)\\s+(?:so\\s+much\\s+)?for\\s+(?:sending|the|your|getting)\\b",
  "\\b(?:to|for)\\s+(?:the|this|our|your|a)\\s+(?:client|customer)s?\\b|\\b(?:client|customer)\\s+(?:a|an|the)\\b",
  // A price somebody else is to name
  "\\b(?:quotes?|quotations?|estimates?|bids?|prices?|pricing)\\s+from\\s+(?:the|a|an|our|another|other|some|two|three|different)\\s+(?!.*\\bto\\s+(?:the|a|our|my)\\b)|\\b(?:ask|tell|call|email|contact|chase)\\s+(?:the|our|that|another)\\s+(?:\\S+\\s+){1,3}(?:to|for|and|what|how)\\b",
  "\\b(?:how\\s*much|what)\\s+(?:do|does|did|will|would)\\s+(?!(?:you|u|ya|y['’]?all|your|it|this|that)\\b)(?:\\S+\\s+){1,5}(?:charge|charging|ask|asking|want)\\b",
  "\\b(?:get|ask|find)\\s+(?:me\\s+|us\\s+)?(?:a|the|some)\\s+(?:\\S+\\s+)?(?:quote|quotation|estimate|bid|price|pricing)\\s+from\\s+(?!you)",
  // What it has cost
  "\\b(?:so\\s+far|to\\s+date)\\b|\\bwhat\\s+(?:did|was|were|had)\\b|\\b(?:ended\\s+up|used\\s+to)\\s+(?:cost|pay|charg)|\\bwant\\s+to\\s+(?:spend|put\\s+in)\\b",
  "\\b(?:would|do)\\s+you\\s+(?:like|want)\\s+(?:me|us|a|an|to)\\b|\\bif\\s+you(?:['’]d|\\s+would)?\\s+(?:like|want|need)\\s+(?:me|us|a|an|to)\\b",
]);
const NOT_ASKING_KO =
  /(?:얼마|가격|비용)[^.?!]{0,10}\s아(?:세요|시나요)|얼마(?:나)?\s*(?:나왔|들었|하셨|주셨|내셨|썼)|(?:에|에서|한테|에게|에다|께)\s*(?:[가-힣]+\s+){0,2}(?:견적서?|단가|가격|비용)(?:을|를)?\s*(?:좀\s*)?(?:요청|의뢰|문의|확인)\s*(?:해서|한\s*(?:후|다음|뒤)|해\s*(?:주|줘|달))|(?:견적서?|단가|가격|비용)(?:을|를)?\s*(?:좀\s*)?(?:받아|물어|알아)(?:서|\s*봐|\s*보고)?\s*(?:주|줘|알려|공유|전달)|얼마(?:나)?\s*(?:걸리|오래|남|전|안\s|되지\s*않|든지|동안|있다|만에|였|했|받았|냈|줬|주고)|얼마\s*(?:전|안|후)|(?:손님|고객|분|아저씨|아주머니)(?:이|께서|들이)?\s[^.?!]{0,20}(?:물어|물으|문의하|여쭤보)|재발송|다시\s*(?:한\s*번\s*)?보내|주셔서|(?:보내|알려|말씀해|안내해|제시해)\s*주신|던가요|더라|(?:이|가|은|는)\s*승인|취소|필요\s*없|안\s*주셔도|부탁\s*드렸|드립니다만|드리겠습니다|드릴까요|드려요\s*$|보내\s*드(?:렸|립|려)|(?:주신|받은|보내신|드린|안내드린)\s*(?:견적|가격|금액|단가)/;
const HAND_OVER_KO =
  /견적(?:서)?(?:이랑|이라도|하고|과|도)?\s[^.?!]{0,16}(?:부탁|답장|회신)|견적\s*(?:나오나|가능|받아\s*볼)|(?:비용|금액)[^.?!]{0,16}말씀해\s*주|(?:견적서?|단가표?|금액|가격|비용|총액|예산)(?:을|를)?\s[^.?!]{0,16}(?:보내|알려|말씀해|정리해)\s*(?:보내\s*)?주|얼마\s*정도인지|(?:견적|견젹|단가|가격|비용|금액|요금|총액|수리비|시공비|제작비|작업비|촬영비|인쇄비)(?:서|표|대)?(?:을|를|이|가|은|는|도|만)?\s*(?:(?:좀|한번|한\s*번|대략|먼저|각각|혹시|바로|다시|같이|함께)\s*){0,2}\s*(?:부탁|요청\s*드|의뢰\s*드|알려|보내\s*주|주세요|주실|주시|내\s*주|뽑아|잡아\s*주|불러|받아\s*볼|받아\s*보|받고\s*싶|알고\s*싶|알\s*수|좀(?:요)?[~\s]*$|요[~\s]*$|송부|안내\s*부탁|가늠|회신|산출해|문의\s*드|문의\s*합|문의\s*드려|여쭤|궁금|가능할까)|얼(?:만지|마(?:인지|나|쯤|정도|예요|일지|면)?)[^.?!]{0,16}(?:알려\s*주|말씀해\s*주|[답톡]\s*(?:주|부탁)|(?:문자|메일)\S*\s*(?:\S+\s+)?주|연락\s*(?:주|부탁)|회신|궁금|여쭤|알\s*수\s*있)/;
const HOW_MUCH_KO =
  /얼마로\s*(?:해|계산)|얼마에\s*(?:해|가능)|(?:당|단위로)\s*(?:\S+으?로\s*)?받으시|어느\s*정도\s*예산|^(?=.*\d).*(?:견적|단가|가격|비용|금액)\s*$|총액은요|얼마(?:예요|에요|에여|인가요|일까요|죠|지요|입니까|인지요|나\s*(?:하|드|들|나오|나올|될|되|받|예요)|면\s*(?:되|돼|될|가능|할)|\s*(?:정도|쯤)?\s*(?:해요|잡으면|생각하면|들고\s*가|하나|하는지|하나요|할까요|드나|들까|드는지|나오|될까|되나|돼요|받으|에\s*(?:가능|해|되)))|(?:견적|단가|가격|비용|금액|요금|가격대|수리비|시공비|제작비|예산)(?:이|가|은|는|을|를)?\s*(?:대략|보통|대충)?\s*(?:어떻게|어느\s*정도|얼마)/;
const NOT_ASKING_ZH =
  /(?:[让讓叫向跟找]|[请請](?![问問])|(?<![请請想])[问問])[^，。？\n您你贵貴我]{1,8}(?:[厂廠店商]家?|公司|那[边邊]|[师師]傅)[^，。？\n]{0,4}(?:[报報估询詢要问問][个個一]?下?[价價])|^(?!.*(?:[这這]次|再|[现現]在))(?=.*(?:上[周次个個]|昨[天晚]|[当當][时時]|那天)).*多少|[卖賣]了多少|[隔旁]壁|[问問][^，。？\n您你]{0,3}(?:[厂廠店]家|供[应應]商)|知道[吗嗎]|知不知道|到[时時]候|推掉|^\d+[.、]|告[诉訴][他她]|[位个個人]\S{0,6}[问問]|[给給][您你][发發报報][过過了]|考[虑慮]得|[给給][您你][^，。]{0,4}[报報估]|收到了|可以接受|没问题|沒問題|就按|[搵找]我[哋们們]|之[后後]可能|到底|[发發]了[报報]|想多|[费費]用按|已[经經]?[报報]|多少(?:年|天|人|小时|時間|时间|次了|分)|不管多少|多少都|多少会|多少有|花了多少|[付给]了多少|[买買]的|[报報][价價](?:已|如下|[见見]|在附件|[单單]在)|(?:附上|附件是|[发發]给您|[发發]給您|奉上).{0,8}[报報][价價]|[给給]客[户戶].{0,6}[报報][价價]/;
const PRICE_ZH =
  "(?:[报報估定][个個一]?[价價](?:[单單]|函|表)?|[价價](?:格|[钱錢]|位)|[费費]用|收[费費]|[单單][价價]|[总總][价價]|quotation|quote)";
const HAND_OVER_ZH = new RegExp(
  `(?:[请請]|麻[烦煩]|能|可以|可否|方便|[帮幫]|想要|需要|希望|敬[请請]|[烦煩][请請]|[给給]|[发發]|[报報]|出|回[复覆復]|告[诉訴]|[讲講])[^。？！?!]{0,24}${PRICE_ZH}|[报報][个個](?:[价價]|[数數])|[给給我]*[个個][准實实]?[价價數数]|[给給]我?[个個一][^。？！?!]{0,4}(?:[价價]|[数數])|${PRICE_ZH}[^。？！?!]{0,12}(?:[发發][给給]?我|[给給]我|告[诉訴]我|回[复覆復]|是?多少|幾多|怎[么麼]|[吗嗎]|如何)|多少(?:[钱錢])?[^。？！?!]{0,8}(?:告[诉訴]我|[说說]一下|[给給]我)`,
  "i",
);
const HOW_MUCH_ZH =
  /多少[钱錢]|[几幾][钱錢]|幾多|(?:要|得|需要|大概|一共|[总總]共|下[来來]|[个個件平张張本套次份人只])\s*多少|(?:[准準][备備]|抓|留)\s*多少[预預]?算?|怎[么麼](?:[个個])?(?:收|算|[卖賣])|多少(?:一|[呀啊呢]?[？?]?\s*$)|啥[价價]|什[么麼][价價]|(?:花|落在)多少|[估算核][一个個]?[^，。？]{0,3}[价價數数]|點收|点收/;

// ---------------------------------------------------------------- another kind of mail

const OTHER_MAIL_EN = any([
  // a seller, a pitch, a list
  "\\bunsubscribe\\b|\\bwe\\s+(?:offer|provide|specialize|supply|can\\s+(?:offer|quote|save|beat)|would\\s+love\\s+to\\s+(?:quote|earn)|help\\s+(?:businesses|companies|shops))\\b|\\b(?:our|new)\\s+(?:catalog(?:ue)?|price\\s+list|spring|summer|fall|winter|rates|prices)\\b.*(?:\\b(?:attached|starts?|starting|effective|from|is\\s+out)\\b)|\\bfree\\s+(?:quote|estimate|consultation|trial)\\b|\\b\\d+%\\s+off\\b|\\bpromo\\s+code\\b|\\bbook\\s+a\\s+(?:demo|call)\\b|\\b(?:shop|order|buy)\\s+now\\b|\\bi(?:['’]m|\\s+am)\\s+(?:reaching\\s+out|with|from)\\b.*\\b(?:help|offer|supplier|solutions)\\b",
  // a price already given or accepted
  "\\b(?:here(?:['’]s|\\s+is|\\s+are)|attached\\s+(?:is|are|please\\s+find)|please\\s+find|i(?:['’]ve|\\s+have)\\s+attached|see\\s+attached|below\\s+is)\\b.{0,40}\\b(?:quote|quotation|estimate|invoice|proposal|pricing|prices?)\\b|\\b(?:quote|quotation|estimate|proposal|price)\\s+(?:is\\s+)?(?:valid|good)\\s+(?:for|until|through)\\b|\\byour\\s+total\\b|\\bas\\s+(?:you\\s+)?requested\\b|\\bthanks?\\s+(?:you\\s+)?for\\s+(?:your\\s+(?:order|inquiry|enquiry|interest|purchase)|asking|reaching\\s+out)\\b|\\b(?:accept|approve|go\\s+with|decline)\\s+(?:the|your)\\s+(?:quote|estimate|proposal)\\b",
  // money of another kind
  "\\b(?:(?:on|for|in|your|the|this)\\s+invoice|invoice\\s*(?:#|no|number|\\d)|overdue|past\\s+due|statement|amount\\s+due|receipt|refund|tax\\s+return|mortgage|premium|insurance|policy|salary|per\\s+hour\\s+does|hourly\\s+pay|does\\s+the\\s+job|position|vacancy|resume|cv\\s+attached|stocks?\\s+price|shares|tuition|ticket\\s+price|admission|survey|questionnaire)\\b",
  // words to be printed, not work to be priced
  "\\b(?:journalist|reporter|newspaper|magazine\\s+article|interview|press\\s+release|blog\\s+post|podcast|testimonial|the\\s+article|my\\s+article|the\\s+piece|dissertation|thesis)\\b",
  // colleagues
  "\\b(?:hi|hey)\\s+team\\b.*\\b(?:our\\s+(?:client|customer)|budget\\s+meeting)|\\b(?:before|when)\\s+(?:i|we)\\s+(?:send|quote)\\s+(?:it\\s+)?(?:to\\s+)?(?:the|them)\\b|\\bthe\\s+(?:client|customer)\\s+(?:is|wants|asked|needs|called|wrote)\\b|\\bour\\s+supplier\\s+(?:sent|quoted|says)\\b|\\b(?:next|this)\\s+(?:year|quarter)['’]s\\s+budget\\b|\\bq[1-4]\\s+budget\\b|\\bbudget\\s+(?:for\\s+(?:next|this)\\s+(?:year|quarter)|meeting|round|planning|sheet)\\b|\\bwhat(?:['’]s|\\s+is)\\s+your\\s+budget\\b|\\bexpense\\s+(?:report|claim|form|sheet)|\\btravel\\s+expenses?\\b|\\breimburs|\\b(?:claim|fil|submit|settl|do)(?:e|ing)?\\s+(?:(?:my|our|the|your)\\s+)?expenses\\b",
  // people sharing a purchase
  "\\bpay\\s+you\\s+back\\b|\\bmy\\s+(?:share|half|treat)\\b|\\bsplit\\s+(?:it|the\\s+(?:cost|bill))\\b|\\bchip(?:ping)?\\s+in\\b|\\bowe\\s+you\\b|\\bi(?:['’]ll|\\s+will)\\s+(?:pay|cover)(?:\\s+(?:for\\s+)?(?:it|that|this|half))?\\s*(?:$|[\\n.,!])",
  // a newsletter that asks its reader a question
  "\\b(?:read\\s+(?:more|our|the\\s+full)|learn\\s+more|click\\s+(?:here|below)|find\\s+out\\s+(?:more|in|today|now|here|how\\s+much\\s+you)|in\\s+(?:your\\s+)?browser|our\\s+(?:guide|blog|readers|experts)|this\\s+(?:week|month)['’]s\\s+(?:newsletter|issue)|you\\s+(?:could\\s+)?save)\\b",
  // a supplier about its own quote
  "\\b(?:on|about|with|regarding|receive|received|got|see|seen|saw|review|reviewed|consider|considered)\\s+(?:our|my)\\s+(?:\\S+\\s+)?(?:quote|quotation|estimate|proposal|offer|bid|prices?|pricing)\\b|\\b(?:we|i)(?:['’]ll|\\s+(?:can|could|will))\\s+(?:then\\s+)?(?:quote|price)\\b|\\bso\\s+(?:that\\s+)?(?:we|i)\\s+can\\s+(?:prepare|finish|finali[sz]e|update|send)\\s+(?:you\\s+)?(?:our|the|your|a)\\s+(?:\\S+\\s+)?(?:quote|quotation|estimate|proposal|offer)\\b",
]);
const OTHER_MAIL_KO =
  /\(광고\)|\[광고\]|수신\s*거부|무료\s*(?:견적|상담|체험)|(?:\d+%|특별|파격|오픈|시즌)\s*할인|할인\s*(?:이벤트|행사|쿠폰)|이벤트\s*(?:안내|중)|저희\s*(?:제품|서비스)를?\s*(?:소개|제안)|제안\s*드립니다|(?:견적서?|단가표?|가격표?)(?:를|을)?\s*(?:첨부|송부|보내|안내|전달)\s*(?:드립니다|드려요|드렸|합니다|해\s*드|드리오니)|요청하신\s*(?:견적|자료)|문의\s*(?:주셔서|해\s*주셔서|하신)|청구서|세금계산서|미납|연체|입금\s*(?:확인|부탁|바랍)|결제\s*(?:완료|금액|내역)|영수증|보험료|대출|관리비|월세|임대료|연봉|급여|시급|채용|이력서|지원\s*(?:합니다|드립니다)|설문|인터뷰|기사에|기자입니다|단가\s*(?:인상|조정|변경)|가격\s*(?:인상|조정|변경)|다른\s*(?:업체|곳|데)(?:와|로|랑|에서)\s*(?:진행|하기로|결정)|거래처에|고객(?:님|사)?(?:이|께서|한테|에게)\s|견적(?:대로|으로)\s*(?:진행|결정)|진행\s*(?:하겠습니다|할게요|부탁)|얼마\s*(?:주고|에\s*(?:샀|했))|(?:내|제)가\s*(?:살|낼|쏠|보낼|드릴)게|내\s*몫|반\s*(?:씩|낼|내)|씩\s*(?:걷|모으|낼)|부서별|결산|전문가가|반반|더치\s*페이|경비\s*(?:정산|처리|청구)|정산\s*(?:중|해야|하려|때문|용)|출장\s*(?:때|갔|다녀)|(?:내년|올해|부서|팀)(?:도)?\s[^.?!\n]{0,12}예산|예산\s*(?:안|마감|편성|회의)|지금\s*바로|클릭|구독|자세히\s*보기|알아보세요|만나보세요|(?:매장|홈페이지|앱|아래)에서\s*(?:바로\s*)?확인|얼마나\s*(?:아낄|절약)|(?:견적서?|단가표?|제안서)[^.?!\n]{0,8}(?:검토|확인)\s*(?:해\s*)?(?:보셨|하셨|되셨)|보내\s*드린[^.?!\n]{0,10}(?:견적|단가|제안|금액)|(?:견적서?|단가)(?:을|를)?\s*드리(?:려면|기)|산출해\s*드|견적에\s*(?:들어|포함|반영)|(?:견적서?|단가|가격)[^.?!\n]{0,12}드리겠습니다/;
/** Plain speech between friends and family; nobody writes to a business so. */
const CASUAL_KO =
  /(?:(?:살|낼|줄|할|갈|볼|쏠|보낼)게|얼마(?:야|니|냐)|(?:했|었|았|였|샀|갔|왔|됐|있|없|같|줬|냈|봤)(?:어|아|니|냐)|사다\s*줘|[거이]야|하니)[\s?!~.,…ㅋㅎㅠ^]*$/m;
const OTHER_MAIL_ZH =
  /退[订訂]|[优優]惠|促[销銷]|限[时時]|特[价價]|折起|新品|[诚誠]邀|免[费費][报報估][价價]|我(?:司|[们們])(?:是|[专專][业業]|提供|主[营營])|(?:附上|附件[为為是]|[请請]查收|奉上|如下).{0,12}[报報][价價]|[报報][价價][^。]{0,8}(?:如下|[请請]查收|附件|有效)|按[您你]的要求|需要的[话話]我|[给給][您你][做出][^，。]{0,3}[报報][价價]|[价價][^，。]{0,3}(?:可以接受|能接受|没问题)|感[谢謝](?:[您你]的)?(?:[询詢]|[来來]|咨|惠)|[发發]票(?!吗|嗎|么)|[账賬帳][单單]|欠款|逾期|付款|已[付支]|收据|保[险險][费費]|[贷貸]款|房租|物[业業][费費]|工[资資]|薪|[应應]聘|[简簡][历歷]|面[试試]|[问問]卷|采[访訪]|[记記]者|[调調][价價]|[涨漲][价價]通知|客[户戶](?:那[边邊])?[问問想要催]|[内內]部|[预預]算表|股[价價票]|我[来來][付出]|我(?:[请請]客|[出付][钱錢])|[转轉][给給]?你|[还還][给給]?你|AA制?|[平分][摊攤]|我那份|一人一半|每人出|[凑湊][钱錢]|各[个個]?部[门門]|[专專]家|[价價]格?(?:合适|合適|可以|行)[吗嗎]|[报報][价價][^，。\n]{0,4}[觉覺]得|在?做[报報][销銷]|[报報][销銷](?:[单單表用]|有)|差旅|明年[^。\n]{0,8}[预預]算|(?:整理|[编編]制|部[门門])[^。\n]{0,6}[预預]算|[点點][击擊]|[扫掃][码碼]|了解更多|查看[详詳]|立即(?:[购購]|下[单單]|[预預][约約]|[领領])|[关關]注我|[订訂][阅閱]|全[场場]|省(?:下)?多少|[发發][给給][您你]的[报報估]|上[周次][^。\n]{0,4}[报報][价價][^。\n]{0,4}(?:看|收到|考)|以便[^。\n]{0,8}[报報][价價]/;

/**
 * More of another kind, by what the mail is about: a quote wanted later or not
 * at all, a price somebody else is asked for, a rate for a list of suppliers or
 * for resale, a sum settled inside a company, an estimate of software work, and
 * a price named in the past.
 */
const OTHER_TALK_EN = any([
  "\\bno\\s+(?:job|work|project)s?\\s+(?:at\\s+the\\s+moment|yet|right\\s+now|for\\s+now|planned)\\b|\\b(?:no\\s+need|not\\s+asking|don['’]?t\\s+need)\\b.{0,24}\\b(?:quote|price|estimate)\\b|\\bnothing\\s+(?:to\\s+do|needed|for\\s+you\\s+to\\s+do)\\b",
  "\\b(?:roster|white[-\\s]?label|resell(?:er|ing)?|outsourc\\w*|subcontract\\w*|(?:supplier|vendor|freelancer)\\s+(?:list|pool|database|form)|partner(?:ing)?\\s+with)\\b",
  "\\b(?:ring|phone|check\\s+with|speak\\s+to|talk\\s+to)\\s+(?:the|our|that|another)\\s+(?:\\S+\\s+){1,3}(?:to|for|and|what|how|about)\\b",
  "\\b(?:bug|sprint|backlog|story\\s+points?|pull\\s+request|repo|deploy\\w*|refactor\\w*|feature\\s+(?:request|work))\\b|\\bcosts?\\s+breakdown\\b|\\bbreakdown\\s+of\\s+(?:the\\s+)?costs?\\b",
  "\\bhow\\s*much\\s+(?:the|your|her|his|their|our|my|that|those|it|everything)\\b[^?.!\\n]{0,40}\\b(?:was|were|came\\s+to|(?<!\\b(?:would|will|might|could|may|should|it|to)\\s)cost(?!\\s+to))\\b",
]);
const OTHER_TALK_KO =
  /정산|(?:정해지면|정해지는\s*대로|확정되면|확정되는\s*대로|나중에|그때|추후)[^.?!\n]{0,20}견적|(?:부탁|요청|문의)(?:을|를)?\s*드릴\s*(?:것|거|예정|수도)|(?:봄|여름|가을|겨울|내년|하반기|상반기|다음)\S*\s+다시\s|지금은?\s[^.?!\n]{0,12}(?:안\s*하셔도|하실\s*일|필요\s*없)|(?:견적|가격|비용)\S*\s*(?:지금\s*|아직\s*)?(?:필요\s*없|안\s*주셔도)|(?:업체|가게|회사|거래처|공장|센터|매장|사장님|기사님|업자)(?:에|에서|한테|께)\s[^.?!\n]{0,40}(?:물어|알아|문의해|받아)\s*(?:봐\s*|보고\s*|다\s*)?(?:주|줘)|검토(?:는|를)?\s*(?:해\s*)?보셨|제휴|재판매|리셀|등록만|당장\s*(?:일|건|작업)(?:은|이)?\s*없|(?:작가|업체|협력사|프리랜서)\s*(?:풀|명단|리스트|목록)|(?:얼마|가격|금액|단가|견적|비용)[^.?!\n]{0,14}(?:셨|했|었|았|였|됐|렸|갔|왔|샀|냈)(?:어|나|죠|지|는지|던|더)/;
const OTHER_TALK_ZH =
  /先不(?:用|急着|需要)|[现現]在(?:[还還])?不(?:用|需要|要)|[暂暫][时時]?(?:先)?不(?:用|需要|要)|什[么麼]都不用|(?:下半年|明年|春天|夏天|秋天|冬天|以[后後]|到[时時]|定下[来來]|定了)[^，。？\n]{0,6}(?:再|[会會]|要)[^，。\n]{0,6}[您你][^。\n]{0,10}[报報]|[给給][^，。\n您你我]{1,10}打[个個]?[电電][话話]|[问問][问問](?!.{0,2}[您你])|(?:[问問]一下|[联聯][系繫])[^，。\n您你]{0,8}供[应應]商|有[兴興]趣[^。\n]{0,4}(?:回|[联聯]|告)|[给給][您你][发發][^，。\n]{0,8}[报報][价價]|[帮幫][您你](?:重|[设設]|做|改|[优優]|提)|[价價]格?(?:很|非常|也)?(?:[实實]惠|[优優])|代理|[转轉]售|[经經][销銷]|合作[伙夥]伴|[给給][了过過]我?[^，。\n]{0,3}[报報][价價]|[决決]定(?:找|[选選]|用)|(?:另外|[别別]的?|其他)一?家(?:做|了|合作)|(?:最[后後]|之前|[当當][时時]|上次)[^，。？\n]{0,8}(?:定|[报報]|[开開]|[谈談])的|定的(?:什[么麼]|多少)|油[费費]|[会會][计計]|\d+月(?:份)?的[^，。\n]{0,8}[费費]|押金|[退返][^，。\n]{0,3}[给給]我|[读讀]者|引用|[这這]句[话話]/;

/** Asks for a quote by name and by a time, so the mail need not name the work. */
const QUOTE_BY_NAME_KO =
  /까지\s*견적서?(?:을|를)?\s*(?:좀\s*)?(?:부탁\s*드(?:립니다|려요|릴게요)|(?:보내\s*)?주(?:세요|십시오|실\s*수))/;
const HAS_KO = /[가-힣]/;
const HAS_ZH = /[\u4e00-\u9fff]/;

/** Where a client of another language than English puts the older mail. */
const HISTORY =
  /^-{2,}|^(?:发件人|寄件者|寄件人|主[题題旨]|보낸\s*사람|제목)\s*[:：]|(?:写道|寫道|작성|님이\s*작성)\s*[:：]?$/;
const ASKING_SUBJECT = /\d|[?？]\s*$|\b(?:need(?:ed)?|request)\b|부탁|요청|문의|의뢰/i;
const RETURNING = /^\s*(?:re|fwd?|aw|回[复覆復]|答[复覆復]|[转轉][发發]|회신|답장|전달)\s*[:：]/i;

/**
 * A sum of money: the mail names a price, so it is a seller's, an answer or a
 * bill far more often than a request.
 */
const SUM_OF_MONEY =
  /[$€£¥￥₩]\s*\d|\d\s*(?:dollars|bucks|usd|cents)\b|\d\s*(?:천|만|백만)?\s*원(?!형)|\d\s*[万萬千]?\s*(?:元|[块塊](?:[钱錢]|\b|[，。,]))/i;
/** A longer mail says too much around the question for word rules. */
const MAX_OWN_CHARS = 600;

/** The sentences before the older mail below them. */
export function ownSentences(all: readonly string[]): readonly string[] {
  const history = all.findIndex((line) => HISTORY.test(line));
  return history < 0 ? all : all.slice(0, history);
}

function rulesFor(text: string): readonly [RegExp, RegExp, RegExp, RegExp, RegExp, RegExp] {
  if (HAS_KO.test(text))
    return [WORK_KO, OTHER_MAIL_KO, OTHER_TALK_KO, NOT_ASKING_KO, HAND_OVER_KO, HOW_MUCH_KO];
  if (HAS_ZH.test(text))
    return [WORK_ZH, OTHER_MAIL_ZH, OTHER_TALK_ZH, NOT_ASKING_ZH, HAND_OVER_ZH, HOW_MUCH_ZH];
  return [WORK, OTHER_MAIL_EN, OTHER_TALK_EN, NOT_ASKING_EN, handOverEn, howMuchEn];
}

/** The first sentence that asks the reader for a price, or null. */
export function readPriceRequest(all: readonly string[], subject: string): PriceRequest | null {
  const body = ownSentences(all);
  // A subject asks for itself only where it opens the thread.
  const sentences =
    RETURNING.test(subject) || !ASKING_SUBJECT.test(subject)
      ? body
      : [...body, subject.replace(/[?？\s]+$/, "")];
  const text = [subject, ...sentences].join("\n");
  const [work, other, otherTalk, notAsking, handOver, howMuch] = rulesFor(text);
  if (text.length > MAX_OWN_CHARS || SUM_OF_MONEY.test(text)) return null;
  if (other.test(text) || otherTalk.test(text) || CASUAL_KO.test(text)) return null;
  if (!work.test(text) && !sentences.some((line) => QUOTE_BY_NAME_KO.test(line))) return null;
  for (const sentence of sentences) {
    if (notAsking.test(sentence)) continue;
    if (handOver.test(sentence)) return { sentence, ownDeadline: true };
    if (howMuch.test(sentence)) return { sentence, ownDeadline: false };
  }
  return null;
}
