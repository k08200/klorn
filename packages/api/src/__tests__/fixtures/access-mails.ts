/**
 * Made-up mail, ten coupons and ten codes that let somebody in, written after the rules
 * of mail/access-code.ts and scored once on them as they then stood: all ten coupons
 * whole, none of the others kept. Had the model taken all ten of those for coupons, six
 * codes would have been kept; words for a safe, a lock and a held place were added then.
 */

import type { CouponCase } from "./coupon-mails.js";

export const COUPON_CODES: CouponCase[] = [
  {
    name: "bakery, burnt loaf",
    subject: "That loaf on Saturday",
    body: "Hi Priya,\n\nYou were right about the crust, and I'm sorry it left the shop like that. The oven has been seen to.\n\nHere's £6 off your next order, which should cover a sourdough and a bun. Enter RYE-6OFF-22 in the basket. It works until 14 February 2027.\n\nTomasz, Millrace Bakery",
    want: { value: [6, "GBP"], code: "RYE-6OFF-22", lastDay: "2027-02-14" },
  },
  {
    name: "bike shop, first service",
    subject: "Your new bike, and a voucher for its first service",
    body: "Thanks for buying the Kestrel from us.\n\nWe've added a $40 service voucher to your account. Quote voucher code SPOKE-40-K7 when you call the workshop.\n\nPlease use it by March 31, 2027.",
    want: { value: [40, "USD"], code: "SPOKE-40-K7", lastDay: "2027-03-31" },
  },
  {
    name: "airport lounge after a delay",
    subject: "We kept you waiting on Tuesday",
    body: "Dear Mr Okafor,\n\nYour flight left three hours late and that is on us. We are sorry.\n\nAs an apology we have issued a €75 travel voucher in your name: TRV-88KD-31. Type it in when you pay for any flight before 30 November 2027.\n\nCustomer Relations",
    want: { value: [75, "EUR"], code: "TRV-88KD-31", lastDay: "2027-11-30" },
  },
  {
    name: "museum shop, member's birthday",
    subject: "Happy birthday from the museum shop",
    body: "Happy birthday!\n\nEnjoy 20% off anything in the shop this month. Show the code BDAY-MUS-20 at the till, or use it online.\n\nValid until 31 January 2027.",
    want: { percent: 20, code: "BDAY-MUS-20", lastDay: "2027-01-31" },
  },
  {
    name: "꽃집, 늦은 배송",
    subject: "어제 꽃 배송이 늦어 죄송합니다",
    body: "김서윤 고객님, 안녕하세요.\n\n어제 주문하신 꽃다발이 약속한 시간보다 두 시간 늦게 도착했습니다. 정말 죄송합니다.\n\n사과의 뜻으로 5,000원 할인 쿠폰을 드립니다. 쿠폰번호 FLOWER-5K-91을 결제 화면에 입력해 주세요. 2027년 2월 28일까지 사용하실 수 있습니다.\n\n봄날꽃집 드림",
    want: { value: [5000, "KRW"], code: "FLOWER-5K-91", lastDay: "2027-02-28" },
  },
  {
    name: "미용실, 첫 방문",
    subject: "첫 방문 감사합니다",
    body: "지난 토요일 저희 미용실을 찾아 주셔서 감사합니다.\n\n다음 방문 때 쓰실 수 있는 20% 할인권을 보내 드립니다. 예약하실 때 HAIR-20-NEXT 라고 말씀해 주세요.\n유효기간: 2027년 3월 31일까지",
    want: { percent: 20, code: "HAIR-20-NEXT", lastDay: "2027-03-31" },
  },
  {
    name: "서점, 생일",
    subject: "생일 축하드려요, 적립금을 넣어 드렸습니다",
    body: "이도현 회원님, 생일을 축하드립니다.\n\n회원님 계정에 생일 적립금 3,000원을 지급해 드렸습니다. 책을 주문하실 때 바로 쓰실 수 있어요.\n\n1월 31일까지 쓰시면 됩니다.",
    want: { value: [3000, "KRW"], code: null, lastDay: "2027-01-31" },
  },
  {
    name: "茶店，发错货",
    subject: "关于您收到的茶叶",
    body: "王女士，您好：\n\n上次把乌龙错发成了红茶，实在抱歉，补发的今天已经寄出。\n\n另外送您一张20元优惠券，优惠码 TEA-SORRY-20，下单时填写即可，2027年2月15日前有效。\n\n山野茶铺",
    want: { value: [20, "CNY"], code: "TEA-SORRY-20", lastDay: "2027-02-15" },
  },
  {
    name: "健身房，周年",
    subject: "感谢您陪我们走过一周年",
    body: "陈先生：\n\n感谢您一年来的支持。我们为您准备了一张私教体验券，兑换码：FIT-1YEAR-88，到前台出示即可。\n\n请在2027年3月1日之前使用。",
    want: { code: "FIT-1YEAR-88", lastDay: "2027-03-01" },
  },
  {
    name: "网店，新客礼",
    subject: "欢迎来到小满家",
    body: "谢谢您注册小满家！\n\n您的账户里已存入一张新人9折券，结算时自动抵扣，也可以手动输入 NEW-XM-90。\n\n有效期至2027年1月20日。",
    want: { percent: 10, code: "NEW-XM-90", lastDay: "2027-01-20" },
  },
];

