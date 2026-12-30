import type { UiLocale } from "@/lib/ui-locale";

/**
 * Sample emails, written natively per page language: mail a visitor from that
 * country would really get, not a translation of the English one. The same id
 * is the same kind of mail in every language. This is input for the judge, not
 * interface copy (the label is translated in the locale files).
 */

export interface PlaygroundSample {
  /** i18n key suffix: playground.samples.<id> */
  readonly id: "investor" | "newsletter" | "receipt" | "teammate" | "meeting";
  readonly from: string;
  readonly subject: string;
  readonly body: string;
}

const EN: readonly PlaygroundSample[] = [
  {
    id: "investor",
    from: "Dana Park <dana@northwind.vc>",
    subject: "Term sheet — can we talk today?",
    body: "Saw your launch. I'd like to move fast on the round — can you do 20 min today or tomorrow? The partner meeting is Thursday.",
  },
  {
    id: "newsletter",
    from: "Morning Brew <crew@morningbrew.com>",
    subject: "☕ The Fed blinked",
    body: "Markets rallied on rate-cut hopes. Plus: the AI bubble debate heats up. View in browser · Unsubscribe.",
  },
  {
    id: "receipt",
    from: "Stripe <receipts@stripe.com>",
    subject: "Your receipt from Acme Inc.",
    body: "Thanks for your payment of $20.00. This is an automated message, please do not reply.",
  },
  {
    id: "teammate",
    from: "Min <min@yourcompany.com>",
    subject: "Quick q on the deploy",
    body: "Did the migration run on prod yet? Want to make sure before I push the web build.",
  },
  {
    id: "meeting",
    from: "Alex Kim <alex@yourcompany.com>",
    subject: "Quarterly review — Thursday 14:00?",
    body: "Can we hold the quarterly review on Thursday at 14:00 for 45 minutes? If that doesn't work, suggest another time and I'll send an invite.",
  },
];

const KO: readonly PlaygroundSample[] = [
  {
    id: "investor",
    from: "박다은 <daeun.park@mulsuri-ventures.example>",
    subject: "투자 건으로 오늘 통화 가능하실까요?",
    body: "안녕하세요, 물수리벤처스 박다은입니다. 이번 출시 잘 봤습니다. 저희는 이번 라운드를 빠르게 진행하고 싶은데, 오늘이나 내일 중 20분만 통화 가능하실까요? 투자심의위원회가 목요일입니다.",
  },
  {
    id: "newsletter",
    from: "아침한잔 <news@achimhanjan.example>",
    subject: "☕ 금리, 드디어 내려갈까?",
    body: "금리 인하 기대감에 코스피가 올랐어요. 이번 주 꼭 읽을 경제 소식 다섯 가지를 모았습니다. 웹에서 보기 · 수신거부",
  },
  {
    id: "receipt",
    from: "콩새페이 <noreply@kongsaepay.example>",
    subject: "[콩새페이] 결제가 완료되었습니다",
    body: "구름연필문구에서 23,000원이 결제되었습니다. 결제수단: 신용카드(일시불). 매출전표는 앱에서 확인하실 수 있습니다. 본 메일은 발신 전용입니다.",
  },
  {
    id: "teammate",
    from: "이서준 <seojun@yourcompany.example>",
    subject: "배포 관련해서 하나만 여쭤볼게요",
    body: "운영 DB 마이그레이션 돌리셨나요? 웹 배포 올리기 전에 확인하고 싶어서요.",
  },
  {
    id: "meeting",
    from: "최유나 <yuna@yourcompany.example>",
    subject: "분기 리뷰, 목요일 오후 2시 어떠세요?",
    body: "분기 리뷰를 목요일 오후 2시에 45분 정도로 잡으면 어떨까요? 어려우시면 편하신 시간 알려주세요. 맞춰서 캘린더 초대 보내드릴게요.",
  },
];

const ZH: readonly PlaygroundSample[] = [
  {
    id: "investor",
    from: "林悦 <yue.lin@yanque-capital.example>",
    subject: "投资意向：今天方便通个电话吗？",
    body: "您好，我是砚雀资本的林悦。看了你们刚发布的产品，我们很感兴趣，希望尽快推进这一轮。能不能今天，最晚明天，抽 20 分钟通个电话？我们周四上投决会。",
  },
  {
    id: "newsletter",
    from: "晨雀财经 <news@chenque-caijing.example>",
    subject: "☕ 降息真的要来了？",
    body: "受降息预期带动，A 股三大指数集体上涨。本期还有：AI 泡沫之争再升温。在浏览器中查看 · 退订",
  },
  {
    id: "receipt",
    from: "砚桥支付 <noreply@yanqiaopay.example>",
    subject: "付款成功通知",
    body: "您已向纸鹿文具店付款 ¥128.00，付款方式：储蓄卡。电子凭证可在 App 内查看。本邮件由系统自动发送，请勿回复。",
  },
  {
    id: "teammate",
    from: "陈浩 <hao.chen@yourcompany.example>",
    subject: "上线前跟你确认一下",
    body: "生产环境的数据库迁移跑过了吗？我发前端之前想先跟你确认一下。",
  },
  {
    id: "meeting",
    from: "周敏 <min.zhou@yourcompany.example>",
    subject: "季度复盘定在周四下午两点可以吗？",
    body: "季度复盘想约在周四下午 2 点，大概 45 分钟，你看可以吗？如果不方便，告诉我你合适的时间，我来发会议邀请。",
  },
];

export const SAMPLES: Readonly<Record<UiLocale, readonly PlaygroundSample[]>> = {
  en: EN,
  ko: KO,
  zh: ZH,
};

/** The same kind of mail in another language. */
export function sampleIn(locale: UiLocale, id: PlaygroundSample["id"]): PlaygroundSample {
  return SAMPLES[locale].find((sample) => sample.id === id) ?? SAMPLES[locale][0];
}
