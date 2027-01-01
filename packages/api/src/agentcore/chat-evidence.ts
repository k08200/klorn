/**
 * Evidence for a chat question, found by code in every stored mail
 * (CHAT_FINDER_ENABLED). The plan (chat-plan.ts) says what to look for, in several
 * languages and spellings; this file scores all mails by it and hands over the
 * fitting sentences word for word (chat-passages.ts) with what is known about each
 * mail. No model is asked and no mailbox is called.
 *
 * It never claims completeness: `enough` is false when no mail holds all that was
 * looked for, and the caller then searches the mailboxes themselves.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { parseFactsV1 } from "../judge/v3/facts-schema.js";
import { storedBodyText } from "../mail/mime-text.js";
import { logDbFailure } from "../report-db-failure.js";
import { Semaphore } from "../semaphore.js";
import { addDaysToDateKey, localDateTimeToUtc } from "../time-zone.js";
import { passagesOf, wordTests } from "./chat-passages.js";
import type { AskFilter, QuestionPlan } from "./chat-plan.js";

/** Mails whose sender, subject and summary are compared. */
const SCAN_MAILS = 20_000;
/** Bodies compared at first; the older ones only when these do not answer. */
const SCAN_BODIES = 5_000;
const SCAN_TIMEOUT_MS = 4_000;
const MAX_HITS = 300;
/** Mails that come with quotes, and further ones of which only a line is shown. */
const QUOTED_MAILS = 8;
/** With the quoted ones well below MAX_CHAT_SOURCES: a later look-up needs refs too. */
const LISTED_MAILS = 7;
const QUOTE_CHARS = 3_600;
const QUOTE_CHARS_THINKING = 9_000;
const MAIL_CHARS = 1_600;
const MAIL_CHARS_THINKING = 4_000;

/** Comparing many bodies is work for the database: few at a time in one process. */
const scans = new Semaphore(2);

/** When only the kind of request is asked for, mails without stored facts are found by these. */
const ASK_WORDS: Record<AskFilter, readonly string[]> = {
  pay: [
    "invoice",
    "payment due",
    "amount due",
    "please pay",
    "청구서",
    "납부",
    "입금",
    "결제 요청",
    "付款",
    "账单",
    "发票",
    "缴费",
  ],
  reply: [
    "let me know",
    "please reply",
    "get back to",
    "답장",
    "회신",
    "답변 부탁",
    "알려주",
    "请回复",
    "回复我",
    "请告知",
  ],
  decide: [
    "please confirm",
    "approve",
    "your decision",
    "확인 부탁",
    "결정",
    "승인",
    "请确认",
    "决定",
    "批准",
  ],
  attend: ["invitation", "meeting", "join us", "참석", "회의", "초대", "参加", "会议", "邀请"],
  review: [
    "please review",
    "feedback",
    "take a look",
    "검토",
    "피드백",
    "봐주",
    "审阅",
    "请看",
    "反馈",
  ],
  provide: [
    "please send",
    "attach",
    "submit",
    "보내주",
    "제출",
    "전달 부탁",
    "请发",
    "提交",
    "请提供",
  ],
};

interface Hit {
  id: string;
  threadId: string | null;
  receivedAt: Date;
  bulk: boolean;
  /** One per group: 0 nowhere, 1 in the body, 2 summary or beginning, 3 subject, 4 sender. */
  places: number[];
}

export interface StoredMail {
  id: string;
  threadId: string | null;
  account: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  [known: string]: unknown;
}

export interface Evidence {
  mails: StoredMail[];
  /** At least one mail holds everything that was looked for. */
  enough: boolean;
  /** Fitting mails, also those not shown; null when the search was cut. */
  total: number | null;
}

