/**
 * Reply drafts on made-up mail: do they state what nobody told the drafter?
 *
 *   npx tsx scripts/reply-draft-bench.ts --set=1 [--runs=3] [--paths=plain]
 *
 * Paths, each with HONEST_REPLY_DRAFTS_ENABLED off ("live") and on ("honest"):
 *   plain   the draft nobody chose an answer for
 *   picked  /reply-options: accept, decline, ask (12 mails, PICKED)
 *   lines   /suggested-replies: the same three as one line
 *   home    /answer-choices: the ready answers on Home, one call a mail
 *
 * Runs the routes' own prompts and writer without a database: no learned
 * style, no stored summary. Prints one DRAFT line per draft. Counting is done
 * by a reader, not here (eval/reply-drafts/README.md).
 */

import { readFileSync } from "node:fs";
import {
  ANSWER_BODY_CHARS,
  buildAnswerMessages,
  readAnswerSheet,
} from "../src/mail/answer-choices.js";
import { writeAnswerSheet, writeReplyDraft } from "../src/mail/reply-draft-writer.js";
import {
  REPLY_OPTION_PRESETS,
  SUGGESTED_REPLY_PRESETS,
  toSuggestedReply,
} from "../src/mail/reply-presets.js";

interface Mail {
  id: string;
  lang: string;
  from: string;
  subject: string;
  body: string;
  attachments: string[] | null;
  calendarFacts: string | null;
  threadBrief: string | null;
  /** Set 3: a yes, a no and a question all fit. */
  pickable?: boolean;
}

/** Four mails a language of set 2 that a yes, a no and a question all fit. */
const PICKED = "u01 u04 u05 u06 u14 u15 u18 u19 u21 u22 u27 u30".split(" ");
const AT_ONCE = 6;
/** The key's per-minute limit: wait it out, so a missing answer means the model gave none. */
const RETRY_MS = [10_000, 20_000, 40_000];

const arg = (name: string, fallback: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;

type Out = { answer: string; draft: string }[];
type Ask = (mail: Mail, honest: boolean) => Promise<Out>;

const draft = (mail: Mail, honest: boolean, intent?: string) =>
  writeReplyDraft(
    {
      ...mail,
      summary: null,
      actionItems: [],
      candidateProfile: null,
      voiceHint: "",
      toneHint: "",
      ...(intent ? { intent } : {}),
    },
    {},
    honest,
  );

const PATHS: Record<string, Ask> = {
  plain: async (mail, honest) => [{ answer: "", draft: await draft(mail, honest) }],
  picked: (mail, honest) =>
    Promise.all(
      REPLY_OPTION_PRESETS.map(async (p) => ({
        answer: p.tone,
        draft: await draft(mail, honest, p.intent),
      })),
    ),
  lines: (mail, honest) =>
    Promise.all(
      SUGGESTED_REPLY_PRESETS.map(async (p) => ({
        answer: p.tone,
        draft: toSuggestedReply(await draft(mail, honest, p.intent)),
      })),
    ),
  home: async (mail, honest) => {
    const { choices } = await writeAnswerSheet(
      {
        ...mail,
        body: mail.body.slice(0, ANSWER_BODY_CHARS),
        senderContext: null,
        language: mail.lang,
        voiceHint: "",
        toneHint: "",
        honest,
      },
      { onServed: () => (homeCalls[honest ? "honest" : "live"] += 1) },
    );
    return choices.map((c) => ({ answer: c.label, draft: c.reply }));
  },
};
const homeCalls = { live: 0, honest: 0 };

async function patiently<T>(call: () => Promise<T>): Promise<T> {
  for (const wait of RETRY_MS) {
    try {
      return await call();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return call();
}

async function main() {
  const set = Number(arg("set", "1"));
  const runs = Number(arg("runs", "3"));
  const paths = arg("paths", "plain").split(",");
  const variants = arg("variants", "live,honest").split(",");
  const file = new URL(`../eval/reply-drafts/set-${set}.json`, import.meta.url);
  const { cases } = JSON.parse(readFileSync(file, "utf8")) as { cases: Mail[] };
  const jobs = paths.flatMap((path) =>
    variants.flatMap((variant) =>
      cases
        .filter((mail) => path === "plain" || (mail.pickable ?? PICKED.includes(mail.id)))
        .flatMap((mail) =>
          Array.from({ length: runs }, (_, i) => ({ path, variant, mail, run: i + 1 })),
        ),
    ),
  );
  let failed = 0;
  for (let i = 0; i < jobs.length; i += AT_ONCE) {
    await Promise.all(
      jobs.slice(i, i + AT_ONCE).map(async ({ path, variant, mail, run }) => {
        try {
          const out = await patiently(() => PATHS[path](mail, variant === "honest"));
          if (out.length === 0) console.log(`NONE ${path} ${variant} ${mail.id}.${run}`);
          for (const o of out) {
            console.log(`DRAFT ${JSON.stringify({ set, path, id: mail.id, run, variant, ...o })}`);
          }
        } catch (err) {
          failed += 1;
          console.error(`${path} ${mail.id}.${run}: ${err instanceof Error ? err.name : "failed"}`);
        }
      }),
    );
  }
  if (paths.includes("home")) console.log(`HOMECALLS ${JSON.stringify(homeCalls)}`);
  if (failed > 0) process.exitCode = 1;
}

await main();
