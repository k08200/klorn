/**
 * Made-up mail for the coupon rules (mail/coupon-facts.ts). No real user's mail.
 * TUNED: written first; the rules were adjusted on them. HELD: written before the
 * rules were adjusted and scored once on the rules as they then stood. FRESH:
 * written after that and scored once too. LAST: look-alikes only, scored once
 * after the corrections FRESH asked for. FINAL: scored once on the rules after
 * the coupon's own sentence had to hand it over. RECEIPT: a coupon on a receipt,
 * the founder's own example first; the rest scored once on the rules made for it.
 */

export interface CouponCase {
  name: string;
  subject: string;
  body: string;
  list?: boolean;
  labels?: string[];
  /** What must be read; null: nothing may be kept. */
  want: {
    percent?: number;
    value?: [number, string];
    code?: string | null;
    lastDay?: string | null;
  } | null;
}

export const RECEIVED_DAY = "2026-12-30";

export const TUNED: CouponCase[] = [
  // ── Theirs ──
  {
    name: "late delivery, apology",
    subject: "Re: Order #48213 arrived late",
    body: "Hi Dana,\n\nThe replacement shipped this morning, so this one is settled.\n\nWe're sorry for the delay. Please use code SORRY15 for 15% off your next order. It is valid until January 31, 2027.\n\nMaya, Northwind Support",
    want: { percent: 15, code: "SORRY15", lastDay: "2027-01-31" },
  },
  {
    name: "store credit after a return",
    subject: "Your return is complete",
    body: "We received your return.\n\nWe've added a $25.00 store credit to your account. The credit expires on March 1, 2027.",
    want: { value: [25, "USD"], code: null, lastDay: "2027-03-01" },
  },
  {
    name: "birthday, sent to a list",
    subject: "Happy birthday, Dana!",
    body: "Your birthday coupon has been added to your account: 20% off one item.\nValid through Jan 15.",
    list: true,
    want: { percent: 20, lastDay: "2027-01-15" },
  },
  {
    name: "hotel goodwill voucher",
    subject: "Following up on your stay",
    body: "Thank you for telling us about the noise during your stay. As a goodwill gesture we'd like to offer you a €50 voucher.\nVoucher code: STAY-7F3K\nPlease redeem it by 30 June 2027.",
    want: { value: [50, "EUR"], code: "STAY-7F3K", lastDay: "2027-06-30" },
  },
  {
    name: "gift card from a colleague",
    subject: "You've received a gift card",
    body: "Sam Ellis sent you a £30 gift card.\nGift card number: 6034 is not enough, use this code: GFT9-22LM-XK71\nNo expiry date.",
    want: { value: [30, "GBP"], code: "GFT9-22LM-XK71", lastDay: null },
  },
  {
    name: "outage service credit",
    subject: "About the outage on December 12",
    body: "We apologize for the outage. We have applied a $40 service credit to your account. No action is needed.",
    want: { value: [40, "USD"], code: null },
  },
  {
    name: "review reward",
    subject: "Thanks for your review",
    body: "Thank you for your review of the desk lamp. Here is a $10 coupon for you: use code LAMP10 within 30 days.",
    want: { value: [10, "USD"], code: "LAMP10", lastDay: "2027-01-29" },
  },
  {
    name: "referral that worked",
    subject: "You have a $20 credit",
    body: "Your friend Jo signed up with your link. A $20 credit has been added to your account.\nUse it before 2027-02-28.",
    want: { value: [20, "USD"], lastDay: "2027-02-28" },
  },
  {
    name: "airline travel credit",
    subject: "Your cancelled flight KN204",
    body: "We're sorry your flight was cancelled. We have issued a travel credit of $180.00.\nCredit code: TRV48821\nBook by 12/30/2027.",
    want: { value: [180, "USD"], code: "TRV48821", lastDay: "2027-12-30" },
  },
  {
    name: "order mail with a code for the next one",
    subject: "Order confirmed",
    body: "Thanks for your order. It ships tomorrow.\n\nHere's a 10% discount code for your next purchase: THANKS10. Good until 28 Feb.",
    want: { percent: 10, code: "THANKS10", lastDay: "2027-02-28" },
  },
  {
    name: "늦은 배송 사과",
    subject: "[한빛상점] 문의하신 내용 처리 완료 안내",
    body: "안녕하세요, 고객님.\n교환 상품이 오늘 발송되었습니다.\n불편을 드려 죄송합니다. 다음 주문에 쓰실 수 있는 15% 할인 쿠폰을 보내 드립니다.\n쿠폰번호: HB15-9921\n유효기간: 2027년 1월 31일까지",
    want: { percent: 15, code: "HB15-9921", lastDay: "2027-01-31" },
  },
  {
    name: "적립금 지급",
    subject: "후기 적립금이 지급되었습니다",
    body: "후기 작성 감사합니다. 적립금 3,000원이 지급되었습니다.\n사용 기한: 2027.03.31",
    want: { value: [3000, "KRW"], code: null, lastDay: "2027-03-31" },
  },
  {
    name: "생일 쿠폰, 목록 메일",
    subject: "김하늘님, 생일 축하드립니다",
    body: "생일을 맞아 1만원이 아닌 10,000원 할인 쿠폰을 발급해 드렸습니다.\n1월 20일까지 사용하실 수 있습니다.",
    list: true,
    want: { value: [10000, "KRW"], lastDay: "2027-01-20" },
  },
  {
    name: "숙소 보상 쿠폰",
    subject: "지난 예약 관련 안내",
    body: "예약 취소로 불편을 끼쳐 드려 진심으로 사과드립니다.\n보상으로 50,000원 쿠폰을 지급해 드렸습니다. 발급일로부터 90일 이내에 사용해 주세요.",
    want: { value: [50000, "KRW"], lastDay: "2027-03-30" },
  },
  {
    name: "기프티콘 도착",
    subject: "박서준님이 보낸 선물이 도착했습니다",
    body: "박서준님이 커피 기프티콘을 보내 드렸습니다.\n쿠폰번호: 9001 대신 아래 번호를 쓰세요.\n핀번호: 900188237710\n2027-01-29까지",
    want: { code: "900188237710", lastDay: "2027-01-29" },
  },
  {
    name: "설문 상품권",
    subject: "설문 참여 감사 선물",
    body: "설문에 참여해 주셔서 감사합니다. 5,000원 상품권을 보내 드립니다.\n상품권 번호: 4410-2281-9934",
    want: { value: [5000, "KRW"], code: "4410-2281-9934", lastDay: null },
  },
  {
    name: "长时间等待的补偿",
    subject: "关于您的订单延误",
    body: "非常抱歉让您久等。我们为您发放了一张20元优惠券，优惠码：WAIT20，有效期至2027年1月31日。",
    want: { value: [20, "CNY"], code: "WAIT20", lastDay: "2027-01-31" },
  },
  {
    name: "生日八折",
    subject: "生日快乐",
    body: "祝您生日快乐！已为您存入一张8折优惠券。\n请在1月15日之前使用。",
    list: true,
    want: { percent: 20, lastDay: "2027-01-15" },
  },
  {
    name: "满减补偿",
    subject: "售后处理结果",
    body: "对于此次不便，我们深表歉意。已向您的账户赠送满100减15元代金券，30天内有效。",
    want: { value: [15, "CNY"], lastDay: "2027-01-29" },
  },
  {
    name: "礼品卡",
    subject: "您收到一张礼品卡",
    body: "李雷赠送您一张¥200礼品卡。\n兑换码：LL88-2K1Q",
    want: { value: [200, "CNY"], code: "LL88-2K1Q" },
  },
  // ── Not theirs ──
  {
    name: "newsletter, 20% for everybody",
    subject: "Winter sale: 20% off everything",
    body: "Use code WINTER20 at checkout for 20% off. Ends January 5.",
    list: true,
    want: null,
  },
  {
    name: "sale without a list header",
    subject: "Our January collection",
    body: "New arrivals are in. Take 15% off with code JAN15 until January 31.",
    want: null,
  },
  {
    name: "for all customers, and sorry",
    subject: "We're sorry, so here is 10% off",
    body: "Our site was down yesterday. To say sorry, all customers get 10% off with code SORRY10.",
    want: null,
  },
  {
    name: "refer a friend",
    subject: "Give $10, get $10",
    body: "Refer a friend and you both get a $10 credit in your account.",
    want: null,
  },
  {
    name: "a receipt that used a coupon",
    subject: "Your receipt from Northwind",
    body: "Thanks for your order.\nSubtotal $80.00\nCoupon SAVE10 applied -$8.00\nTotal $72.00",
    want: null,
  },
  {
    name: "refund to the card",
    subject: "Your refund",
    body: "We're sorry it didn't fit. A $42.00 credit was issued to your card and will show in 5 days.",
    want: null,
  },
  {
    name: "gift card the reader bought",
    subject: "Your gift card was delivered",
    body: "The $50 gift card you sent to Jo was delivered today. Thank you for your order.",
    want: null,
  },
  {
    name: "a sign-in code",
    subject: "Your verification code",
    body: "Your code is 482913. We're sorry for the extra step.",
    want: null,
  },
  {
    name: "supplier's discount on a quote",
    subject: "Re: Quote for 200 chairs",
    body: "Thank you for your order last month. We can give you a 10% discount on 200 pieces if you confirm by Friday.",
    want: null,
  },
  {
    name: "customer whose coupon fails",
    subject: "Coupon problem",
    body: "Hi, the coupon code SAVE10 doesn't work on my order. Can you check?",
    want: null,
  },
  {
    name: "expired coupon",
    subject: "Your coupon has expired",
    body: "The 15% coupon we've added to your account has expired.",
    want: null,
  },
  {
    name: "card offer",
    subject: "A credit card made for you",
    body: "You have been pre-approved. Get a credit card with $0 annual fee and 5% back.",
    list: true,
    want: null,
  },
  {
    name: "sign up and get",
    subject: "Welcome",
    body: "Sign up and get a $15 coupon for your first order.",
    want: null,
  },
  {
    name: "광고 표시",
    subject: "(광고) 회원님께 드리는 생일 쿠폰",
    body: "생일을 축하드립니다. 20% 할인 쿠폰을 발급해 드렸습니다.",
    want: null,
  },
  {
    name: "전 고객 쿠폰",
    subject: "연말 감사 쿠폰",
    body: "한 해 동안 이용해 주셔서 감사합니다. 전 고객에게 5,000원 쿠폰을 드립니다.",
    want: null,
  },
  {
    name: "쿠폰 사용 내역",
    subject: "주문이 완료되었습니다",
    body: "주문해 주셔서 감사합니다.\n상품금액 32,000원\n쿠폰 할인 적용 완료 -3,000원\n결제금액 29,000원",
    want: null,
  },
  {
    name: "후기 쓰면 적립",
    subject: "구매하신 상품은 어떠셨나요?",
    body: "후기를 작성하시면 적립금 500원을 드립니다.",
    want: null,
  },
  {
    name: "적립금 소멸 안내",
    subject: "적립금 소멸 안내",
    body: "고객님의 적립금 2,000원이 소멸되었습니다. 이용해 주셔서 감사합니다.",
    want: null,
  },
  {
    name: "全场优惠",
    subject: "年末大促",
    body: "全场8折，使用优惠码 YEAR80，1月5日截止。",
    list: true,
    want: null,
  },
  {
    name: "邀请好友",
    subject: "送您红包",
    body: "邀请好友注册即可获得10元红包。",
    want: null,
  },
];