/** A Postgres regular expression that finds any of the words as they are written. */
export function anyWordPattern(words: readonly string[]): string {
  return words
    .map((word) => {
      const literal = word
        .normalize("NFC")
        .replace(/[\\^$.|?*+()[\]{}]/g, "\\$&")
        // "Min su", "Min-su" and "Minsu" are one name; so are "견적 요청" and "견적요청".
        .replace(/[\s-]+/g, "[\\s-]*");
      // A Latin word begins where a word begins: "bill" is not in "possibility".
      return /^[a-z0-9]/i.test(word) ? `\\m${literal}` : literal;
    })
    .join("|");
}

const groupsOf = (plan: QuestionPlan): string[][] => {
  const groups = [...plan.people, ...plan.words];
  if (groups.length > 0 || plan.asks.length === 0) return groups;
  return plan.asks.map((ask) => [...ASK_WORDS[ask]]);
};

function mailWindow(plan: QuestionPlan, timeZone: string): Prisma.Sql {
  // For a calendar question the days are those of the event, not of the mail.
  const after = plan.calendar ? null : plan.after;
  const before = plan.calendar ? null : plan.before;
  return Prisma.sql`${after ? Prisma.sql`AND m."receivedAt" >= ${localDateTimeToUtc(after, "00:00", timeZone)}` : Prisma.empty} ${
    before
      ? Prisma.sql`AND m."receivedAt" < ${localDateTimeToUtc(addDaysToDateKey(before, 1), "00:00", timeZone)}`
      : Prisma.empty
  }`;
}

const NOT_THROWN_AWAY = Prisma.sql`NOT (m.labels && ARRAY['SPAM','TRASH']::text[])`;

/** All mails that hold at least one of the groups, those with most of them first. */
async function scan(
  userId: string,
  groups: readonly (readonly string[])[],
  window: Prisma.Sql,
  bodies: number,
): Promise<Hit[]> {
  const patterns = groups.map(anyWordPattern);
  const any = patterns.join("|");
  const place = (pattern: string) => Prisma.sql`CASE
      WHEN n."from" ~* ${pattern} THEN 4
      WHEN n.subject ~* ${pattern} THEN 3
      WHEN n.rest ~* ${pattern} THEN 2
      WHEN n.held AND n.body ~* ${pattern} THEN 1
      ELSE 0 END`;
  const query = Prisma.sql`
    WITH n AS MATERIALIZED (
      SELECT x.*, (x.nr <= ${bodies} AND x.body ~* ${any}) AS held
      FROM (
        SELECT m.id, m."threadId", m."receivedAt", m."from", m.subject, m.body,
               concat_ws(' ', m.snippet, m.summary, m."keyPoints"::text) AS rest,
               (m."listUnsubscribeUrl" IS NOT NULL OR m."listUnsubscribeMailto" IS NOT NULL) AS bulk,
               row_number() OVER (ORDER BY m."receivedAt" DESC) AS nr
        FROM "EmailMessage" m
        WHERE m."userId" = ${userId} AND ${NOT_THROWN_AWAY} ${window}
        ORDER BY m."receivedAt" DESC
        LIMIT ${SCAN_MAILS}
      ) x
      WHERE concat_ws(' ', x."from", x.subject, x.rest) ~* ${any} OR (x.nr <= ${bodies} AND x.body ~* ${any})
    ), p AS (
      SELECT n.id, n."threadId", n."receivedAt", n.bulk,
             ARRAY[${Prisma.join(patterns.map(place))}]::int[] AS places
      FROM n
    )
    SELECT * FROM p
    ORDER BY cardinality(array_remove(p.places, 0)) DESC, p."receivedAt" DESC
    LIMIT ${MAX_HITS}`;
  const [, hits] = await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('statement_timeout', ${String(SCAN_TIMEOUT_MS)}, true)`,
    prisma.$queryRaw<Hit[]>(query),
  ]);
  return hits;
}

const PLACE_WORTH = [0, 2, 3, 4, 5];

/** Best first. A group few mails hold says more than one that stands everywhere. */
export function rankHits(hits: readonly Hit[], now: Date): Hit[] {
  const groups = hits[0]?.places.length ?? 0;
  const weights = Array.from({ length: groups }, (_, g) => {
    const holding = hits.filter((h) => h.places[g] > 0).length;
    return 1 + Math.log(MAX_HITS / Math.max(1, holding));
  });
  const score = (hit: Hit) => {
    const sum = hit.places.reduce((s, place, g) => s + PLACE_WORTH[place] * weights[g], 0);
    const all = hit.places.filter((p) => p > 0).length / groups;
    const ageDays = Math.max(0, now.getTime() - hit.receivedAt.getTime()) / 86_400_000;
    return sum * all * (1 + 0.5 / (1 + ageDays / 30)) * (hit.bulk ? 0.7 : 1);
  };
  return hits
    .map((hit) => ({ hit, score: score(hit) }))
    .sort((a, b) => b.score - a.score || b.hit.receivedAt.getTime() - a.hit.receivedAt.getTime())
    .map(({ hit }) => hit);
}

/** Mails in which a stored fact asks for one of these. */
async function asking(userId: string, asks: readonly AskFilter[], window: Prisma.Sql) {
  const kinds = asks.map((kind) => JSON.stringify([{ kind }]));
  return prisma.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM "AttentionFacts" f
    JOIN "EmailMessage" m ON m.id = f."sourceId" AND m."userId" = f."userId"
    WHERE f."userId" = ${userId} AND f.source = 'EMAIL' AND m."repliedAt" IS NULL
      AND m."receivedAt" > now() - interval '60 days'
      AND f.facts->'asks' @> ANY(${kinds}::jsonb[])
      AND ${NOT_THROWN_AWAY} ${window}
    ORDER BY m."receivedAt" DESC LIMIT ${LISTED_MAILS}`;
}

