/**
 * Answers that need no model (CHAT_FINDER_ENABLED): what is in the calendar, who
 * waits for the user, whom the user waits for, what is unread. They come from the
 * same reads the screens use, so the chat and Home never say two things.
 *
 * Only for a question that is nothing but this, in a language written here. In every
 * other case, and when a read fails, the answer is null and the models go on.
 */

import { prisma } from "../db.js";
import { waitingOnThreads } from "../mail/sent-messages.js";
import { buildNeedsYou } from "../routes/today-needs-you.js";
import { addDaysToDateKey, localDateKey, localDateTimeToUtc } from "../time-zone.js";
import { stripUntrusted } from "../untrusted.js";
import { storedMailLines } from "./chat-evidence.js";
import type { PlanLanguage, QuestionPlan } from "./chat-plan.js";

const MAX_LINES = 15;
const MAX_EVENTS = 50;

export interface CodeAnswerDeps {
  userId: string;
  timeZone: string;
  now: Date;
  /** chatListEvents, as a step of the turn. */
  listEvents(args: Record<string, unknown>): Promise<string>;
  /** Hands out the `[S1]` of each mail, "" when sources are off. */
  cite(mails: Array<Record<string, unknown>>): string[];
}

/** Mail text inside an answer: one line, and nothing in it is a link or a mark-up. */
function plain(value: unknown, max = 90): string {
  const text = stripUntrusted(typeof value === "string" ? value : "")
    .replace(/[\s\u2028\u2029]+/g, " ")
    .replace(/[[\]<>*_`#|\\]/g, "")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const nameOf = (from: unknown) => {
  const text = plain(
    typeof from === "string" ? from.replace(/<[^>]*>/g, "").replace(/"/g, "") : "",
    50,
  );
  return text || plain(typeof from === "string" ? from.replace(/[<>]/g, "") : "", 50);
};

const LOCALE: Record<PlanLanguage, string> = { en: "en-US", ko: "ko-KR", zh: "zh-CN" };

const dayText = (key: string, language: PlanLanguage) =>
  new Intl.DateTimeFormat(LOCALE[language], {
    month: "long",
    day: "numeric",
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${key}T00:00:00Z`));

const timeText = (iso: string, language: PlanLanguage, timeZone: string) =>
  new Intl.DateTimeFormat(LOCALE[language], {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));

const WORDS = {
  en: {
    nothingOn: (days: string) => `There is nothing in your calendar on ${days}.`,
    on: (days: string, n: number) => `${days}: ${n} ${n === 1 ? "event" : "events"}.`,
    allDay: "all day",
    until: (a: string, b: string) => `${a} to ${b}`,
    noneForMe: "Nobody is waiting for you right now.",
    forMe: (n: number) => (n === 1 ? "One thing waits for you." : `${n} things wait for you.`),
    olderForMe: "Older mail that may still need your answer:",
    partly: "Some of it could not be read just now, so there may be more.",
    noneForThem:
      "You are not waiting for anybody: every mail you sent in the last 30 days has an answer.",
    forThem: (n: number) =>
      `${n} ${n === 1 ? "mail" : "mails"} you sent ${n === 1 ? "has" : "have"} no answer yet.`,
    days: (n: number) => `${n} ${n === 1 ? "day" : "days"}`,
    noneUnread: "You have no unread mail.",
    unread: (n: number) => `You have ${n} unread ${n === 1 ? "mail" : "mails"}.`,
    newest: (n: number) => `The newest ${n}:`,
    more: (n: number) => `And ${n} more.`,
  },
  ko: {
    nothingOn: (days: string) => `${days}에는 일정이 없습니다.`,
    on: (days: string, n: number) => `${days} 일정은 ${n}개입니다.`,
    allDay: "하루 종일",
    until: (a: string, b: string) => `${a}~${b}`,
    noneForMe: "지금 답을 기다리는 사람은 없습니다.",
    forMe: (n: number) => `처리할 것이 ${n}개 있습니다.`,
    olderForMe: "전에 온 메일 중 아직 답장이 필요할 수 있는 것입니다.",
    partly: "일부는 지금 읽지 못해서 더 있을 수 있습니다.",
    noneForThem: "기다리는 답장이 없습니다. 최근 30일 동안 보낸 메일에 모두 답이 왔습니다.",
    forThem: (n: number) => `보낸 메일 중 ${n}개에 아직 답이 없습니다.`,
    days: (n: number) => `${n}일째`,
    noneUnread: "안 읽은 메일이 없습니다.",
    unread: (n: number) => `안 읽은 메일이 ${n}개 있습니다.`,
    newest: (n: number) => `최근 ${n}개입니다.`,
    more: (n: number) => `그 밖에 ${n}개가 더 있습니다.`,
  },
  zh: {
    nothingOn: (days: string) => `${days}没有日程。`,
    on: (days: string, n: number) => `${days}有 ${n} 个日程。`,
    allDay: "全天",
    until: (a: string, b: string) => `${a}–${b}`,
    noneForMe: "现在没有人在等你回复。",
    forMe: (n: number) => `有 ${n} 件事等你处理。`,
    olderForMe: "较早的邮件中可能还需要你回复的：",
    partly: "有一部分暂时无法读取，可能还有更多。",
    noneForThem: "你没有在等任何回复：最近 30 天发出的邮件都已收到回复。",
    forThem: (n: number) => `你发出的邮件中有 ${n} 封还没有回复。`,
    days: (n: number) => `已等 ${n} 天`,
    noneUnread: "没有未读邮件。",
    unread: (n: number) => `有 ${n} 封未读邮件。`,
    newest: (n: number) => `最新的 ${n} 封：`,
    more: (n: number) => `另外还有 ${n} 项。`,
  },
} as const;

const list = (lines: readonly string[]) => lines.map((line) => `- ${line}`).join("\n");
const joined = (...parts: Array<string | false>) => parts.filter(Boolean).join("\n\n");

interface ToolEvent {
  summary?: string;
  start: string;
  end: string;
  allDay?: boolean;
  location?: string;
}

async function calendar(plan: QuestionPlan, language: PlanLanguage, deps: CodeAnswerDeps) {
  const first = plan.after ?? plan.before;
  const last = plan.before ?? plan.after;
  if (!first || !last || last < first) return null;
  const answer = JSON.parse(
    await deps.listEvents({ start_date: first, end_date: last, max_results: MAX_EVENTS }),
  ) as { events?: ToolEvent[]; error?: unknown };
  if (answer.error || !Array.isArray(answer.events)) return null;
  const { events } = answer;
  // More than one answer can show: then the question deserves a reader.
  if (events.length >= MAX_EVENTS) return null;
  const w = WORDS[language];
  const days =
    first === last
      ? dayText(first, language)
      : w.until(dayText(first, language), dayText(last, language));
  if (events.length === 0) return w.nothingOn(days);
  const lines = events.map((event) => {
    const day = event.allDay ? event.start : localDateKey(new Date(event.start), deps.timeZone);
    const when = event.allDay
      ? w.allDay
      : w.until(
          timeText(event.start, language, deps.timeZone),
          timeText(event.end, language, deps.timeZone),
        );
    const place = plain(event.location, 60);
    return `${first === last ? "" : `${dayText(day, language)}, `}${when}: ${plain(event.summary)}${place ? ` (${place})` : ""}`;
  });
  return joined(w.on(days, events.length), list(lines));
}

const OLDER_DAYS = 30;
const MAX_OLDER = 8;

/** Mail from before Home's window that still asks for an answer: Home no longer shows it. */
async function olderUnanswered(userId: string, now: Date, shown: ReadonlySet<string>) {
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      needsReply: true,
      repliedAt: null,
      listUnsubscribeUrl: null,
      listUnsubscribeMailto: null,
      receivedAt: { gte: new Date(now.getTime() - OLDER_DAYS * 86_400_000) },
      NOT: { labels: { hasSome: ["SPAM", "TRASH"] } },
    },
    orderBy: { receivedAt: "desc" },
    take: 60,
    select: { id: true, threadId: true, receivedAt: true },
  });
  const threads = [...new Set(rows.flatMap((m) => (m.threadId ? [m.threadId] : [])))];
  const sent = await prisma.sentMessage.findMany({
    where: { userId, threadId: { in: threads } },
    select: { threadId: true, sentAt: true },
  });
  const seen = new Set<string>();
  return rows
    .filter((m) => {
      const thread = m.threadId ?? m.id;
      if (shown.has(m.id) || seen.has(thread)) return false;
      seen.add(thread);
      return !sent.some((s) => s.threadId === m.threadId && s.sentAt > m.receivedAt);
    })
    .map((m) => m.id);
}