export const HELD: CouponCase[] = [
  // ── Theirs ──
  {
    name: "restaurant apology",
    subject: "Your visit last Friday",
    body: "Dear Sam,\n\nI'm sorry about the wait on Friday. I'd like to give you a $30 voucher for your next dinner with us.\n\nJust mention code TABLE30 when you book. It's good through March 31, 2027.\n\nLena",
    want: { value: [30, "USD"], code: "TABLE30", lastDay: "2027-03-31" },
  },
  {
    name: "damaged item, credit",
    subject: "Case 88214 resolved",
    body: "Hello,\nYour case is closed. Because the mug arrived broken, we have credited your account with $12.50 in store credit.\nStore credit never expires.",
    want: { value: [12.5, "USD"], code: null, lastDay: null },
  },
  {
    name: "loyalty voucher on a list",
    subject: "A thank-you for your loyalty",
    body: "You've been with us for five years. To thank you for your loyalty, we've added a £15 voucher to your account.\nExpires 14/02/2027.",
    list: true,
    want: { value: [15, "GBP"], lastDay: "2027-02-14" },
  },
  {
    name: "lost parcel",
    subject: "We found out what happened to your parcel",
    body: "The carrier lost your parcel and we have refunded you in full.\n\nWe know this was frustrating, so here is a code for 25% off: PARCEL25\n\nThe code works once and expires in 60 days.",
    want: { percent: 25, code: "PARCEL25", lastDay: "2027-02-28" },
  },
  {
    name: "app credit",
    subject: "Your ride credit",
    body: "We apologise for the late driver. $8 credit has been added to your account and will be used on your next ride.",
    want: { value: [8, "USD"], code: null },
  },
  {
    name: "conference voucher",
    subject: "Thank you for speaking",
    body: "Thank you for your talk! Please accept a €100 gift card as our thanks.\nCode: SPK-2027-QX\nValid for 12 months.",
    want: { value: [100, "EUR"], code: "SPK-2027-QX", lastDay: "2027-12-30" },
  },
  {
    name: "문의 종결과 할인 코드",
    subject: "Re: 파손 상품 문의",
    body: "고객님, 말씀하신 환불은 오늘 처리되었습니다.\n기다려 주셔서 감사합니다. 재구매하실 때 쓰실 수 있도록 할인 코드도 함께 드립니다.\n할인코드: AGAIN20 (20% 할인)\n2027년 2월 28일까지 사용 가능합니다.",
    want: { percent: 20, code: "AGAIN20", lastDay: "2027-02-28" },
  },
  {
    name: "장애 보상 크레딧",
    subject: "12월 20일 장애 보상 안내",
    body: "서비스 장애로 불편을 드려 죄송합니다.\n고객님 계정에 크레딧 30,000원을 지급했습니다. 다음 결제 때 자동으로 쓰입니다.",
    want: { value: [30000, "KRW"], code: null },
  },
  {
    name: "호텔 재방문 쿠폰",
    subject: "투숙해 주셔서 감사합니다",
    body: "지난주 방문해 주셔서 감사합니다. 재방문 시 사용하실 수 있는 30,000원 할인권을 발급해 드렸습니다. (쿠폰코드 STAYKR30, ~2027.06.30)",
    want: { value: [30000, "KRW"], code: "STAYKR30", lastDay: "2027-06-30" },
  },
  {
    name: "파일럿 참여 상품권",
    subject: "인터뷰 사례 안내",
    body: "인터뷰에 참여해 주셔서 감사합니다.\n약속드린 백화점 상품권 50,000원권을 발송해 드렸습니다. 핀번호는 1188-2204-7719입니다.",
    want: { value: [50000, "KRW"], code: "1188-2204-7719" },
  },
  {
    name: "退货后的礼金券",
    subject: "您的退货已完成",
    body: "退款已原路退回。给您带来不便，深表歉意，特此赠送您一张30元代金券。\n券码：BACK30A\n有效期：2027-01-01至2027-03-31",
    want: { value: [30, "CNY"], code: "BACK30A", lastDay: "2027-03-31" },
  },
  {
    name: "评价奖励",
    subject: "感谢您的评价",
    body: "感谢您的评价！5元红包已到账，请在7天内使用。",
    want: { value: [5, "CNY"], lastDay: "2027-01-06" },
  },
  // ── Not theirs ──
  {
    name: "abandoned cart",
    subject: "Still thinking it over?",
    body: "You left something in your cart. Come back and enjoy 10% off with code COMEBACK.",
    list: true,
    want: null,
  },
  {
    name: "win-back offer",
    subject: "We miss you, Dana",
    body: "It's been a while. Here's 25% off just for you. Use code MISSYOU25 by Sunday.",
    list: true,
    want: { percent: 25, code: "MISSYOU25" },
  },
  {
    name: "partner webinar",
    subject: "Your seat at our webinar",
    body: "Thank you for your registration. Attendees who complete the survey can win a $100 gift card.",
    want: null,
  },
  {
    name: "invoice credit note",
    subject: "Credit note CN-1182",
    body: "Please find attached credit note CN-1182 for $310.00 against your order 5521.",
    want: null,
  },
  {
    name: "procurement asks about vouchers",
    subject: "Vouchers for the team",
    body: "Thanks for your help last week. Should we order $20 vouchers for the team, or would they prefer cash?",
    want: null,
  },
  {
    name: "marketing colleague's draft",
    subject: "Draft: spring campaign",
    body: "Hi, thanks for your feedback on the draft. The new line is: Take 20% off with code SPRING20 until April 30. OK to send?",
    want: null,
  },
  {
    name: "subscription renewal discount already on",
    subject: "Your plan renews on January 12",
    body: "Your plan renews at $80.00. Your 20% loyalty discount has been applied.",
    want: null,
  },
  {
    name: "bank bonus offer",
    subject: "Open an account, get $200",
    body: "Open a new account and receive a $200 bonus credit when you deposit $5,000.",
    want: null,
  },
  {
    name: "card statement credit limit",
    subject: "Your credit limit has increased",
    body: "Good news. We have increased your credit limit to $12,000. Thank you for being a customer.",
    want: null,
  },
  {
    name: "신규 가입 쿠폰 광고",
    subject: "지금 가입하면 1만원 쿠폰",
    body: "회원가입 시 10,000원 쿠폰을 즉시 지급합니다. 1월 10일까지.",
    want: null,
  },
  {
    name: "쿠폰 정산 업무 메일",
    subject: "12월 쿠폰 정산 자료",
    body: "안녕하세요. 12월 쿠폰 정산 자료 보내드립니다. 총 할인 금액은 1,240,000원입니다. 확인 부탁드립니다.",
    want: null,
  },
  {
    name: "포인트 적립 명세",
    subject: "12월 카드 이용 내역",
    body: "이용해 주셔서 감사합니다. 이번 달 이용금액 412,000원, 할인 받은 금액 8,200원.",
    want: null,
  },
  {
    name: "쿠폰 문의하는 손님",
    subject: "쿠폰 문의드립니다",
    body: "주문하려는데 쿠폰 코드 WELCOME5가 오류라고 나옵니다. 확인 부탁드립니다.",
    want: null,
  },
  {
    name: "优惠券使用提醒",
    subject: "订单支付成功",
    body: "感谢您的购买。优惠券已抵扣20元，实付80元。",
    want: null,
  },
  {
    name: "品牌群发",
    subject: "新年好礼",
    body: "新年大促，全场满200减30，优惠码 NY30，1月8日截止。",
    want: null,
  },
];

