# Email triage benchmark (draft, not published)

Product-neutral: every mail is labelled with three answers (when must the
recipient act, what is it, does it need a reply), and a product's folders are a
mapping from those answers. The standard is
[`docs/benchmark/email-triage-standard.md`](../../docs/benchmark/email-triage-standard.md).
**The labels here are candidates, not an answer key** (standard §8).

Run from the repository root, Node 20+, no install.

| command | what it does |
|---|---|
| `node benchmark/email-triage/score.mjs --pred=out.jsonl` | Scores an output file with the three answers per mail. |
| `… score.mjs --pred=out.jsonl --mapping=benchmark/email-triage/mappings/klorn-5-lanes.json` | Also (or only, for `{"id","folder"}` lines) scores folders through a product's mapping. |
| `TRIAGE_API_KEY=… node benchmark/email-triage/predict.mjs --model=<name> --out=out.jsonl` | Asks a model the three questions (`--api=openai` for any OpenAI-compatible endpoint incl. local ones via `--base-url`, or `--api=anthropic`). Costs money on a hosted model; `--limit=20` first. |
| `node benchmark/email-triage/agreement.mjs --a=sheet-A.csv --b=sheet-B.csv` | Agreement between two human labelers. |
| `node benchmark/email-triage/convert-lane-bench.mjs` | Regenerates `data/` from Klorn's lane benchmark. |
| `node benchmark/email-triage/make-labelling-sheet.mjs` | Regenerates the 200-mail labelling sheets. |
| `node benchmark/email-triage/make-labelling-page.mjs` | Regenerates `labelling/label.html`, the offline page for labelling the same 200 mails with buttons. Run it after the sheets or the page's sources change. |
| `node benchmark/email-triage/adapters/klorn-lane-run.mjs --in=run.json --out=pred.jsonl` | Example adapter from a product's own output. |
| `node --test benchmark/email-triage/test.mjs` | Tests of the tooling. |
| `node --test benchmark/email-triage/test-labelling-page.mjs` | Browser test of the labelling page, up to `agreement.mjs`. Needs `pnpm install` and Playwright's Chromium (or `CHROMIUM_PATH`). |

Files: `data/boundary.mails.jsonl` (937 mails), `data/boundary.candidate-labels.jsonl`,
`mappings/` (Klorn's five lanes; four levels without a scheduling folder),
`labelling/` (sheets and instructions), `prompt.md` (the question prompt).