export const LETTING_IN: CouponCase[] = [
  {
    name: "holiday flat, key safe",
    subject: "Getting into the flat on Friday",
    body: "Hi Priya,\n\nThe key is in the little grey safe to the left of the steps. Turn the dial to 48K-221 and pull.\n\nThere's complimentary coffee and shortbread in the kitchen, and we've left you a small welcome gift.\n\nCheck-in from 3pm, and please be out by 11 on Monday.\n\nMoira",
    want: null,
  },
  {
    name: "streaming app on a television",
    subject: "Link your TV",
    body: "Thanks for joining Lantern! You're nearly there.\n\nOn your television, open the app and type TV-7QX4 to link it to your account. After that your first month is free.\n\nThis code stops working in 15 minutes.",
    want: null,
  },
  {
    name: "click and collect",
    subject: "Order 55120 is waiting for you",
    body: "Good news: everything you ordered is here.\n\nBring this with you: CLK-9931-B. We'll keep your things until 6 January 2027.\n\nParking is free for the first hour. Thank you for shopping with us.",
    want: null,
  },
  {
    name: "gym, class place",
    subject: "You're in for Tuesday's spin class",
    body: "Hello Dana,\n\nYour place is held. Tap SPIN-0601 into the tablet by the studio when you arrive.\n\nFree towels are on the shelf. If you can't make it, let us know by Monday evening.",
    want: null,
  },
  {
    name: "공유 오피스 출입",
    subject: "내일 이용하실 회의실 안내",
    body: "안녕하세요, 공유오피스 모두입니다.\n\n내일 오후 2시 3층 회의실이 준비되어 있습니다. 1층 문에서 MODU-3F-77을 누르고 들어오시면 됩니다.\n\n커피와 음료는 무료로 드실 수 있습니다. 감사합니다.",
    want: null,
  },
  {
    name: "앱 가입 확인",
    subject: "가입을 마치려면 한 단계 남았습니다",
    body: "두레앱에 오신 것을 환영합니다.\n\n아래 코드를 앱에 입력하시면 가입이 끝납니다.\n\nDR7-K29\n\n가입하시면 30일 무료 이용이 시작됩니다.",
    want: null,
  },
  {
    name: "무인 택배함",
    subject: "[편한보관] 물품이 도착했어요",
    body: "고객님, 주문하신 물품이 24시간 무인함에 들어 있습니다.\n\n열림 번호: PB-4417-X\n1월 2일까지 무료로 보관해 드립니다. 이후에는 하루 500원이 붙습니다.\n\n감사합니다.",
    want: null,
  },
  {
    name: "民宿，自助入住",
    subject: "明天入住须知",
    body: "林小姐，您好：\n\n感谢您选择云边小院。明天下午两点以后都可以到。\n\n院门是电子锁，按 YB-3308 再按井号键就开了。冰箱里的饮料免费，另外给您准备了一份小点心。\n\n退房时间是中午十二点。",
    want: null,
  },
  {
    name: "软件，绑定邮箱",
    subject: "请完成邮箱绑定",
    body: "您好，\n\n您正在把这个邮箱绑定到“青笔记”。请在页面中填写 QB-52K8 完成绑定，十分钟内有效。\n\n绑定后可以免费使用云同步。如果不是您本人操作，请忽略这封邮件。",
    want: null,
  },
  {
    name: "音乐会，电子票",
    subject: "您预订的音乐会座位",
    body: "周先生：\n\n感谢您的购买，座位是二楼3排12座。\n\n1月8日晚上七点前到场，给工作人员看 YYH-0108-312 就可以进去。现场免费存包，赠送节目单一份。\n\n祝您度过愉快的夜晚。",
    want: null,
  },
];