export const FRESH: CouponCase[] = [
  // ── Theirs ──
  {
    name: "eye clinic voucher",
    subject: "Your appointment was moved",
    body: "Hi Alex,\n\nWe had to move your appointment and we know that is a nuisance. To make it up to you, your next lens order is 30% off.\n\nVoucher number: LENS-3091\nPlease use it before April 15, 2027.",
    want: { percent: 30, code: "LENS-3091", lastDay: "2027-04-15" },
  },
  {
    name: "software credit",
    subject: "Your ticket #7731",
    body: "Hello,\n\nthe bug you reported is fixed. Thank you for reporting it: we have added $50 in credits to your workspace, valid for 90 days.",
    want: { value: [50, "USD"], code: null, lastDay: "2027-03-30" },
  },
  {
    name: "bookshop anniversary",
    subject: "A small gift for your anniversary with us",
    body: "Your anniversary gift: a $5 coupon we've put in your account. Use it by February 10.",
    list: true,
    want: { value: [5, "USD"], lastDay: "2027-02-10" },
  },
  {
    name: "train delay compensation",
    subject: "Delay compensation for your trip on 12 December",
    body: "Your claim has been approved. You will find your £18.40 travel voucher below.\nVoucher code: RAIL-22X9\nExpiry: 12 December 2027",
    want: { value: [18.4, "GBP"], code: "RAIL-22X9", lastDay: "2027-12-12" },
  },
  {
    name: "세탁소 사과 쿠폰",
    subject: "맡기신 코트 관련하여",
    body: "안녕하세요. 코트 얼룩은 모두 제거되어 내일 배송됩니다.\n늦어진 점 죄송합니다. 다음에 쓰실 5,000원 할인쿠폰 넣어 드렸어요. 3월 말까지 쓰시면 됩니다.",
    want: { value: [5000, "KRW"], code: null },
  },
  {
    name: "영화 예매권",
    subject: "상영 취소 안내 및 보상",
    body: "상영이 취소되어 불편을 드렸습니다. 결제 금액은 전액 환불되었습니다.\n사과의 뜻으로 10,000원 할인권을 드립니다.\n쿠폰번호 7712-0098-3341 (2027.02.28까지)",
    want: { value: [10000, "KRW"], code: "7712-0098-3341", lastDay: "2027-02-28" },
  },
  {
    name: "外卖超时",
    subject: "您的订单超时补偿",
    body: "您的外卖晚到了，我们很抱歉。已为您发放8元红包，请于2027-01-10之前使用。",
    want: { value: [8, "CNY"], lastDay: "2027-01-10" },
  },
  {
    name: "酒店代金券",
    subject: "感谢您的入住",
    body: "感谢您的反馈。我们送您一张100元代金券，下次入住可用。兑换码 HOTEL100。",
    want: { value: [100, "CNY"], code: "HOTEL100" },
  },
  // ── Not theirs ──
  {
    name: "order mail with a sale banner",
    subject: "Your order has shipped",
    body: "Your order is on its way.\n\n--\nWinter sale: up to 50% off boots. Shop now.",
    want: null,
  },
  {
    name: "app store promo codes for testers",
    subject: "Promo codes",
    body: "Hi, here are the promo codes you asked for: AB12CD34, EF56GH78, IJ90KL12. Thanks for your patience.",
    want: null,
  },
  {
    name: "recruiter's gift card programme",
    subject: "Interested in a paid study?",
    body: "We are looking for participants. If you complete the interview you will receive a $75 gift card.",
    want: null,
  },
  {
    name: "gift card scam from the boss",
    subject: "Quick favour",
    body: "I'm in a meeting. I need you to buy five $100 gift cards for a client today and send me the codes. Thank you for your help.",
    want: null,
  },
  {
    name: "discount agreed with a client",
    subject: "Re: Contract renewal",
    body: "Thank you for your order. As agreed, the 12% discount is included in the attached invoice.",
    want: null,
  },
  {
    name: "loyalty statement",
    subject: "Your December points",
    body: "Thank you for your loyalty. You have 4,210 points. 500 points are worth a $5 voucher.",
    list: true,
    want: null,
  },
  {
    name: "직원 상품권 지급 공지",
    subject: "설 명절 상품권 안내",
    body: "전 직원에게 상품권 100,000원을 지급합니다. 총무팀에서 수령해 주세요.",
    want: null,
  },
  {
    name: "쿠폰 만료 임박 광고",
    subject: "놓치면 아까운 할인",
    body: "겨울 신상 최대 40% 할인. 앱에서 쿠폰을 받고 바로 쓰세요. 1월 3일까지.",
    want: null,
  },
  {
    name: "结算单",
    subject: "十二月对账单",
    body: "感谢您的光临。本月优惠券核销金额共计3,200元，请确认。",
    want: null,
  },
  {
    name: "会员日",
    subject: "会员日来了",
    body: "会员日全店7折，领取优惠券享更多折扣，仅限今天。",
    want: null,
  },
];