async function waitingForMe(language: PlanLanguage, deps: CodeAnswerDeps) {
  const { items, incomplete } = await buildNeedsYou(
    deps.userId,
    { kind: "all" },
    { now: deps.now, language, ownQueue: true },
  );
  const w = WORDS[language];
  const older = await olderUnanswered(deps.userId, deps.now, new Set(items.map((i) => i.sourceId)));
  if (items.length + older.length === 0) return incomplete.length > 0 ? null : w.noneForMe;
  const shown = items.slice(0, MAX_LINES);
  const olderShown = older.slice(0, MAX_OLDER);
  const mails = new Map(
    (
      await storedMailLines(deps.userId, [
        ...shown.filter((i) => i.from).map((i) => i.sourceId),
        ...olderShown,
      ])
    ).map((m) => [m.key, m.line]),
  );
  const refs = deps.cite([...mails.values()]);
  const refOf = new Map([...mails.keys()].map((key, i) => [key, refs[i]]));
  const lines = shown.map((item) => {
    const who = item.from ? `${nameOf(item.from)}: ` : "";
    const why = plain(item.why, 120);
    return `${who}${plain(item.title)}${why ? ` (${why})` : ""}${refOf.get(item.sourceId) ?? ""}`;
  });
  const olderLines = olderShown.flatMap((id) => {
    const mail = mails.get(id);
    return mail ? [`${nameOf(mail.from)}: ${plain(mail.subject)}${refOf.get(id) ?? ""}`] : [];
  });
  return joined(
    items.length > 0 && w.forMe(items.length),
    list(lines),
    items.length > shown.length && w.more(items.length - shown.length),
    olderLines.length > 0 && w.olderForMe,
    list(olderLines),
    older.length > olderShown.length && w.more(older.length - olderShown.length),
    incomplete.length > 0 && w.partly,
  );
}

