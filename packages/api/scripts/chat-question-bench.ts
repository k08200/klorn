/**
 * Questions to the chat over a made-up mailbox: today's way and the cheaper one
 * (CHAT_FINDER_ENABLED), side by side, each answer graded by code.
 *
 *   npx tsx scripts/chat-question-bench.ts --search          no model: the search alone
 *   npx tsx scripts/chat-question-bench.ts --ways=today-haiku,new-auto --cap=1.00
 *     [--only=id,id] [--limit=24]
 *
 * Needs DATABASE_URL of an empty database with every migration; it refuses any other
 * host than this machine. The mailbox is answered by a stand-in for Gmail, so both
 * ways read the same mail. It asks question by question through all ways, and stops
 * before the next one could pass --cap (dollars, from the usage log).
 */

import { randomBytes, randomUUID } from "node:crypto";
import { google } from "googleapis";

process.env.TOKEN_ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
// One made-up user asks everything at once; --cap is the limit here.
process.env.LLM_USER_RPM = "500";
process.env.DAILY_COST_CAP_CENTS = "300";
process.env.GLOBAL_DAILY_COST_CAP_CENTS = "300";
process.env.JWT_SECRET ||= randomBytes(32).toString("hex");
process.env.GOOGLE_CLIENT_ID ||= "made-up";
process.env.GOOGLE_CLIENT_SECRET ||= "made-up";

const host = new URL(process.env.DATABASE_URL ?? "postgresql://missing").hostname;
if (host !== "localhost" && host !== "127.0.0.1")
  throw new Error("only a database on this machine");

const { prisma } = await import("../src/db.js");
const { encryptToken } = await import("../src/crypto-tokens.js");
const { runChatTurn } = await import("../src/agentcore/chat-engine.js");
const { findEvidence } = await import("../src/agentcore/chat-evidence.js");
const { OPEN_PLAN } = await import("../src/agentcore/chat-plan.js");
const { localDateKey, addDaysToDateKey, localDateTimeToUtc } = await import("../src/time-zone.js");
const { CURATED_MODEL_IDS } = await import("../src/llm/model-catalog.js");
const set = await import("./chat-question-set.js");

const arg = (name: string, fallback = "") =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

const WAYS = {
  "today-haiku": { finder: false, model: null },
  "today-sonnet": { finder: false, model: "claude-sonnet-5-6" },
  "today-opus": { finder: false, model: "claude-opus-5-6" },
  "new-auto": { finder: true, model: null },
  "new-sonnet": { finder: true, model: "claude-sonnet-5-6" },
  "new-opus": { finder: true, model: "claude-opus-5-6" },
} as const;
// A pick outside today's list would be ignored.
(CURATED_MODEL_IDS as string[]).push("claude-sonnet-5-6", "claude-opus-5-6");
type Way = keyof typeof WAYS;

const now = new Date();
const today = localDateKey(now, set.ZONE);
const days = set.daysFrom(today);
const mails = set.mailbox(days).map((mail, i) => ({
  ...mail,
  id: `m${String(i).padStart(4, "0")}`,
  threadId: `t-${mail.thread ?? i}`,
  at: new Date(now.getTime() - mail.daysAgo * 86_400_000 - i * 1_000),
}));
type Mail = (typeof mails)[number];

// --- The stand-in for Gmail: search and read, nothing else. ---

