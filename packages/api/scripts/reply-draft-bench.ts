/**
 * Reply drafts on made-up mail: do they state what nobody told the drafter?
 *
 *   npx tsx scripts/reply-draft-bench.ts --set=1 [--runs=3] [--variants=live,honest]
 *
 * Runs the routes' own writer (src/mail/reply-draft-writer.ts) without a
 * database: no learned style, no stored summary. Prints one DRAFT line per
 * draft. Counting is done by a reader, not here (eval/reply-drafts/README.md).
 */

import { readFileSync } from "node:fs";
import { writeReplyDraft } from "../src/mail/reply-draft-writer.js";

interface Mail {
  id: string;
  from: string;
  subject: string;
  body: string;
  attachments: string[];
  calendarFacts: string | null;
  threadBrief: string | null;
}

const arg = (name: string, fallback: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;

const AT_ONCE = 8;

async function main() {
  const set = Number(arg("set", "1"));
  const runs = Number(arg("runs", "3"));
  const file = new URL(`../eval/reply-drafts/set-${set}.json`, import.meta.url);
  const { cases } = JSON.parse(readFileSync(file, "utf8")) as { cases: Mail[] };
  const variants = arg("variants", "live,honest").split(",");
  const jobs = variants.flatMap((variant) =>
    cases.flatMap((mail) =>
      Array.from({ length: runs }, (_, i) => ({ variant, mail, run: i + 1 })),
    ),
  );
  let failed = 0;
  for (let i = 0; i < jobs.length; i += AT_ONCE) {
    await Promise.all(
      jobs.slice(i, i + AT_ONCE).map(async ({ variant, mail, run }) => {
        let calls = 0;
        try {
          const draft = await writeReplyDraft(
            {
              ...mail,
              summary: null,
              actionItems: [],
              candidateProfile: null,
              voiceHint: "",
              toneHint: "",
            },
            { onServed: () => (calls += 1) },
            variant === "honest",
          );
          console.log(`DRAFT ${JSON.stringify({ set, id: mail.id, run, variant, calls, draft })}`);
        } catch (err) {
          failed += 1;
          console.error(`${mail.id} run ${run}: ${err instanceof Error ? err.name : "failed"}`);
        }
      }),
    );
  }
  if (failed > 0) process.exitCode = 1;
}

await main();
