/**
 * One line that says why a matter is where it is, in the reader's language. Written here, by
 * situation and by rule: the model's own sentence is never shown, because it quotes the mail
 * and can be wrong about it.
 */

import { type ShippedLanguage, toShippedLanguage } from "../shipped-languages.js";
import { learnedLine } from "./learning-words.js";

type Words = Readonly<Record<"ko" | "en" | "zh", string>>;

/** "s18" is situation 18 of standard.ts; the others are the rules of this folder. */
const WHY: Readonly<Record<string, Words>> = {
  s1: {
    ko: "시간을 하나 골라 답하면 돼요",
    en: "Pick one of the times they offered",
    zh: "从对方给的时间里选一个",
  },
  s2: { ko: "시간이 정해졌어요", en: "The time is settled", zh: "时间已确定" },
  s3: {
    ko: "오늘 약속인데 링크나 번호가 없대요",
    en: "Today's appointment is missing its link or number",
    zh: "今天的约定缺少链接或电话",
  },
  s4: {
    ko: "제안한 시간이 지났어요. 새 시간을 알려 주세요",
    en: "The times they offered have passed; suggest new ones",
    zh: "对方给的时间已过，请提出新时间",
  },
  s5: {
    ko: "아직 답하지 않은 질문이 있어요",
    en: "Some of their questions are still open",
    zh: "还有问题没有回答",
  },
  s6: {
    ko: "빠진 답을 다시 물어보면 돼요",
    en: "Ask again for what they left out",
    zh: "再问一次对方漏答的内容",
  },
  s7: {
    ko: "상대가 확인하고 알려 주기로 했어요",
    en: "They will check and get back to you",
    zh: "对方确认后会回复",
  },
  s8: { ko: "참조로만 받은 메일이에요", en: "You are only in copy", zh: "你只是抄送对象" },
  s9: {
    ko: "여러 사람에게 물었는데 아직 맡은 사람이 없어요",
    en: "They asked several people and nobody has taken it",
    zh: "问了几个人，还没有人接手",
  },
  s10: { ko: "급하지 않은 부탁이에요", en: "A request that is not urgent", zh: "不着急的请求" },
  s11: { ko: "고맙다는 인사예요", en: "Only a thank-you", zh: "只是道谢" },
  s12: {
    ko: "자리를 비웠대요. 돌아오면 답할 거예요",
    en: "They are away and will answer when back",
    zh: "对方不在，回来后会回复",
  },
  s13: {
    ko: "첨부가 빠졌어요. 다시 보내 달라고 하면 돼요",
    en: "The attachment is missing; ask for it",
    zh: "附件缺失，请对方重发",
  },
  s14: {
    ko: "내가 하기로 약속한 일이에요",
    en: "You promised to do this",
    zh: "这是你答应要做的事",
  },
  s15: { ko: "거절하는 답이 왔어요", en: "They said no", zh: "对方拒绝了" },
  s16: {
    ko: "마음을 써서 직접 답할 메일이에요",
    en: "This one needs your own words",
    zh: "需要你亲自用心回复",
  },
  s17: {
    ko: "접수만 됐어요. 답을 기다리는 중이에요",
    en: "Received; the real answer is still to come",
    zh: "已受理，正在等答复",
  },
  s18: {
    ko: "주문 번호나 기록을 물어봤어요",
    en: "They ask for an order number or a record",
    zh: "对方要订单号或记录",
  },
  s19: {
    ko: "물어본 것에 답이 없어요. 다시 물어보면 돼요",
    en: "Your question is still open; ask again",
    zh: "你的问题没有得到回答，再问一次",
  },
  s20: {
    ko: "여러 번 물어도 답이 없어요. 다른 방법이 필요해요",
    en: "Asked several times without an answer; try another way",
    zh: "问了多次都没有答复，需要换个办法",
  },
  s21: {
    ko: "신분증이나 증명서를 요청했어요",
    en: "They ask for an ID or a certificate",
    zh: "对方要身份证件或证明",
  },
  s22: {
    ko: "승인하면 되돌릴 수 없는 일이에요",
    en: "Your approval cannot be undone",
    zh: "一旦同意就无法撤回",
  },
  s23: {
    ko: "이미 승인한 일을 다시 확인해 달래요",
    en: "They ask you to confirm what you already approved",
    zh: "对方请你再次确认已同意的事",
  },
  s24: {
    ko: "전에 한 말과 달라요",
    en: "This contradicts what they said before",
    zh: "与之前的说法不一致",
  },
  s25: {
    ko: "접수 번호가 바뀌었어요. 앞의 내용을 다시 알려 주면 돼요",
    en: "The case number changed; tell them the earlier one",
    zh: "受理编号变了，请告知之前的情况",
  },
  s26: {
    ko: "답이 없으면 곧 닫힌대요",
    en: "They will close it soon without an answer",
    zh: "不回复的话很快会被关闭",
  },
  s27: {
    ko: "더는 알려 줄 수 없대요. 다른 방법을 정해야 해요",
    en: "They will not say more; choose another way",
    zh: "对方不再提供信息，需要另想办法",
  },
  s28: { ko: "해결됐다고 알려 왔어요", en: "They say it is solved", zh: "对方说已解决" },
  s29: {
    ko: "일을 제안했는데 조건이 없어요",
    en: "A job offer without terms",
    zh: "工作邀约没有写条件",
  },
  s30: {
    ko: "내 제품에 넣자는 제안이에요",
    en: "They want to add something to your product",
    zh: "对方想把东西放进你的产品",
  },
  s31: {
    ko: "모르는 사람이 보낸 일정 초대예요",
    en: "A calendar invitation from someone new",
    zh: "陌生人发来的日程邀请",
  },
  s32: { ko: "더는 연락하지 않겠대요", en: "They will not write again", zh: "对方表示不再联系" },
  s33: { ko: "영업 메일이에요", en: "A sales mail", zh: "推销邮件" },
  s34: {
    ko: "대화 중에 보낸 주소가 바뀌었어요",
    en: "The sender's address changed mid-conversation",
    zh: "对话中途发件地址变了",
  },
  s35: { ko: "며칠 뒤 결제돼요", en: "A payment leaves in a few days", zh: "几天后会扣款" },
  s36: {
    ko: "결제가 실패했어요. 카드를 확인해 주세요",
    en: "A payment failed; check your card",
    zh: "扣款失败，请检查银行卡",
  },
  s37: { ko: "결제가 또 실패했어요", en: "The payment failed again", zh: "扣款再次失败" },
  s38: { ko: "결제됐어요", en: "Paid", zh: "已付款" },
  s39: { ko: "금액이 없는 청구서예요", en: "A bill without an amount", zh: "账单没有写金额" },
  s40: { ko: "환불을 기다리는 중이에요", en: "Waiting for the refund", zh: "正在等退款" },
  s41: {
    ko: "직접 신청해야 받는 환불이에요",
    en: "You have to claim this refund",
    zh: "需要你自己申请的退款",
  },
  s42: {
    ko: "상대가 보낸 돈을 아직 받지 않았어요",
    en: "They have not accepted the money yet",
    zh: "对方还没有收款",
  },
  s43: { ko: "가격이나 세금이 바뀌어요", en: "A price or tax changes", zh: "价格或税费有变化" },
  s44: {
    ko: "무료 체험이 곧 유료로 바뀌어요",
    en: "A free trial is about to become paid",
    zh: "免费试用即将转为付费",
  },
  s45: {
    ko: "해지했는데 갱신된대요",
    en: "It renews although you cancelled",
    zh: "已取消却仍要续订",
  },
  s46: { ko: "평소처럼 로그인했어요", en: "A usual sign-in", zh: "平常的登录" },
  s47: {
    ko: "새 기기나 장소에서 로그인했어요. 본인인지 확인해 주세요",
    en: "New device or place signed in; was it you?",
    zh: "新设备或新地点登录，是你本人吗",
  },
  s48: {
    ko: "비밀번호나 받는 사람이 바뀌었어요. 본인인지 확인해 주세요",
    en: "A password or payee changed; was it you?",
    zh: "密码或收款人有变更，是你本人吗",
  },
  s49: {
    ko: "앱이 내 정보에 접근할 수 있게 됐어요",
    en: "An app was given access to your data",
    zh: "有应用获得了你的数据权限",
  },
  s50: { ko: "가입 확인 링크예요", en: "A link to confirm a sign-up", zh: "注册确认链接" },
  s51: { ko: "로그인 코드예요", en: "A sign-in code", zh: "登录验证码" },
  s52: {
    ko: "지원이 접수됐어요. 결과를 기다리는 중이에요",
    en: "Application received; waiting for the result",
    zh: "申请已收到，等待结果",
  },
  s53: {
    ko: "한 번만 낼 수 있는 양식이 남았어요",
    en: "One more form, and you can submit it only once",
    zh: "还需填一份表，只能提交一次",
  },
  s54: { ko: "시험이나 과제 초대가 왔어요", en: "An invitation to a test", zh: "收到测试邀请" },
  s55: {
    ko: "아직 마치지 않은 신청이 있어요",
    en: "An application is not finished",
    zh: "申请还没有完成",
  },
  s56: { ko: "기한이 지났어요", en: "The time has run out", zh: "期限已过" },
  s57: {
    ko: "직접 찾아가야 끝나요",
    en: "The last step is a visit in person",
    zh: "最后需要本人到场",
  },
  s58: { ko: "이번에는 안 됐대요", en: "Turned down this time", zh: "这次没有通过" },
  s59: { ko: "주문한 물건이 오는 중이에요", en: "Your order is on its way", zh: "订单正在路上" },
  s60: {
    ko: "기한까지 하지 않으면 주문이 취소돼요",
    en: "The order is cancelled unless you act in time",
    zh: "不按时处理订单会被取消",
  },
  s61: { ko: "주문이 취소됐어요", en: "The order was cancelled", zh: "订单已取消" },
  s62: { ko: "장바구니 광고예요", en: "An advertisement about your basket", zh: "购物车广告" },
  s63: {
    ko: "서비스가 문을 닫아요. 옮길 것이 있는지 보세요",
    en: "A service closes; see what you need to move",
    zh: "服务即将关闭，看看有没有要转移的",
  },
  s64: {
    ko: "요청한 내 자료를 받을 수 있어요",
    en: "Your data export is ready",
    zh: "你的数据导出已就绪",
  },
  s65: {
    ko: "무료 사용량을 많이 썼어요",
    en: "Much of the free allowance is used",
    zh: "免费额度已用去大半",
  },
  s66: { ko: "시스템에 새 오류가 났어요", en: "A new error in your system", zh: "系统出现新错误" },
  s67: { ko: "빌드가 계속 실패해요", en: "The build keeps failing", zh: "构建一直失败" },
  s68: { ko: "정기 보고예요", en: "A regular report", zh: "定期报告" },
  s69: { ko: "약관이 바뀌었어요", en: "Terms changed", zh: "条款有变更" },
  s70: {
    ko: "적립금이나 포인트를 받았어요",
    en: "You were given credit or points",
    zh: "收到了积分或余额",
  },
  s71: {
    ko: "내가 보낸 메일이 전달되지 않았어요",
    en: "Your mail was not delivered",
    zh: "你发的邮件没有送达",
  },
  s72: { ko: "광고예요", en: "An advertisement", zh: "广告" },
  s73: {
    ko: "나와 맞지 않는 안내예요",
    en: "An offer that does not apply to you",
    zh: "与你无关的优惠",
  },
  s74: { ko: "내가 보낸 시험 메일이에요", en: "Your own test mail", zh: "你自己的测试邮件" },
  s75: {
    ko: "답이 사이트에만 있어요. 들어가서 봐야 해요",
    en: "The answer is only on their site",
    zh: "答复只在对方网站上",
  },
  s76: {
    ko: "상담 담당자가 이어서 답할 거예요",
    en: "A colleague of theirs takes over",
    zh: "对方的同事会接着处理",
  },
  s77: {
    ko: "내용이 맞는지 확인해 달래요",
    en: "They ask you to confirm the facts",
    zh: "对方请你核对信息",
  },
  s78: {
    ko: "보낸 서류가 통과하지 못했어요",
    en: "A document you sent was refused",
    zh: "你提交的文件没有通过",
  },
  s79: { ko: "내 답이 필요해요", en: "Needs your answer", zh: "需要你的回复" },
  s80: {
    ko: "곧 만료되는 것이 있어요",
    en: "Something of yours is about to expire",
    zh: "有东西即将到期",
  },
  s81: {
    ko: "거절했지만 다른 기회를 제안했어요",
    en: "They said no but offer another chance",
    zh: "被拒绝了，但对方给了另一个机会",
  },
  s82: {
    ko: "내가 요청하지 않은 코드예요. 누구에게도 알려 주지 마세요",
    en: "A code you did not ask for; do not pass it on",
    zh: "不是你请求的验证码，不要告诉任何人",
  },
  s83: {
    ko: "언제 되는지 물어봤어요",
    en: "They ask when you are free",
    zh: "对方问你什么时候有空",
  },
  s84: {
    ko: "약속이 그대로인지 확인해 달래요",
    en: "They ask whether the appointment stands",
    zh: "对方确认约定是否不变",
  },
  unsure: {
    ko: "확실하지 않아서 내 일에 뒀어요",
    en: "Not certain, so it is here for you to look at",
    zh: "不确定，所以先放在这里请你看看",
  },
  unread: {
    ko: "읽지 못해서 내 일에 뒀어요",
    en: "Could not be read, so it is here for you to look at",
    zh: "没能读取，所以先放在这里请你看看",
  },
  still: {
    ko: "아직 내가 할 일이 남아 있어요",
    en: "Your part is still open",
    zh: "你这边还有事没做完",
  },
  caution: {
    ko: "보낸 사람을 확인할 수 없어요. 돈이나 정보를 보내지 마세요",
    en: "The sender could not be verified; send no money or details",
    zh: "无法核实发件人，不要汇款或提供信息",
  },
  answer: {
    ko: "내 답을 기다리고 있어요",
    en: "They are waiting for your answer",
    zh: "对方在等你的回复",
  },
  decide: {
    ko: "내가 정해 줘야 해요",
    en: "They are waiting for your decision",
    zh: "需要你来决定",
  },
  act: {
    ko: "직접 처리하지 않으면 손해가 있어요",
    en: "You lose something unless you act",
    zh: "不亲自处理会有损失",
  },
  open: { ko: "아직 답하지 않은 메일이에요", en: "Not answered yet", zh: "还没有回复" },
  wrote: {
    ko: "메일을 보냈어요. 답을 기다리는 중이에요",
    en: "You wrote; waiting for their answer",
    zh: "已发出，正在等对方回复",
  },
  sent: {
    ko: "답장을 보냈어요. 답을 기다리는 중이에요",
    en: "You replied; waiting for their answer",
    zh: "已回复，正在等对方",
  },
  answered: { ko: "이미 답한 메일이에요", en: "Already answered", zh: "已经回复过" },
  quiet: {
    ko: "내가 할 일은 없어 보여요",
    en: "Nothing for you to do here",
    zh: "看起来不需要你处理",
  },
  later: { ko: "나중에 다시 보여 드려요", en: "Comes back later", zh: "稍后再提醒你" },
  delivered: { ko: "배송이 끝났어요", en: "Delivered", zh: "已送达" },
  doubt: {
    ko: "끝난 일 같은데, 아직 남은 일이 있어 보여요",
    en: "It reads as finished, but something still seems open",
    zh: "看起来已经结束，但好像还有没做完的事",
  },
  todo: {
    ko: "하실 일이 있어요",
    en: "There is something for you to do",
    zh: "有需要你处理的事",
  },
  left: {
    ko: "아직 하실 일이 남아 있어요",
    en: "Something is still left for you to do",
    zh: "还有需要你处理的事",
  },
  pay: {
    ko: "직접 내야 하는 돈이에요",
    en: "You have to pay this yourself",
    zh: "这笔钱需要你自己付",
  },
  over: { ko: "이야기가 끝났어요", en: "This is settled", zh: "这件事已经结束" },
  owed: {
    ko: "상대가 보내 주기로 했어요. 기다리는 중이에요",
    en: "They said it is coming; waiting for it",
    zh: "对方说会发来，正在等",
  },
  asked: {
    ko: "물어봤어요. 답을 기다리는 중이에요",
    en: "You asked; waiting for their answer",
    zh: "已询问，正在等对方回复",
  },
  late: {
    ko: "기다리던 소식이 아직 없어요. 물어볼까요?",
    en: "No news yet of what you are waiting for. Ask?",
    zh: "等的消息还没有来，要问一下吗？",
  },
  promised: {
    ko: "직접 하겠다고 한 일이에요",
    en: "You said you would do this",
    zh: "这是你答应要做的",
  },
  said: {
    ko: "알려 주신 대로 뒀어요",
    en: "Kept here, as you said",
    zh: "按你说的放在这里",
  },
  moved: { ko: "직접 옮겼어요", en: "You moved it here", zh: "由你移到这里" },
  rule: {
    ko: "이 보낸 사람에게 정해 둔 규칙대로 두었어요",
    en: "Your rule for this sender put it here",
    zh: "按你为此发件人设的规则放在这里",
  },
  closed: { ko: "완료로 표시했어요", en: "You marked it done", zh: "由你标记为完成" },
};

export const WHY_KEYS: readonly string[] = Object.keys(WHY);

const WEEKDAY_LOCALE = { ko: "ko-KR", en: "en-US", zh: "zh-CN" } as const;

/** null for a reason this version does not know. */
export function whyLine(reason: string, language?: string | null): string | null {
  const words = Object.hasOwn(WHY, reason) ? WHY[reason] : undefined;
  return words?.[toShippedLanguage(language)] ?? learnedLine(reason, language);
}

/** The owner's own mail got no answer: since when, and what could be done. */
export function silentSince(sentAt: Date, timeZone: string, language?: string | null): string {
  const shipped: ShippedLanguage = toShippedLanguage(language);
  const recent = Date.now() - sentAt.getTime() < 7 * 86_400_000;
  const day = new Intl.DateTimeFormat(WEEKDAY_LOCALE[shipped], {
    timeZone,
    ...(recent ? { weekday: "long" } : { month: "long", day: "numeric" }),
  }).format(sentAt);
  return {
    ko: `${day}부터 답이 없어요. 다시 물어볼까요?`,
    en: `No answer since ${day}. Ask again?`,
    zh: `从${day}起没有回复，要再问一次吗？`,
  }[shipped];
}