export const LAST: CouponCase[] = [
  {
    name: "order mail ending in a flyer",
    subject: "Order 88213 confirmed",
    body: "Thank you for your order. It arrives Tuesday.\n\nPS: our winter sale is on, with discount codes on our site for up to 40% off.",
    want: null,
  },
  {
    name: "company perks page",
    subject: "New perk for the team",
    body: "Hi all, thanks for your patience. We now have a corporate rate at the gym: 15% off with code ACMEGYM.",
    want: null,
  },
  {
    name: "a friend mentions a deal",
    subject: "dinner",
    body: "That place has a coupon in their app, 10% off I think. See you at 7? Thanks for your help with the move!",
    want: null,
  },
  {
    name: "dispute credit pending",
    subject: "Your dispute",
    body: "Thank you for your patience. A temporary credit of $64.10 may appear on your statement while we look into it.",
    want: null,
  },
  {
    name: "free trial credits",
    subject: "Start building today",
    body: "Create your account and get $300 in free credits for 90 days.",
    want: null,
  },
  {
    name: "credit expiring rule",
    subject: "How credits work",
    body: "Credits of $10 or more expire after 12 months. Thank you for reading.",
    want: null,
  },
  {
    name: "voucher supplier invoice",
    subject: "Invoice 2211",
    body: "Thank you for your order of 50 gift cards worth $25 each. Total due: $1,250.00.",
    want: null,
  },
  {
    name: "lottery",
    subject: "You have been chosen",
    body: "You have been chosen for a chance to win a $500 gift card. Thank you for your loyalty.",
    list: true,
    want: null,
  },
  {
    name: "phishing gift",
    subject: "Reward waiting",
    body: "Confirm your details to claim your $100 gift card. If you complete the form today it is yours.",
    want: null,
  },
  {
    name: "store closing",
    subject: "Thank you for your loyalty",
    body: "After ten years we are closing. Thank you for your loyalty. 60% off with code FAREWELL.",
    list: true,
    want: null,
  },
  {
    name: "쇼핑몰 배너가 붙은 배송 메일",
    subject: "상품이 발송되었습니다",
    body: "주문해 주셔서 감사합니다. 내일 도착 예정입니다.\n지금 앱에서 최대 20% 할인 쿠폰 받기",
    want: null,
  },
  {
    name: "적립 예정 안내",
    subject: "주문 완료",
    body: "주문해 주셔서 감사합니다. 구매 확정 시 적립금 320원이 적립될 예정입니다.",
    want: null,
  },
  {
    name: "상품권 구매 요청",
    subject: "급한 부탁",
    body: "지금 회의 중인데 상품권 50만원어치 사서 번호 보내 주세요. 감사합니다.",
    want: null,
  },
  {
    name: "거래처 할인 합의",
    subject: "Re: 견적 문의",
    body: "문의 주셔서 감사합니다. 이번 건은 10% 할인해서 견적 드리겠습니다.",
    want: null,
  },
  {
    name: "제휴 제안",
    subject: "쿠폰 제휴 제안드립니다",
    body: "안녕하세요, 귀사 고객 대상 5,000원 쿠폰 제휴를 제안드립니다. 자료를 보내 드립니다.",
    want: null,
  },
  {
    name: "친구가 받은 쿠폰",
    subject: "ㅋㅋ",
    body: "나 어제 생일이라고 카페에서 30% 할인 쿠폰 받았어. 같이 가자",
    want: null,
  },
  {
    name: "下单后推广",
    subject: "您的订单已发货",
    body: "感谢您的购买，包裹已发出。更多优惠券请到店铺首页领取，满100减10。",
    want: null,
  },
  {
    name: "红包活动",
    subject: "春节活动通知",
    body: "感谢您的支持！参与活动可获得最高88元红包。",
    want: null,
  },
  {
    name: "同事讨论优惠码",
    subject: "优惠码的设置",
    body: "后台已经改好了，优惠码 TEST10 可以测试，九折。",
    want: null,
  },
  {
    name: "发票",
    subject: "电子发票已开具",
    body: "感谢您的购买，礼品卡金额500元，发票见附件。",
    want: null,
  },
];