const fold = (text: string) => text.normalize("NFKC").toLowerCase();
const holds = (text: string, word: string) => {
  const w = fold(word.replace(/^"|"$/g, "")).trim();
  if (!w) return true;
  const at = fold(text);
  if (!/^[\x20-\x7e]+$/.test(w)) return at.includes(w);
  const literal = w.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${literal}(?![a-z0-9])`).test(at);
};
function fits(mail: Mail, term: string): boolean {
  if (term.startsWith("-")) return !fits(mail, term.slice(1));
  const [, key, value] = /^([a-z_]+):(.*)$/i.exec(term) ?? [];
  const span = /^(\d+)([dmy])$/.exec(value ?? "");
  const back = span ? Number(span[1]) * { d: 1, m: 30, y: 365 }[span[2] as "d" | "m" | "y"] : 0;
  const when = Date.parse((value ?? "").replaceAll("/", "-"));
  switch (key?.toLowerCase()) {
    case "from":
      return value === "me" ? mail.sent === true : holds(mail.from, value);
    case "to":
      return value === "me" ? !mail.sent : holds(mail.to ?? set.ME, value);
    case "subject":
      return holds(mail.subject, value.replace(/^\(|\)$/g, ""));
    case "newer_than":
      return mail.daysAgo <= back;
    case "older_than":
      return mail.daysAgo > back;
    case "after":
      return Number.isNaN(when) || mail.at.getTime() >= when;
    case "before":
      return Number.isNaN(when) || mail.at.getTime() < when;
    case "is":
      return value === "unread" ? mail.unread === true : value === "read" ? !mail.unread : true;
    case "in":
      return value === "sent" ? mail.sent === true : value === "inbox" ? !mail.sent : true;
    case "has":
    case "filename":
      return false;
    default:
      return holds(`${mail.from} ${mail.to ?? ""} ${mail.subject} ${mail.body}`, term);
  }
}
function search(query: string): Mail[] {
  // (a OR b) and {a b} are one choice; everything side by side must hold.
  const choices: string[][] = [];
  const rest = query
    .replace(/([a-z]+:)?\(([^)]*)\)/gi, (_w, key: string | undefined, inner: string) => {
      const words = inner.split(/\s+OR\s+/).map((t) => (key ?? "") + t.trim());
      if (words.length > 1) choices.push(words);
      else choices.push(...(inner.match(/"[^"]*"|\S+/g) ?? []).map((t) => [(key ?? "") + t]));
      return " ";
    })
    .replace(/\{([^}]*)\}/g, (_w, inner: string) => {
      choices.push(inner.match(/\S*"[^"]*"|\S+/g) ?? []);
      return " ";
    });
  const terms = rest.match(/\S*"[^"]*"|\S+/g) ?? [];
  for (let i = 0; i < terms.length; i++) {
    if (terms[i] === "AND") continue;
    if (terms[i] === "OR" && terms[i + 1]) choices.at(-1)?.push(terms[++i]);
    else choices.push([terms[i]]);
  }
  return mails
    .filter((mail) => choices.every((choice) => choice.some((term) => fits(mail, term))))
    .sort((a, b) => b.at.getTime() - a.at.getTime());
}
const asGmail = (mail: Mail) => ({
  id: mail.id,
  threadId: mail.threadId,
  labelIds: [mail.sent ? "SENT" : "INBOX", ...(mail.unread ? ["UNREAD"] : [])],
  snippet: mail.body.slice(0, 150).replace(/\s+/g, " "),
  internalDate: String(mail.at.getTime()),
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: mail.from },
      { name: "To", value: mail.to ?? set.ME },
      { name: "Subject", value: mail.subject },
      { name: "Date", value: mail.at.toUTCString() },
      { name: "Message-ID", value: `<${mail.id}@made-up.example>` },
    ],
    body: { data: Buffer.from(mail.body).toString("base64url") },
  },
});
const gone = () => Object.assign(new Error("Requested entity was not found."), { code: 404 });
const standIn = {
  users: {
    messages: {
      list: async (p: { q?: string; labelIds?: string[]; maxResults?: number }) => ({
        data: {
          messages: search(p.q ?? "in:inbox")
            .slice(0, p.maxResults ?? 30)
            .map(({ id, threadId }) => ({ id, threadId })),
        },
      }),
      get: async (p: { id: string }) => {
        const mail = mails.find((m) => m.id === p.id);
        if (!mail) throw gone();
        return { data: asGmail(mail) };
      },
    },
    threads: {
      get: async (p: { id: string }) => {
        const all = mails.filter((m) => m.threadId === p.id);
        if (all.length === 0) throw gone();
        return { data: { messages: all.map(asGmail) } };
      },
    },
    getProfile: async () => ({ data: { emailAddress: "jamie@northlane.example" } }),
  },
};
Object.defineProperty(google, "gmail", { value: () => standIn });

// --- The same mail as the sync would have stored it. ---

const userId = randomUUID();
async function fill() {
  await prisma.user.deleteMany({ where: { email: "jamie@northlane.example" } });
  await prisma.user.create({
    data: {
      id: userId,
      email: "jamie@northlane.example",
      passwordHash: "x",
      plan: "PRO",
      automationConfig: { create: { timezone: set.ZONE } },
    },
  });
  await prisma.userToken.create({
    data: {
      userId,
      provider: "google",
      accessToken: encryptToken("made-up"),
      refreshToken: encryptToken("made-up"),
      expiresAt: new Date(now.getTime() + 86_400_000),
      googleEmail: "jamie@northlane.example",
    },
  });
  await prisma.emailMessage.createMany({
    data: mails
      .filter((m) => !m.sent)
      .map((m) => ({
        userId,
        gmailId: m.id,
        threadId: m.threadId,
        from: m.from,
        to: set.ME,
        subject: m.subject,
        body: m.body,
        snippet: m.body.slice(0, 150),
        labels: ["INBOX"],
        isRead: !m.unread,
        needsReply: m.needsReply === true,
        receivedAt: m.at,
        listUnsubscribeUrl: m.bulk ? "https://shop.example/u" : null,
      })),
  });
  const waiting = await prisma.emailMessage.findMany({
    where: { userId, needsReply: true },
    select: { id: true, subject: true, receivedAt: true },
  });
  await prisma.attentionItem.createMany({
    data: waiting.map((m) => ({
      userId,
      source: "EMAIL" as const,
      sourceId: m.id,
      type: "REPLY_NEEDED" as const,
      tier: "QUEUE" as const,
      title: m.subject ?? "",
      surfacedAt: m.receivedAt,
    })),
  });
  await prisma.sentMessage.createMany({
    data: mails
      .filter((m) => m.sent)
      .map((m) => ({
        userId,
        gmailId: m.id,
        threadId: m.threadId,
        to: m.to ?? "",
        subject: m.subject,
        sentAt: m.at,
        inbox: "primary",
      })),
  });
  await prisma.calendarEvent.createMany({
    data: set.events.map((e) => {
      const minutes = Math.round((e.hour % 1) * 60);
      const clock = `${String(Math.floor(e.hour)).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
      const start = localDateTimeToUtc(addDaysToDateKey(today, e.day), clock, set.ZONE);
      return {
        userId,
        title: e.title,
        startTime: start,
        endTime: new Date(start.getTime() + e.hours * 3_600_000),
        location: e.location ?? null,
        provider: "LOCAL" as const,
      };
    }),
  });
}

