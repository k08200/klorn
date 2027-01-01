/**
 * What the checklist's notifications say, in the user's notification language
 * (AutomationConfig.notificationLanguage). The item's title stays as they wrote it.
 */

import { clampText } from "../../notify/clamp-text.js";
import {
  type NotificationLanguage,
  resolveNotificationLanguage,
} from "../../notify/notification-strings.js";
import { addDaysToDateKey, localDateKey } from "../../time-zone.js";

/** Titles named before "+2". */
const NAMED_MAX = 3;
const NAME_MAX = 40;
const TITLE_MAX = 120;
/** Rung this long after its time, the text says when it was due instead of "now". */
const ON_TIME_MS = 2 * 60_000;

interface Copy {
  now: (time: string) => string;
  was: (time: string) => string;
  again: string;
  several: (count: number) => string;
  today: (count: number) => string;
  done: string;
  hour: string;
  tomorrow: string;
  yesterday: string;
}

const COPY: Record<NotificationLanguage, Copy> = {
  en: {
    now: (time) => `${time}, time to do this`,
    was: (time) => `This was for ${time}`,
    again: "You asked to be reminded again",
    several: (n) => `${n} things to do now`,
    today: (n) => (n === 1 ? "1 thing to do today" : `${n} things to do today`),
    done: "Done",
    hour: "In 1 hour",
    tomorrow: "Tomorrow",
    yesterday: "yesterday",
  },
  ko: {
    now: (time) => `${time}, 지금 할 시간이에요`,
    was: (time) => `${time}에 하기로 한 일이에요`,
    again: "다시 알려 달라고 하신 일이에요",
    several: (n) => `지금 할 일 ${n}개`,
    today: (n) => `오늘 할 일 ${n}개`,
    done: "끝냈어요",
    hour: "1시간 뒤",
    tomorrow: "내일",
    yesterday: "어제",
  },
  zh: {
    now: (time) => `${time}，该做这件事了`,
    was: (time) => `原定时间：${time}`,
    again: "您要求再次提醒",
    several: (n) => `现在有 ${n} 件事要做`,
    today: (n) => `今天有 ${n} 件事要做`,
    done: "已完成",
    hour: "1小时后",
    tomorrow: "明天",
    yesterday: "昨天",
  },
};

export interface RingingItem {
  id: string;
  title: string;
  /** The time that rings. */
  remindAt: Date;
  dueDate: Date | null;
}

const flat = (title: string, max: number) => clampText(title.replace(/\s+/g, " ").trim(), max);

function named(titles: readonly string[]): string {
  const shown = titles.slice(0, NAMED_MAX).map((t) => flat(t, NAME_MAX));
  const rest = titles.length - NAMED_MAX;
  return shown.join(", ") + (rest > 0 ? ` +${rest}` : "");
}

/** "3:00 PM", with "yesterday" before it when quiet hours held it over midnight. */
function timeOf(at: Date, now: Date, zone: string, language: NotificationLanguage): string {
  const time = new Intl.DateTimeFormat(language, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone,
  }).format(at);
  const today = localDateKey(now, zone);
  return localDateKey(at, zone) === addDaysToDateKey(today, -1)
    ? `${COPY[language].yesterday} ${time}`
    : time;
}

/** One item rings as itself, several at the same time as one summary. */
export function ringText(
  items: readonly RingingItem[],
  now: Date,
  zone: string,
  lang: string | null | undefined,
): { title: string; body: string } {
  const language = resolveNotificationLanguage(lang);
  const copy = COPY[language];
  const [first] = items;
  if (items.length > 1) {
    return { title: copy.several(items.length), body: named(items.map((i) => i.title)) };
  }
  const time = timeOf(first.remindAt, now, zone, language);
  const late = now.getTime() - first.remindAt.getTime() > ON_TIME_MS;
  const again = first.dueDate?.getTime() !== first.remindAt.getTime();
  return {
    title: flat(first.title, TITLE_MAX),
    body: again ? copy.again : late ? copy.was(time) : copy.now(time),
  };
}

export function morningText(titles: readonly string[], lang: string | null | undefined) {
  const copy = COPY[resolveNotificationLanguage(lang)];
  return { title: copy.today(titles.length), body: named(titles) };
}

/** The buttons, most used first: a browser that shows only two shows these two. */
export function ringActions(lang: string | null | undefined) {
  const copy = COPY[resolveNotificationLanguage(lang)];
  return [
    { action: "task-done", title: copy.done },
    { action: "task-hour", title: copy.hour },
    { action: "task-tomorrow", title: copy.tomorrow },
  ];
}