export const FINAL: CouponCase[] = [
  {
    name: "plumber says thanks",
    subject: "Your boiler is fixed",
    body: "Hello,\n\nyour boiler is running again and the job is closed. Thank you for waiting while the part came in.\nI've attached a voucher for 10% off your annual service, code BOILER10. It runs until 31 October 2027.",
    want: { percent: 10, code: "BOILER10", lastDay: "2027-10-31" },
  },
  {
    name: "wrong size sent",
    subject: "Re: Wrong size",
    body: "Hi Kim, the right size is on its way.\nSorry about the mix-up! Please accept a $15 coupon for next time: MIXUP15.\nBest, Ola",
    want: { value: [15, "USD"], code: "MIXUP15" },
  },
  {
    name: "museum members",
    subject: "Your membership card",
    body: "Thank you for your patience while we printed your card. You've received a $20 gift voucher for the shop, valid until 2027-05-01.",
    want: { value: [20, "USD"], lastDay: "2027-05-01" },
  },
  {
    name: "internet provider",
    subject: "Your complaint 5518",
    body: "We have looked into your complaint and fixed the line. We've credited your account with a $30 courtesy credit.",
    want: { value: [30, "USD"], code: null },
  },
  {
    name: "game studio",
    subject: "Compensation",
    body: "The servers were down on Sunday and we are sorry. Your account has been credited: a $5 store credit was added to your account.",
    want: { value: [5, "USD"] },
  },
  {
    name: "안경점",
    subject: "안경 수리가 끝났습니다",
    body: "맡기신 안경 수리가 끝났습니다. 오래 기다리게 해 드려 죄송합니다.\n다음 방문 때 쓰실 20% 할인권을 문자와 메일로 보내 드립니다. 할인코드 GLASS20, 2027년 4월 30일까지입니다.",
    want: { percent: 20, code: "GLASS20", lastDay: "2027-04-30" },
  },
  {
    name: "학원 환급 대신 쿠폰",
    subject: "휴강 안내 및 보상",
    body: "휴강으로 불편을 드려 죄송합니다. 수강 쿠폰 20,000원을 지급해 드렸습니다. 1월 31일까지 등록하실 때 쓰실 수 있습니다.",
    want: { value: [20000, "KRW"], lastDay: "2027-01-31" },
  },
  {
    name: "신고 감사 크레딧",
    subject: "오류 신고 감사합니다",
    body: "알려 주신 오류를 고쳤습니다. 신고해 주셔서 감사합니다. 감사의 뜻으로 크레딧 10,000원을 계정에 적립해 드렸습니다.",
    want: { value: [10000, "KRW"] },
  },
  {
    name: "航班延误",
    subject: "航班延误补偿",
    body: "对于航班延误给您带来的不便，我们深表歉意。现向您发放150元代金券，兑换码：FLY150K，请于2027年6月30日前使用。",
    want: { value: [150, "CNY"], code: "FLY150K", lastDay: "2027-06-30" },
  },
  {
    name: "问卷感谢",
    subject: "感谢您参与调研",
    body: "感谢您参与调研。我们已为您存入一张9折优惠券，2027-02-15到期。",
    want: { percent: 10, lastDay: "2027-02-15" },
  },
  {
    name: "weekend flyer from a shop you ordered from",
    subject: "A weekend treat",
    body: "Hello! Take $20 off your next order of $100 or more. Use code WEEKEND20. Ends Sunday.",
    list: true,
    want: null,
  },
  {
    name: "welcome code",
    subject: "Welcome to the club",
    body: "Thanks for signing up! Here's 10% off your first order: WELCOME10.",
    list: true,
    want: { percent: 10, code: "WELCOME10" },
  },
  {
    name: "loyalty tier marketing",
    subject: "You're a Gold member",
    body: "As a Gold member you get free shipping and early access to our sale. Vouchers are available in the app.",
    list: true,
    want: null,
  },
  {
    name: "receipt with next-visit footer, no value",
    subject: "Receipt 5512",
    body: "Thank you for your visit. Total $18.20. Ask our staff about gift cards!",
    want: null,
  },
  {
    name: "colleague forwards expenses",
    subject: "Gift cards for the winners",
    body: "I have issued the purchase order for the gift cards, 10 pieces at $50. Thanks for your help.",
    want: null,
  },
  {
    name: "customer returns a voucher",
    subject: "Voucher",
    body: "Hello, I have received a voucher from you but it does not work: ABCD1234. Thanks for your help.",
    want: null,
  },
  {
    name: "partner contract",
    subject: "Voucher terms",
    body: "Under section 4 we issued vouchers worth $12,000 in Q4. Please confirm the figure.",
    want: null,
  },
  {
    name: "payroll credit",
    subject: "Your payslip",
    body: "Your payslip for December is ready. $3,200.00 has been credited to your bank account.",
    want: null,
  },
  {
    name: "credit memo from a supplier",
    subject: "Credit for returned goods",
    body: "We have credited $420.00 against invoice 8812 for the returned goods.",
    want: null,
  },
  {
    name: "event ticket code",
    subject: "Your ticket",
    body: "Thank you for your order. Your ticket code is TKT-88213. Doors open at 7.",
    want: null,
  },
  {
    name: "쇼핑 광고, 목록",
    subject: "주말 특가 도착",
    body: "이번 주말만! 다음 구매 때 쓸 수 있는 15% 쿠폰을 드립니다. 코드 WEEK15",
    list: true,
    want: null,
  },
  {
    name: "거래처에 쿠폰 납품",
    subject: "쿠폰 인쇄 납품 안내",
    body: "주문하신 쿠폰 5,000매를 발송해 드렸습니다. 이용해 주셔서 감사합니다.",
    want: null,
  },
  {
    name: "카드사 청구 할인",
    subject: "1월 청구 할인 안내",
    body: "이용해 주셔서 감사합니다. 1월 결제금액에서 3,000원이 할인되었습니다.",
    want: null,
  },
  {
    name: "店铺群发",
    subject: "周末福利",
    body: "本周末下单使用优惠码 WK15，立减15元。",
    list: true,
    want: null,
  },
  {
    name: "客服工单",
    subject: "优惠券问题",
    body: "您好，我收到的优惠券用不了，订单号8821，请帮我看看。",
    want: null,
  },
];

