/**
 * Proves that the server's own path can list a request only the model reads:
 * made-up mails are stored in a throwaway database, Today is loaded as the
 * route loads it, and the rows it leaves are read back. Picking, prompt,
 * provider chain, pacer, parsing and storing are the server's; nothing is
 * injected. The benches measure how well the model reads; this only shows that
 * its yes arrives.
 *
 *   DATABASE_URL=<throwaway, migrated> ANTHROPIC_API_KEY=... npx tsx scripts/quote-request-live-path.ts
 *
 * One call per mail that reaches the model, 40 at most: about $0.01.
 * Exit 0 when at least 90% of the requests are stored as such, no other mail is,
 * and Today lists as many of them as it shows at once.
 */

import { randomUUID } from "node:crypto";
import {
  loadRequestCases,
  mailText,
  type RequestCase,
} from "../src/__tests__/fixtures/quote-request/harness.js";
import { mainPipeline } from "../src/__tests__/fixtures/quote-request/pipelines.js";
import { isAutomatedSender } from "../src/judge/keyword-policy.js";

const { hostname } = new URL(process.env.DATABASE_URL ?? "postgresql://unset/");
if (hostname !== "localhost" && hostname !== "127.0.0.1") {
  console.error("DATABASE_URL must be a local throwaway database: nothing was run");
  process.exit(1);
}
process.env.NODE_ENV ??= "development";
process.env.QUOTE_REQUEST_MODEL_READ_ENABLED = "true";
if (process.env.LIVE_PATH_FORMS !== "true") delete process.env.QUOTE_REQUEST_FORMS_ENABLED;

const PER_GROUP = 10;
const WAIT_MS = 15 * 60_000;
const LANGS = ["en", "ko"] as const;

/** The shape of each answer as the provider sent it: key names and types, before any parsing. */
const shapes = new Map<string, number>();
const shapeOf = (value: unknown): string =>
  typeof value === "object" && value !== null
    ? `{${Object.entries(value)
        .map(([key, inner]) => `${key}: ${shapeOf(inner)}`)
        .sort()
        .join(", ")}}`
    : typeof value;
const send = globalThis.fetch;
globalThis.fetch = async (...args) => {
  const response = await send(...args);
  if (response.headers.get("content-type")?.includes("json")) {
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { content?: Array<{ type: string; input?: unknown }> } | null;
    for (const { type, input } of Array.isArray(body?.content) ? body.content : []) {
      const shape = `${type} ${shapeOf(input)}`;
      shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
    }
  }
  return response;
};

const { prisma } = await import("../src/db.js");
const { MODEL_READ_EVENT } = await import("../src/mail/quote-request-model-queue.js");
const { MAX_MODEL_FINDS, todayCustomerReplies } = await import(
  "../src/mail/today-customer-replies.js"
);

/** Mails from people that the word rule does not read, so that only the model can say yes. */
const all = loadRequestCases("everyday").filter(
  (item) => !mainPipeline.read(item) && !isAutomatedSender(item.from),
);
const picked = LANGS.flatMap((lang) =>
  [true, false].flatMap((request) =>
    all.filter((item) => item.lang === lang && item.request === request).slice(0, PER_GROUP),
  ),
);

const { id: userId } = await prisma.user.create({
  data: { email: `live-path-${randomUUID()}@example.com`, plan: "PRO" },
});
// A connected Gmail account whose tokens open nothing: Today lists from the
// database and says that Gmail could not be checked.
await prisma.userToken.create({
  data: { userId, provider: "google", accessToken: "none", refreshToken: null },
});
const ids = new Map<string, RequestCase>();
for (const [i, item] of picked.entries()) {
  const id = randomUUID();
  ids.set(id, item);
  await prisma.emailMessage.create({
    data: {
      id,
      userId,
      gmailId: `made-up-${id}`,
      threadId: `made-up-${id}`,
      from: item.from,
      to: "owner@example.com",
      ...mailText(item),
      labels: ["INBOX"],
      receivedAt: new Date(Date.now() - (i + 1) * 60_000),
    },
  });
}

type Meta = { emailId: string; request: boolean; unreadable?: true };
const answers = async () =>
  (await prisma.analyticsEvent.findMany({ where: { userId, event: MODEL_READ_EVENT } })).map(
    ({ meta }) => meta as unknown as Meta,
  );

await todayCustomerReplies(userId);
const deadline = Date.now() + WAIT_MS;
while ((await answers()).length < ids.size && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 3_000));
}

let good = true;
console.log("| language | mails | read by the model | stored yes | listed on Today | unreadable |");
console.log("| --- | --- | --- | --- | --- | --- |");
const stored = await answers();
// Beside its page Today shows at most MAX_MODEL_FINDS that only the model read.
const { replies, undatedQuotes = [] } = await todayCustomerReplies(userId);
const listed = new Set([...replies, ...undatedQuotes].map(({ emailId }) => emailId));
for (const lang of LANGS) {
  for (const request of [true, false]) {
    const group = [...ids]
      .filter(([, item]) => item.lang === lang && item.request === request)
      .map(([id]) => id);
    const mine = stored.filter(({ emailId }) => group.includes(emailId));
    const yes = mine.filter((answer) => answer.request).length;
    const shown = group.filter((id) => listed.has(id)).length;
    if (request ? yes < group.length * 0.9 : yes > 0) good = false;
    if (!request && shown) good = false;
    console.log(
      `| ${lang} | ${group.length} ${request ? "requests" : "others"} | ${mine.length} | ${yes} | ${shown} | ${mine.filter(({ unreadable }) => unreadable).length} |`,
    );
  }
}

// What the server's own usage record looks like when the path works.
const usage = await prisma.llmUsageLog.findMany({
  where: { userId },
});
const tokens = usage.map(({ completionTokens }) => completionTokens).sort((a, b) => a - b);
const sum = (pick: (row: (typeof usage)[number]) => number) =>
  usage.reduce((total, row) => total + pick(row), 0);
console.log(
  `\n${usage.length} calls; served by ${[...new Set(usage.map(({ provider, model }) => `${provider} ${model}`))].join(", ")}; ` +
    `prompt tokens ${Math.round(sum((row) => row.promptTokens) / (usage.length || 1))} on average; ` +
    `answer tokens min ${tokens[0]}, median ${tokens[tokens.length >> 1]}, max ${tokens.at(-1)}; ` +
    `$${(sum((row) => row.costMicroCents) / 1_000_000).toFixed(4)}`,
);
for (const [shape, count] of shapes) console.log(`answer shape, ${count} times: ${shape}`);
if (listed.size < Math.min(MAX_MODEL_FINDS, stored.filter(({ request }) => request).length)) {
  good = false;
}
console.log(`RESULT: ${good ? "the server's path lists what the model finds" : "FAILED"}`);
await prisma.user.delete({ where: { id: userId } });
process.exit(good ? 0 : 2);
