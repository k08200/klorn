/**
 * Runs whole made-up mailboxes (benchmark/mail-flow/STATES-FORMAT.md) through the product's own
 * code for the four states: matters, rules, the exact request to the model, replies and the
 * clock. Nothing is given to the model that the product does not have.
 *
 *   KLORN_TEST_PG_URL=postgresql://…@127.0.0.1/… npx tsx scripts/mail-state-bench.ts \
 *     --sets=/path/states-1a.json,/path/states-1b.json [--export=/path/requests.jsonl]
 *   … --expected           as if the model read every mail as the set has it: what the code alone gets wrong
 *   … --expected --answers=/path/said.json   the same, with what a model once said of some mails
 *                          ({"<mail id>": {…}}): what the code makes of it now
 *   … --run [--runs=2] [--cap-usd=0.25] [--out=/path/answers.json]
 *
 * --reading=rules|floor|whole picks how mail is read (MAIL_STATE_READING, mail-state/whole.ts).
 *
 * Without --run it costs nothing: it counts the calls, prices them and can write every request
 * out. With --run it needs a key, asks the model, scores, and stops before the next call once
 * the cap is spent. It makes and deletes users of its own, so it refuses any database that is
 * not on this machine.
 */

import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

interface SetMail {
  id: string;
  thread: string;
  at: string;
  dir: "in" | "out";
  from: string;
  to: string;
  senderCheck?: "pass" | "fail" | "none";
  automaticHeaders?: boolean;
  subject: string;
  body: string;
}
interface Expected {
  after: string | null;
  now: string;
  matter: string | null;
  state: string;
  ring: boolean;
  situation: number | null;
}
interface Mailbox {
  id: string;
  owner: string;
  zone: string;
  lang: string;
  mails: SetMail[];
  matters: { id: string; threads: string[] }[];
  expect: Expected[];
}
interface Judged extends Expected {
  box: string;
  given: string;
  reason: string | null;
  rang: boolean;
  /** What the model said of the mail, and what code had to go by. */
  said?: string;
}

const arg = (name: string, fallback = "") =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const RUN = process.argv.includes("--run");
const EXPECTED = !RUN && process.argv.includes("--expected");
const RUNS = RUN ? Number(arg("runs", "1")) : 1;
const CAP_USD = Number(arg("cap-usd", "0.25"));
if (!(RUNS > 0) || !(CAP_USD > 0)) throw new Error("bad --runs or --cap-usd");

const url = process.env.KLORN_TEST_PG_URL ?? "";
if (!["127.0.0.1", "localhost", "[::1]"].includes(URL.canParse(url) ? new URL(url).hostname : "")) {
  throw new Error("KLORN_TEST_PG_URL must name a test database on this machine");
}
process.env.NODE_ENV ??= "test";
process.env.DATABASE_URL = url;
process.env.FOUR_STATES_ENABLED = "true";
const READING = arg("reading", "rules");
if (!["rules", "floor", "whole"].includes(READING)) throw new Error("bad --reading");
process.env.MAIL_STATE_READING = READING;

const { prisma } = await import("../src/db.js");
const { noteNewMail } = await import("../src/mail-state/intake.js");
const { threadKeyOf } = await import("../src/mail-state/matters.js");
const { resetOwnMails } = await import("../src/mail-state/conversation.js");
const { readingsDone, resetReadings } = await import("../src/mail-state/reading-queue.js");
const { recordSentMessage } = await import("../src/mail/sent-messages.js");
const { estimateModelCostUsd } = await import("../src/llm/model-fallback.js");
const { createCompletion } = await import("../src/llm/openai.js");

const boxes = arg("sets")
  .split(",")
  .filter(Boolean)
  .flatMap(
    (path) => (JSON.parse(readFileSync(path, "utf8")) as { mailboxes: Mailbox[] }).mailboxes,
  );
if (boxes.length === 0) throw new Error("--sets=<file>[,<file>] is missing");

let calls = 0;
let failures = 0;
let spentUsd = 0;
let stopped = false;
const exportTo = arg("export");
if (exportTo) writeFileSync(exportTo, "");

/** Letters to tokens for a mix of English, Korean and Chinese; too many rather than too few. */
const LETTERS_PER_TOKEN = 2.8;
const ANSWER_TOKENS = 250;

/** The answer about the mail at hand, for the list of misses. */
let said = "";

/** What a run without the model answers for the mail at hand. */
const recorded: Record<string, object> = arg("answers")
  ? JSON.parse(readFileSync(arg("answers"), "utf8"))
  : {};
let reading: object = { state: "mine", situation: 1 };