/** The newest mails of the window, for a question that names a time and nothing else. */
async function newest(userId: string, window: Prisma.Sql) {
  return prisma.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM "EmailMessage" m
    WHERE m."userId" = ${userId} AND ${NOT_THROWN_AWAY} ${window}
    ORDER BY m."receivedAt" DESC LIMIT 40`;
}

const MAIL_SELECT = {
  id: true,
  gmailId: true,
  threadId: true,
  linkedInboxAccountId: true,
  from: true,
  to: true,
  subject: true,
  snippet: true,
  summary: true,
  isRead: true,
  needsReply: true,
  repliedAt: true,
  receivedAt: true,
  attachments: { select: { filename: true }, take: 5 },
} satisfies Prisma.EmailMessageSelect;

type MailRow = Prisma.EmailMessageGetPayload<{ select: typeof MAIL_SELECT }>;

/** The mail's id as the mail tools give it: the provider's for Gmail, ours elsewhere. */
async function accountNames(userId: string) {
  const [user, token, linked] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    prisma.userToken.findFirst({
      where: { userId, provider: "google" },
      select: { googleEmail: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { userId },
      select: { id: true, email: true, provider: true },
    }),
  ]);
  const byId = new Map(linked.map((a) => [a.id, a]));
  return {
    name: (row: Pick<MailRow, "linkedInboxAccountId">) =>
      row.linkedInboxAccountId
        ? (byId.get(row.linkedInboxAccountId)?.email ?? "")
        : token?.googleEmail || user?.email || "primary",
    id: (row: Pick<MailRow, "id" | "gmailId" | "linkedInboxAccountId">) =>
      !row.linkedInboxAccountId || byId.get(row.linkedInboxAccountId)?.provider === "GOOGLE"
        ? row.gmailId
        : row.id,
  };
}

/** One line of each mail, in the order of `ids`. */
export async function storedMailLines(
  userId: string,
  ids: readonly string[],
): Promise<Array<{ key: string; row: MailRow; line: StoredMail }>> {
  if (ids.length === 0) return [];
  const [rows, names] = await Promise.all([
    prisma.emailMessage.findMany({ where: { userId, id: { in: [...ids] } }, select: MAIL_SELECT }),
    accountNames(userId),
  ]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const files = row.attachments.map((a) => a.filename);
    return [
      {
        key: id,
        row,
        line: {
          id: names.id(row),
          threadId: row.threadId,
          account: names.name(row),
          from: row.from,
          to: row.to,
          subject: row.subject,
          date: row.receivedAt.toISOString(),
          ...(row.isRead ? {} : { unread: true }),
          ...(row.repliedAt
            ? { userAnswered: row.repliedAt.toISOString() }
            : row.needsReply
              ? { waitsForUser: true }
              : {}),
          ...(files.length > 0 ? { files } : {}),
        },
      },
    ];
  });
}

/** What is known of these mails beside their text: open requests, promises, sent answers. */
async function knownOf(userId: string, rows: readonly MailRow[]) {
  const ids = rows.map((r) => r.id);
  const threads = [...new Set(rows.flatMap((r) => (r.threadId ? [r.threadId] : [])))];
  const [facts, promises, sent] = await Promise.all([
    prisma.attentionFacts.findMany({
      where: { userId, source: "EMAIL", sourceId: { in: ids } },
      select: { sourceId: true, facts: true },
    }),
    prisma.commitment.findMany({
      where: { userId, threadId: { in: threads }, status: "OPEN" },
      select: { threadId: true, title: true, owner: true, dueAt: true, dueText: true },
      take: 20,
    }),
    prisma.sentMessage.findMany({
      where: { userId, threadId: { in: threads } },
      orderBy: { sentAt: "desc" },
      select: { threadId: true, sentAt: true },
      take: 40,
    }),
  ]);
  const asks = new Map(
    facts.map((f) => [
      f.sourceId,
      (parseFactsV1(f.facts).facts?.asks ?? []).map(({ kind, object, due }) => ({
        kind,
        object,
        ...(due ? { due } : {}),
      })),
    ]),
  );
  return (row: MailRow, firstOfThread: boolean) => {
    const own = asks.get(row.id) ?? [];
    // What holds for the conversation stands once, on its first mail.
    const open = firstOfThread ? promises.filter((p) => p.threadId === row.threadId) : [];
    const answers = firstOfThread ? sent.filter((s) => s.threadId === row.threadId) : [];
    return {
      ...(own.length > 0 ? { asks: own } : {}),
      ...(open.length > 0
        ? {
            promises: open.map((p) => ({
              what: p.title,
              by: p.owner === "USER" ? "user" : "them",
              ...(p.dueAt ? { due: p.dueAt.toISOString() } : p.dueText ? { due: p.dueText } : {}),
            })),
          }
        : {}),
      ...(answers[0] ? { userLastWrote: answers[0].sentAt.toISOString() } : {}),
    };
  };
}

/** The first mails with their quotes, then a line of each of the others. */
async function withQuotes(
  userId: string,
  order: readonly string[],
  groups: readonly (readonly string[])[],
  thinking: boolean,
): Promise<StoredMail[]> {
  const lines = await storedMailLines(userId, order.slice(0, QUOTED_MAILS + LISTED_MAILS));
  const quoted = lines.slice(0, QUOTED_MAILS);
  const [texts, known] = await Promise.all([
    prisma.emailMessage.findMany({
      where: { userId, id: { in: quoted.map((m) => m.key) } },
      select: { id: true, body: true, htmlBody: true },
    }),
    knownOf(
      userId,
      quoted.map((m) => m.row),
    ),
  ]);
  const textOf = new Map(texts.map((t) => [t.id, storedBodyText(t.body, t.htmlBody).text]));
  const tests = wordTests(groups);
  let left = thinking ? QUOTE_CHARS_THINKING : QUOTE_CHARS;
  const threads = new Set<string>();
  const shown = quoted.map(({ key, row, line }, i) => {
    const text = textOf.get(key) ?? row.snippet ?? "";
    // The best mail may take the most; the ones after it share what is left.
    const fair = Math.ceil(left / Math.max(1, Math.min(4, quoted.length - i)));
    const most = thinking ? MAIL_CHARS_THINKING : MAIL_CHARS;
    const { quotes, more } = passagesOf(text, tests, Math.min(left, i === 0 ? most : fair));
    left -= quotes.reduce((sum, q) => sum + q.length, 0);
    const thread = row.threadId ?? row.id;
    const first = !threads.has(thread);
    threads.add(thread);
    return { ...line, ...known(row, first), quotes, ...(more ? { more: true } : {}) };
  });
  return [
    ...shown,
    ...lines
      .slice(QUOTED_MAILS)
      .map(({ line, row }) => ({ ...line, snippet: row.summary || row.snippet || "" })),
  ];
}

/** The newest mail of the best conversations stands beside what was found in them: there the matter ends. */
async function withNewestOfThread(userId: string, ranked: readonly Hit[]): Promise<string[]> {
  const best: Hit[] = [];
  const perThread = new Map<string, number>();
  for (const hit of ranked) {
    const thread = hit.threadId ?? hit.id;
    const count = perThread.get(thread) ?? 0;
    if (count >= 3) continue;
    perThread.set(thread, count + 1);
    best.push(hit);
  }
  const threads = [...new Set(best.slice(0, 4).flatMap((h) => (h.threadId ? [h.threadId] : [])))];
  const last =
    threads.length === 0
      ? []
      : await prisma.emailMessage.findMany({
          where: { userId, threadId: { in: threads } },
          orderBy: { receivedAt: "desc" },
          distinct: ["threadId"],
          select: { id: true, threadId: true },
        });
  const ids: string[] = [];
  for (const hit of best) {
    ids.push(hit.id);
    const newestOne = last.find((m) => m.threadId === hit.threadId && m.threadId !== null);
    if (newestOne) ids.push(newestOne.id);
  }
  return [...new Set(ids)];
}

const NOTHING: Evidence = { mails: [], enough: false, total: 0 };

/** Everything the stored mails say about the plan. Never throws: a failure is "not enough". */
export async function findEvidence(
  userId: string,
  plan: QuestionPlan,
  timeZone: string,
  now = new Date(),
): Promise<Evidence> {
  const groups = groupsOf(plan);
  const window = mailWindow(plan, timeZone);
  const named = plan.words.length + plan.people.length > 0;
  try {
    return await scans.run(async () => {
      if (groups.length === 0) {
        if (plan.calendar || (!plan.after && !plan.before)) return NOTHING;
        const ids = (await newest(userId, window)).map((m) => m.id);
        const lines = await storedMailLines(userId, ids);
        return {
          mails: lines.map(({ line, row }) => ({
            ...line,
            snippet: row.summary || row.snippet || "",
          })),
          enough: ids.length > 0,
          total: ids.length < 40 ? ids.length : null,
        };
      }
      const requests = plan.asks.length > 0 ? await asking(userId, plan.asks, window) : [];
      const fits = (hits: readonly Hit[]) =>
        hits.filter((h) => h.places.every((p) => p > 0)).length;
      let hits = await scan(userId, groups, window, SCAN_BODIES);
      if (fits(hits) === 0) hits = await scan(userId, groups, window, SCAN_MAILS);
      const ranked = rankHits(hits, now);
      const found = await withNewestOfThread(userId, ranked);
      const asked = requests.map((r) => r.id);
      const order = [...new Set(named ? [...found, ...asked] : [...asked, ...found])];
      return {
        mails: await withQuotes(userId, order, groups, plan.thinking),
        enough: fits(hits) > 0 || (!named && asked.length > 0),
        total: hits.length < MAX_HITS ? fits(hits) : null,
      };
    });
  } catch (err) {
    logDbFailure("[CHAT] search in stored mail failed", err, { ids: { userId } });
    return NOTHING;
  }
}