async function waitingForThem(language: PlanLanguage, deps: CodeAnswerDeps) {
  const items = await waitingOnThreads(deps.userId, { now: deps.now, minDays: 1 });
  const w = WORDS[language];
  if (items.length === 0) {
    // Nothing sent at all is not "everybody answered": a reader looks in the mailbox.
    const sent = await prisma.sentMessage.count({ where: { userId: deps.userId }, take: 1 });
    return sent > 0 ? w.noneForThem : null;
  }
  const shown = items.slice(0, MAX_LINES);
  return joined(
    w.forThem(items.length),
    list(
      shown.map(
        (i) => `${nameOf(i.to.split(",")[0])}: ${plain(i.subject)} (${w.days(i.daysWaiting)})`,
      ),
    ),
    items.length > shown.length && w.more(items.length - shown.length),
  );
}

async function unread(plan: QuestionPlan, language: PlanLanguage, deps: CodeAnswerDeps) {
  const where = {
    userId: deps.userId,
    isRead: false,
    NOT: { labels: { hasSome: ["SPAM", "TRASH"] } },
    receivedAt: {
      ...(plan.after ? { gte: localDateTimeToUtc(plan.after, "00:00", deps.timeZone) } : {}),
      ...(plan.before
        ? { lt: localDateTimeToUtc(addDaysToDateKey(plan.before, 1), "00:00", deps.timeZone) }
        : {}),
    },
  };
  const [total, newest] = await Promise.all([
    prisma.emailMessage.count({ where }),
    prisma.emailMessage.findMany({
      where,
      orderBy: { receivedAt: "desc" },
      take: 10,
      select: { id: true },
    }),
  ]);
  const w = WORDS[language];
  if (total === 0) return w.noneUnread;
  const mails = (
    await storedMailLines(
      deps.userId,
      newest.map((m) => m.id),
    )
  ).map((m) => m.line);
  const refs = deps.cite(mails);
  return joined(
    `${w.unread(total)}${total > mails.length ? ` ${w.newest(mails.length)}` : ""}`,
    list(mails.map((m, i) => `${nameOf(m.from)}: ${plain(m.subject)}${refs[i]}`)),
  );
}

/** The whole answer, or null when a model has to give it. May throw when a read fails. */
export async function codeAnswer(plan: QuestionPlan, deps: CodeAnswerDeps): Promise<string | null> {
  const { language, kind } = plan;
  // A name or a matter in the question narrows it in a way only a reader can.
  if (!language || kind === "other" || plan.people.length + plan.words.length > 0) return null;
  if (plan.thinking || plan.prepares) return null;
  switch (kind) {
    case "calendar":
      return calendar(plan, language, deps);
    case "waiting_for_me":
      return plan.after || plan.before ? null : waitingForMe(language, deps);
    case "waiting_for_them":
      return plan.after || plan.before ? null : waitingForThem(language, deps);
    case "unread":
      return unread(plan, language, deps);
  }
}