/** The points of a perfect reading: one open point for whoever has to move. */
const pointsFor = (state: string, body: string) => {
  const by = state === "mine" ? "owner" : state === "waiting" ? "them" : null;
  return {
    points: by ? [{ by, what: "it", now: "open" }] : [],
    next: by ?? "nobody",
    words: body.trim().split("\n")[0].slice(0, 80),
  };
};

/** What a perfect reader says to the questions of whole.ts. */
const wholeAnswer = (state: string, ring: boolean, body: string) => ({
  ...pointsFor(state, body),
  points: pointsFor(state, body).points.map((one) => ({
    ...one,
    quote: body.trim().split("\n")[0].slice(0, 80),
    day: null,
  })),
  state,
  alarm: ring,
  trap: false,
});
const NOTHING_LEFT = { owner: null, them: null };

/** The bench has no mailbox: the set's own sent mails stand in for it. */
let sent: Array<{ thread: string; id: string; at: Date; subject: string; text: string }> = [];
resetOwnMails(async (_userId, { threadId }) => sent.filter(({ thread }) => thread === threadId));

resetReadings(async (params) => {
  calls += 1;
  const floor = String(params.messages[0].content).startsWith("A mail is about to be put away");
  if (exportTo) appendFileSync(exportTo, `${JSON.stringify(params)}\n`);
  if (!RUN) {
    const letters = params.messages.reduce((sum, { content }) => sum + String(content).length, 0);
    spentUsd += estimateModelCostUsd(params.model, letters / LETTERS_PER_TOKEN, ANSWER_TOKENS);
    return { choices: [{ message: { content: JSON.stringify(floor ? NOTHING_LEFT : reading) } }] };
  }
  if (spentUsd >= CAP_USD) {
    stopped = true;
    throw new Error("the cap is spent");
  }
  try {
    const answer = await createCompletion(params, { priority: "background" });
    const { prompt_tokens = 0, completion_tokens = 0 } = answer.usage ?? {};
    // Full price: what the provider's cache saves comes off this.
    spentUsd += estimateModelCostUsd(params.model, prompt_tokens, completion_tokens);
    said += `${said && " || "}${answer.choices[0]?.message?.content ?? ""}`;
    return answer;
  } catch (err) {
    failures += 1;
    throw err;
  }
});

const addressOf = (header: string) => /<([^>]+)>/.exec(header)?.[1] ?? header.trim();

/** What a person would see of this conversation at that moment (state-sql.ts, by another clock). */
async function shownAt(userId: string, thread: string | undefined, now: Date) {
  const row =
    thread === undefined
      ? null
      : await prisma.mailMatterThread.findUnique({
          where: {
            userId_threadKey: {
              userId,
              threadKey: threadKeyOf({ id: "", threadId: thread, linkedInboxAccountId: null }),
            },
          },
          include: { matter: true },
        });
  const matter = row?.matter;
  if (!matter) return { given: "no matter", reason: null, rang: false };
  const late = matter.state === "waiting" && matter.comesBackAt && matter.comesBackAt <= now;
  const given = matter.state === "new" ? "unsorted" : late ? "mine" : matter.state;
  return { given, reason: late ? "silent" : matter.reason, rang: matter.ring };
}