const dollars = async () => {
  const sum = await prisma.llmUsageLog.aggregate({ _sum: { costMicroCents: true }, _count: true });
  return { usd: (sum._sum.costMicroCents ?? 0) / 1_000_000, calls: sum._count };
};
/** The log is written beside the answer: wait until it stands still. */
async function settled() {
  let last = await dollars();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const next = await dollars();
    if (next.calls === last.calls) return next;
    last = next;
  }
}

const keyOf = new Map(mails.map((m) => [m.id, m.key]));
const all = set.questions(days);
const only = arg("only").split(",").filter(Boolean);
const asked = all
  .filter((q) => only.length === 0 || only.includes(q.id))
  .slice(0, Number(arg("limit", "99")));

/** The words of the question itself and its translation stand in for the model's plan. */
const WORDS_OF: Record<string, { words?: string[][]; people?: string[][] }> = {
  "en-en-invoice": { people: [["Dana", "다나"]], words: [["invoice", "청구서", "发票"]] },
  "ko-ko-deposit": {
    words: [
      ["보증금", "deposit", "押金"],
      ["임대", "lease", "租"],
    ],
  },
  "en-ko-rent": { people: [["Minsu Kim", "Minsu", "김민수"]], words: [["rent", "월세", "租金"]] },
  "ko-en-launch": { people: [["프리야", "Priya"]], words: [["launch", "출시", "发布"]] },
  "ko-zh-flight": {
    words: [
      ["flight", "비행기", "항공", "航班"],
      ["Shanghai", "상하이", "上海"],
    ],
  },
  "zh-en-invoice": { people: [["Dana"]], words: [["发票", "invoice", "청구서"]] },
  "zh-zh-insurance": { words: [["保险", "insurance", "보험"]] },
  "en-zh-insurance": { words: [["insurance", "보험", "保险"]] },
  "en-old": { words: [["wifi", "wi-fi", "guest network", "와이파이", "无线"]] },
  "none-wedding": {
    words: [
      ["wedding", "결혼", "婚礼"],
      ["Busan", "부산", "釜山"],
    ],
  },
  "none-salary": { people: [["민수", "Minsu"]], words: [["연봉", "salary", "年薪"]] },
  "none-refund": { words: [["退款", "refund", "환불"]] },
  replied: { people: [["Priya", "프리야"]], words: [["launch", "출시", "发布"]] },
  promised: { people: [["프리야", "Priya"]] },
  compare: {
    words: [
      ["brochure", "브로슈어", "宣传册"],
      ["quote", "견적", "报价"],
    ],
  },
  "why-more": { people: [["Dana", "다나"]], words: [["invoice", "청구서", "发票"]] },
  draft: { people: [["이서연", "Seoyeon"]] },
  event: { people: [["이서연", "Seoyeon"]], words: [["interview", "인터뷰", "采访"]] },
  "follow-up": {
    words: [
      ["임대", "lease"],
      ["월세", "rent"],
    ],
  },
};