export const RECEIPT: CouponCase[] = [
  {
    name: "founder: receipt with 10% off the next one",
    subject: "Receipt for order 5512, and 10% off your next one",
    body: "Thank you. 5 boxes, $205, paid by card. Use SPRING for 10% off next time.",
    want: { percent: 10, code: "SPRING", lastDay: null },
  },
  {
    name: "bakery receipt",
    subject: "Your receipt from Alder Bakery",
    body: "Total $14.20, paid.\nUse CRUMB5 to get 5% off your next visit, before March 1, 2027.",
    want: { percent: 5, code: "CRUMB5", lastDay: "2027-03-01" },
  },
  {
    name: "영수증 쿠폰",
    subject: "주문 5512 영수증",
    body: "주문해 주셔서 감사합니다. 총 205,000원 결제되었습니다.\n다음 주문에 쓰실 수 있는 10% 할인 코드: SPRING10",
    want: { percent: 10, code: "SPRING10" },
  },
  {
    name: "receipt, sale for all",
    subject: "Receipt for order 5513",
    body: "Thank you. $20 paid. Use SALE to get up to 50% off boots this week.",
    want: null,
  },
  {
    name: "flyer without the word code",
    subject: "Spring is here",
    body: "Use SPRING for 10% off next time you shop.",
    list: true,
    want: null,
  },
  {
    name: "receipt, no coupon",
    subject: "Receipt for order 5514",
    body: "Thank you. $80 paid by card. Use VISA for your next order.",
    want: null,
  },
  {
    name: "benchmark n34: a code printed on the receipt",
    subject: "Thank you! Plus 30% off just for you",
    body: "Hi Elspeth,\n\nthanks for your order. Here is your receipt.\n\nOrder 8817\n3 x oat shampoo 5 l   GBP 57.00\nDelivery              GBP 7.80\nPaid by card          GBP 64.80\n\nYour parcel leaves us tomorrow.\n\n*** BECAUSE YOU'RE GREAT: 30% off brushes and combs until Sunday with the code WOOF. Shop now! ***",
    want: { percent: 30, code: "WOOF" },
  },
];