async function readBox(box: Mailbox): Promise<Judged[]> {
  const own = addressOf(box.mails.find((mail) => mail.dir === "out")?.from ?? box.mails[0].to);
  const { id: userId } = await prisma.user.create({
    data: { email: own, name: box.owner },
  });
  await prisma.automationConfig.create({ data: { userId, timezone: box.zone } as never });
  sent = [];
  try {
    const judged: Judged[] = [];
    const judge = async (expected: Expected, thread: string | undefined) =>
      judged.push({
        ...expected,
        box: box.id,
        said: expected.after ? said : undefined,
        ...(await shownAt(userId, thread, new Date(expected.now))),
      });
    const open = [...box.expect];
    for (const mail of box.mails) {
      const at = new Date(mail.at);
      said = "";
      // Moments without a mail that lie before this one.
      for (const expected of open.filter((one) => one.after === null && new Date(one.now) < at)) {
        open.splice(open.indexOf(expected), 1);
        await judge(expected, threadOf(box, expected, at));
      }
      if (mail.dir === "out") {
        sent.push({
          thread: mail.thread,
          id: mail.id,
          at,
          subject: mail.subject,
          text: mail.body,
        });
        const known = box.expect.find((one) => one.after === mail.id);
        if (EXPECTED && known) {
          reading =
            recorded[mail.id] ??
            (READING === "whole"
              ? wholeAnswer(known.state, false, mail.body)
              : pointsFor(known.state, mail.body));
        }
        await recordSentMessage(userId, {
          gmailId: mail.id,
          threadId: mail.thread,
          to: mail.to,
          subject: mail.subject,
          sentAt: at,
          inbox: "primary",
          origin: "user",
          text: mail.body,
        });
        await readingsDone();
      } else {
        const { id } = await prisma.emailMessage.create({
          data: {
            userId,
            gmailId: `${mail.id}-${randomUUID()}`,
            threadId: mail.thread,
            from: mail.from,
            fromAddress: addressOf(mail.from).toLowerCase(),
            to: mail.to || own,
            subject: mail.subject,
            body: mail.body,
            dmarcPass: mail.senderCheck === "none" ? null : mail.senderCheck === "pass",
            autoResponseHeaders: {
              autoSubmitted: mail.automaticHeaders ? "auto-generated" : null,
              precedence: null,
              listId: null,
              xAutoreply: null,
              xAutorespond: null,
              xAutoResponseSuppress: null,
            },
            labels: ["INBOX"],
            receivedAt: at,
          },
        });
        const known = box.expect.find((one) => one.after === mail.id);
        if (EXPECTED && known) {
          const whole = READING === "whole" && wholeAnswer(known.state, known.ring, mail.body);
          reading =
            recorded[mail.id] ??
            (whole || {
              situation: known.situation,
              state: known.state,
              send: "none",
              ring: known.ring,
              ...pointsFor(known.state, mail.body),
            });
        }
        await noteNewMail(userId, id);
        await readingsDone();
      }
      for (const expected of open.filter((one) => one.after === mail.id)) {
        open.splice(open.indexOf(expected), 1);
        await judge(expected, mail.thread);
      }
    }
    for (const expected of open) await judge(expected, threadOf(box, expected, null));
    return judged;
  } finally {
    await prisma.user.delete({ where: { id: userId } });
  }
}

/** The conversation of a matter that spoke last before a moment. */
function threadOf(box: Mailbox, { matter }: Expected, before: Date | null): string | undefined {
  const threads = box.matters.find(({ id }) => id === matter)?.threads ?? [];
  return box.mails
    .filter((mail) => threads.includes(mail.thread) && (!before || new Date(mail.at) < before))
    .at(-1)?.thread;
}

const share = (part: number, whole: number) => `${part} of ${whole}`;
const everything: Judged[][] = [];
for (let run = 1; run <= RUNS && !stopped; run++) {
  const judged: Judged[] = [];
  for (const box of boxes) judged.push(...(await readBox(box)));
  everything.push(judged);
  if (!RUN && !EXPECTED) break;
  const wrong = judged.filter((one) => one.given !== one.state);
  const hidden = judged.filter(
    (one) => one.state === "mine" && (one.given === "done" || one.given === "see"),
  );
  const byMail = judged.filter((one) => one.after !== null);
  console.log(`run ${run}: right state ${share(judged.length - wrong.length, judged.length)}`);
  console.log(`  the owner's shown as done: ${hidden.filter((o) => o.given === "done").length}`);
  console.log(`  the owner's shown as to read: ${hidden.filter((o) => o.given === "see").length}`);
  console.log(`  a ring missed: ${byMail.filter((one) => one.ring && !one.rang).length}`);
  console.log(`  rang for nothing: ${byMail.filter((one) => !one.ring && one.rang).length}`);
  const rings = byMail.filter((one) => one.ring !== one.rang && !wrong.includes(one));
  for (const one of [...wrong, ...rings]) {
    console.log(
      `  ${one.box} ${one.after ?? one.now} (${one.situation ?? "time"}): ${one.state}, given ${one.given} (${one.reason})${one.ring === one.rang || !one.after ? "" : one.ring ? ", did not ring" : ", rang"}`,
    );
    // Made-up mail only: what was said shows whether the reading or a guard was wrong.
    if (RUN && one.after) console.log(`    said: ${one.said?.replace(/\s+/g, " ") || "not asked"}`);
  }
}
const out = arg("out");
if (out) writeFileSync(out, JSON.stringify(everything, null, 1));
const money = `$${spentUsd.toFixed(4)}`;
console.log(
  RUN
    ? `${calls} calls, ${failures} failed, ${money} at full price${stopped ? "; STOPPED at the cap, the last run is incomplete" : ""}`
    : `${boxes.length} mailboxes, ${everything[0].length} moments, ${calls} calls: about ${money} a run without the provider's cache. Nothing was asked.`,
);
await prisma.$disconnect();
process.exit(stopped || failures > 0 ? 1 : 0);