async function searchOnly() {
  let bad = 0;
  for (const q of asked) {
    const words = WORDS_OF[q.id];
    if (!words) continue;
    const plan = { ...OPEN_PLAN, calendar: false, ...words };
    const began = Date.now();
    const found = await findEvidence(userId, plan, set.ZONE, now);
    const text = JSON.stringify(found.mails);
    const keys = found.mails.slice(0, 5).map((m) => keyOf.get(m.id));
    const stored = (q.from ?? []).filter((key) => !mails.find((m) => m.key === key)?.sent);
    const ok = q.nothing
      ? !found.enough
      : stored.every((key) => keys.includes(key)) &&
        (q.card || ["replied", "promised"].includes(q.id) || q.must.every((m) => m.test(text)));
    if (!ok) bad++;
    console.log(
      `${ok ? "ok  " : "BAD "} ${q.id.padEnd(16)} ${Date.now() - began} ms, ${text.length} chars, enough ${found.enough}: ${keys.join(", ")}`,
    );
  }
  console.log(`\n${bad} bad`);
  return bad;
}

interface Row {
  way: Way;
  id: string;
  good: boolean;
  why: string;
  usd: number;
  calls: number;
  ms: number;
  model: string;
}

async function askAll() {
  const ways = arg("ways", "new-auto").split(",") as Way[];
  for (const way of ways) if (!WAYS[way]) throw new Error(`no such way: ${way}`);
  const cap = Number(arg("cap", "0.10"));
  if (!(cap > 0 && cap <= 3)) throw new Error("--cap must be over 0 and at most 3 dollars");
  const rows: Row[] = [];
  let spent = await settled();
  let dearest = 0.05;
  outer: for (const q of asked) {
    for (const way of ways) {
      if (spent.usd + dearest * 1.5 > cap) {
        console.log(`STOPPED at $${spent.usd.toFixed(3)}: the next question could pass $${cap}`);
        break outer;
      }
      const { finder, model } = WAYS[way];
      process.env.CHAT_FINDER_ENABLED = String(finder);
      process.env.CHAT_AUTO_MODEL_ENABLED = String(finder);
      await prisma.user.update({ where: { id: userId }, data: { chatModel: model ?? "" } });
      const began = Date.now();
      const turn = await runChatTurn({
        userId,
        history: q.before ?? [],
        userText: q.ask,
        sources: true,
      });
      const ms = Date.now() - began;
      const after = await settled();
      const usd = after.usd - spent.usd;
      dearest = Math.max(dearest, usd);
      const card = turn.eventDraft ? JSON.stringify(turn.eventDraft) : "";
      const said = `${turn.reply}\n${card}`;
      const why = [
        ...(turn.error ? [`failed: ${turn.errorCode}`] : []),
        ...q.must.filter((m) => !m.test(said)).map((m) => `misses ${m}`),
        ...(q.never ?? []).filter((m) => m.test(said)).map((m) => `says ${m}`),
        ...(q.card && !turn.eventDraft ? ["no card"] : []),
      ].join("; ");
      rows.push({
        way,
        id: q.id,
        good: !why,
        why,
        usd,
        calls: after.calls - spent.calls,
        ms,
        model: turn.model ?? model ?? "default",
      });
      spent = after;
      console.log(
        `\n### ${q.id} | ${way} | ${why ? `BAD ${why}` : "ok"} | $${usd.toFixed(4)} | ${rows.at(-1)?.calls} calls | ${ms} ms | ${rows.at(-1)?.model}\nQ: ${q.ask}\nA: ${said.trim().slice(0, 1_500)}`,
      );
      if (turn.errorCode) {
        console.log("STOPPED: a turn failed");
        break outer;
      }
    }
  }
  console.log("\n| way | asked | right | $ a question | dearest | calls | seconds |");
  console.log("|---|---|---|---|---|---|---|");
  for (const way of ways) {
    const own = rows.filter((r) => r.way === way);
    if (own.length === 0) continue;
    const mean = (pick: (r: Row) => number) => own.reduce((s, r) => s + pick(r), 0) / own.length;
    console.log(
      `| ${way} | ${own.length} | ${own.filter((r) => r.good).length} | ${mean((r) => r.usd).toFixed(4)} | ${Math.max(...own.map((r) => r.usd)).toFixed(4)} | ${mean((r) => r.calls).toFixed(1)} | ${(mean((r) => r.ms) / 1_000).toFixed(1)} |`,
    );
  }
  console.log(`\nSpent in all: $${spent.usd.toFixed(4)}`);
}

await fill();
console.log(`${mails.length} mails, ${asked.length} questions, today ${today}`);
let bad = 0;
if (process.argv.includes("--search")) bad = await searchOnly();
else await askAll();
await prisma.user.delete({ where: { id: userId } });
await prisma.$disconnect();
process.exit(bad > 0 ? 1 : 0);
