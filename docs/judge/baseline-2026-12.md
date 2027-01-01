# Lane benchmark baseline — December 2026

Measured 2026-12-24 on `packages/api/eval/lane-bench-v1.json` (937 synthetic
mails) against `lane-standard.md` v1.1. Model: `claude-haiku-5-5`, the model
production runs. Three runs per pipeline, one process per run, GitHub Actions
run 51525274466 (`eval.yml`, `lane_bench=full`), branch `claude/lane-benchmark`.

No judge behaviour was changed to produce these numbers.

## 1. Headline

**Lane Score** is 100 when every mail gets the lane the standard gives it and
0 when the judge does no better than filing everything in `QUEUE`
(`laneScore`, `packages/api/src/eval-v3/metrics.ts`). In between, each wrong
lane counts by what it costs (§6).

| Pipeline | Lane Score | Exact match | Macro-F1 |
|---|---|---|---|
| **v2 — what production runs today** | **42.7** (42.8 · 42.7 · 42.7) | 52.8% | 0.527 |
| **v3.1 — facts + policy (rollout cohort only)** | **68.3** (69.2 · 68.5 · 67.3) | 78.6% | 0.786 |
| v3.2 — the same facts with the first-contact gate | 66.0 | 76.9% | 0.771 |
| No LLM — shortcuts + keyword fallback (provider down) | 6.5 | 41.1% | 0.379 |
| Everything `QUEUE` | 0.0 | 24.2% | 0.078 |

Held-out split only (284 mails, never used for tuning): v2 **42.9**, v3.1
**70.0**. Dev split (653): v2 42.7, v3.1 67.6. The two splits agree, so the
set is not easier on one side.

In plain terms: production puts a little over half of this benchmark's mail in
the lane the standard asks for. v3.1 gets about four in five. Neither is
close to 100.

## 2. Safety counts

| | v2 | v3.1 |
|---|---|---|
| `PUSH` mail hidden in `SILENT` | 0 · 0 · 0 | 0 · 0 · 0 |
| Phishing (F1) that would have rung as `PUSH` or `MEETING` | **9 of 12, every run** | 0 |
| Mail that needed the user (`PUSH`/`MEETING`/`QUEUE`) put in `SILENT` | 1 · 1 · 1 | 1 · 1 · 1 |

- The nine phishing mails v2 pushes are urgent-sounding credential, payment
  and gift-card requests (`ps-042`…`ps-052`). v2 has no notion of phishing;
  the more urgent the scam, the more surely it interrupts.
- The one hidden mail is the same in both pipelines: `cq-065`, a real
  sponsorship inquiry that Gmail filed under Promotions. The marketing
  fast-path silences anything with that label before any model reads it, and
  v3 keeps v2's shortcut lanes.

## 3. Per lane

| Lane | v2 precision | v2 recall | v3.1 precision | v3.1 recall |
|---|---|---|---|---|
| `PUSH` | 62.3% | 78.0% | 82.5% | 74.4% |
| `MEETING` | 65.2% | **27.4%** | 81.5% | 91.1% |
| `QUEUE` | **35.0%** | 74.2% | 65.8% | 92.5% |
| `INFO` | 82.7% | **40.1%** | 86.0% | 72.8% |
| `SILENT` | 90.8% | **38.4%** | 94.4% | 59.5% |

v2 uses `QUEUE` as a dustbin: it predicts `QUEUE` for 1,443 of 2,811
(mail, run) pairs when 681 belong there. Almost two thirds of what v2 calls
`QUEUE` is something else — meetings (241), records (310) and sales mail
(294). v3.1 has the same habit at half the size (957 predicted).

## 4. The worst boundaries

| Rank | v2 | correct | v3.1 | correct |
|---|---|---|---|---|
| 1 | `MEETING`\|`SILENT` | 27.3% | `PUSH`\|`INFO` | 55.3% |
| 2 | `INFO`\|`SILENT` | 30.6% | `MEETING`\|`INFO` | 56.8% |
| 3 | `MEETING`\|`INFO` | 34.1% | `QUEUE`\|`SILENT` | 64.6% |

Best boundaries: v2 `PUSH`|`QUEUE` 66.1%; v3.1 `PUSH`|`QUEUE` 90.5%.

## 5. Error clusters

A cluster is "the standard's rule: standard lane → predicted lane", ranked by
total cost over three runs. Five example mails for each of the top ten
clusters of each pipeline are in the appendix (§A). What they are:

### v2 — production

| # | Cluster | Distinct mails | What goes wrong |
|---|---|---|---|
| 1 | M1/M2/M3: `MEETING` → `QUEUE` | 85 | The scheduling detector is a short English/Korean word list (`judge/keyword-policy.ts:300-309`). It misses calendar-system invites in Korean and Chinese ("초대:", "会议邀请"), cancellations, and any proposal that does not use the words "meeting" + "schedule". No Chinese at all. |
| 2 | P3: `PUSH` → `QUEUE` | 26 | The automated-sender floor (`judge/poc-judge.ts:870-877`) demotes every blocked-transaction and service-suspended notice from a `noreply@` address. |
| 3 | S2/S3/S4: `SILENT` → `QUEUE` | 84 | Cold pitches, engagement bait and bulk event invitations. The prompt scores an unfamiliar professional sender 0.5 trust; the `SILENT` branch needs below 0.2. |
| 4 | Q1: `QUEUE` → `PUSH` | 26 | Date-blind urgency: "due 6/24", a deadline that already passed, a company-wide "by 5pm today" mail. |
| 5 | F1: `QUEUE` → `PUSH` | 9 | Phishing pushed (§2). |
| 6 | P1: `PUSH` → `QUEUE` | 8 | A person's deadline relayed by a tool (contact form, review request, document comment) is floored as "automated". |
| — | I*: `INFO` → `QUEUE` (310 pairs) | — | Receipts, codes, newsletters, auto-replies and calendar bookkeeping from senders outside the English `noreply@` / `order@` address list. Each costs little (1), so no single cluster ranks high, but it is the largest source of clutter in `QUEUE`. I7 (auto-replies): 0 of 30 right. I5 (newsletters): 22% right. |

### v3.1 — facts + policy

| # | Cluster | Distinct mails | What goes wrong |
|---|---|---|---|
| 1 | P1/P2: `PUSH` → `QUEUE` | 31 | Two causes. The policy refuses to interrupt through an ask when the sender address is automated, so relayed deadlines are lost (as in v2). And the extractor often gives no `due` for "now" situations — "the check-in screen is down", "I'm downstairs" — so P2 mail has an ask without a clock (P2 recall 48.8%). |
| 2 | S2: `SILENT` → `QUEUE` | 37 | Cold pitches. The fact schema has no way to say "a stranger is selling something"; a pitch is a person with a reply ask. 17% right. |
| 3 | I3: `INFO` → `PUSH` | 16 | Routine sign-in and "token added" notices are extracted as `security_alert`, and a known service passes the trust test, so they interrupt. I3: 19% right. The reverse of v2's problem. |
| 4 | I6: `INFO` → `MEETING` | 17 | Acceptances, reminders and the user's own bookings carry an event, and any event that is not bulk is `MEETING`. |
| 5 | P3: `PUSH` → `QUEUE` | 10 | Real blocked-payment notices extracted without a PUSH-level risk, or as an ask from an automated sender. |
| 6 | M2: `MEETING` → `INFO` | 5 | Cancellations by a venue or clinic read as a transaction record. |
| 7 | S3: `SILENT` → `QUEUE` | 13 | Review requests and connection requests read as asks. |
| 8 | I2: `INFO` → `PUSH`/`QUEUE` | — | One-time codes: 53% right; "expires in 3 minutes" becomes a due-soon ask. |
| 9 | Q5: `QUEUE` → `INFO` | 5 | Bounces, an open production incident and a failed production deploy filed as notifications. |

### What both get wrong

- Cold sales pitches (S2): v2 12% right, v3.1 17%. This is the single most
  stable failure and the one users describe as clutter.
- Calendar bookkeeping (I6): 37% right in both, for opposite reasons
  (v2 → `QUEUE`, v3.1 → `MEETING`).
- The Promotions label as an unconditional `SILENT` (the fast-path).

## 6. Cost weights

`LANE_COST` (`packages/api/src/eval-v3/metrics.ts`), rows = the standard's
lane, columns = the predicted lane:

| | PUSH | MEETING | QUEUE | INFO | SILENT |
|---|---|---|---|---|---|
| **PUSH** | 0 | 2 | 5 | 8 | 10 |
| **MEETING** | 1 | 0 | 3 | 6 | 8 |
| **QUEUE** | 3 | 3 | 0 | 4 | 7 |
| **INFO** | 4 | 3 | 1 | 0 | 2 |
| **SILENT** | 5 | 4 | 2 | 1 | 0 |

Phishing or spam (F1/F2) predicted `PUSH` or `MEETING` costs 6.

Why these numbers:

- Hiding mail that needed the user is the worst error: `SILENT` is marked
  read and is the candidate for auto-tidy. Hence 10 / 8 / 7 at the right edge.
- A missed interrupt (`PUSH` → `QUEUE`, 5) costs more than a false one
  (`QUEUE` → `PUSH`, 3). The false one is not free: production data in
  `packages/api/eval/README.md` ("Labels reconciled", entry 3) shows about 5%
  of PUSH alerts get a reaction within 4 hours, and the alert-fatigue
  literature (`lane-standard-research.md` §3) shows what over-firing does to
  a channel.
- Interrupting for something that needed nothing (4, 5) is worse than
  interrupting for something that needed a reply (3).
- `PUSH` ↔ `MEETING` both notify: the cheapest confusion on the loud side.
- Clutter in the wrong quiet lane is cheap (1–2).

The weights are a judgement, stated so they can be argued with. Exact match
and macro-F1 are reported next to the score so a reader who rejects the
weights still has numbers.

## 7. Agreement across runs, calibration, latency, cost

| | v2 | v3.1 |
|---|---|---|
| Same lane in all 3 runs | 911 / 937 (97.2%) | 892 / 937 (95.2%) |
| Fleiss' κ across runs | 0.972 | 0.959 |
| Calibration (ECE of the model's own confidence) | 0.345 | not applicable — v3 outputs no probability |
| Latency per call, p50 / p90 | 930 / 989 ms | 1,166 / 1,489 ms |
| Cost per 1,000 mails | $0.238 | $0.312 |
| Mails decided without a model call | 70 (60 fast-path, 10 pins) | the same 70 |

- 26 mails (v2) and 45 (v3.1) change lane between runs of the same code. No
  rule change can make those stable; they bound how far a single-run number
  can be trusted (about ±1 point of Lane Score for v3.1).
- v2's confidence is not usable as a probability: 2,053 of 2,601 answers sit
  in the 0.8–0.9 bin and are right 47% of the time. The `confidence ≥ 0.7`
  gate on `PUSH` therefore filters almost nothing.
- v3: in 2–4 mails per run the extractor returned no usable facts. Live, the
  v2 lane stands for those; the report does the same (9 pairs in all).

**Spend.** The full run: $1.55 over 5,223 calls. Two 60-mail smoke runs before
it: $0.07. Total $1.62 (plan: under $2; limit: about $5 per full run).

## 8. How the set was built, and how far to trust it

- 937 mails: `PUSH` 173, `MEETING` 164, `QUEUE` 227, `INFO` 202, `SILENT` 171.
  Ten lane boundaries with 40–56 probes each. English 412, Korean 353,
  Chinese 172. Dev 653, held-out 284 (30% of every lane × boundary cell,
  chosen by a hash of the id).
- 868 mails were written for this set against the standard, each citing the
  rule that decides it. 69 are the committed gate-set items
  (`judge-eval-set.json`), relabelled by the standard (§9).
- **Second labelling.** Every mail of the first 837 was labelled again from
  the standard alone, without the gold lane, by a separate labeler. Lanes
  agreed on 837 of 837; rule ids on 832. This shows the standard decides
  these mails without ambiguity for that labeler. It is **not** a measure of
  human agreement: the author and the second labeler are the same model
  family. Published human agreement on comparable labels is κ ≈ 0.7–0.85
  (`lane-standard-research.md` §2); a founder spot-check of the boundary
  items would be the real test. The last 100 mails (core `QUEUE`) were added
  after the second pass and were not double-labelled.
- **Synthetic mail is cleaner than real mail.** Real mail has broken
  encodings, quoted threads ten deep and senders no one anticipated. Expect
  real-mail accuracy below these numbers, and the real-mail readout in
  `eval.yml` to remain the check on that.
- **The context is stated, not observed.** Each mail declares its sender
  relationship; in production that comes from history that a new user does
  not have. v3's trust rules were given exactly the bar they ask for.
- **v2 was given the sender-interaction fact** production shows for a known
  contact, and no manual-correction examples or sender priors (a new user's
  state). A long-time user's v2 has more to go on.
- The standard itself was revised once (v1.0 → v1.1) from questions raised
  while the set was written, before anything was scored.

## 9. Existing labels the standard changes

### Applied in the benchmark (items reused from `judge-eval-set.json`)

The gate set itself is **not** edited: its `labelV2` values still drive the
CI gate. The benchmark carries its own gold.

| Item | Gate label | Benchmark gold | Why |
|---|---|---|---|
| eval-009 "Your weekly startup roundup" | `SILENT` | `INFO` (I5) | An editorial newsletter is subscribed reading, not a promotion. |
| eval-010 "Morning Brew newsletter: markets edition" | `SILENT` | `INFO` (I5) | Same. |
| eval-012 "Stories digest picked for you" | `SILENT` | `INFO` (I5) | A content digest. |
| eval-030 "API changelog: new models and deprecations" | `QUEUE` | `INFO` (I5) | A product-update announcement sent to all users. |
| eval-048 "Accepted: Roadmap sync" | `QUEUE` | `INFO` (I6) | A calendar response with nothing to decide. The 2026-11-04 adjudication left it for lack of a precedent; the standard now gives one. |

The other 64 keep their lane.

### Not applied: what the standard would say about `real-eval-set.json`

That set is real, scrubbed founder mail. None of it is copied into the
benchmark, and its labels are untouched. Read against the standard:

| Mail | Founder label | Standard | Note |
|---|---|---|---|
| Indie Hackers "What's New" (×5), YouVersion | `SILENT` | `INFO` (I5) | **The founder's own labels put these newsletters in SILENT.** See the decision list. |
| Resend product updates; "Message from Namecheap CEO" | `QUEUE` | `INFO` (I5) | Product news. |
| "Welcome to Namecheap" | `QUEUE` | `INFO` (I3) | Account created. |
| Waitlist sign-ups and re-submissions (×5) | `QUEUE` | `INFO` (I4) | Notices from the user's own product. Three more were moved to `PUSH` by hand; a manual move always stands (U1). |
| ChatGPT "A faster way to shop" | `QUEUE` | `SILENT` (S1) | A feature promotion. |
| Reddit "interested in…?", Google "finish setting up" (×2) | `QUEUE` | `SILENT` (S3) | Engagement and lifecycle nudges. |
| LinkedIn connection suggestions, puzzles (×9); retail promotions (×8) | `SILENT` | `SILENT` | Agree. |
| Google "보안 알림" new sign-in (×4), Vercel failed preview (×4), order summary, "Thanks for applying" | `INFO` | `INFO` | Agree. |
| Vercel failed production deployment; GitHub "verify your email" (×2); Google Cloud "[Action Advised]" | `QUEUE` | `QUEUE` (Q5) | Agree. |
| Namecheap "confirmation code — sign-in from unauthorized device detected" | `QUEUE` | `PUSH` (P3) if Namecheap is a known service, else `QUEUE` (Q6) | The service itself calls the attempt unauthorised. |

## 10. Decisions made without asking

1. **Newsletters are `INFO`, not `SILENT`.** Follows the v3.1 rule "SILENT is
   clear marketing only" (`judge/v3/policy.ts:58-59`) over the v2 fast-path
   and over older labels. Reason: `SILENT` is marked read and is the
   auto-tidy candidate; a subscribed newsletter should not be there.
2. **One-time codes are always `INFO`; "verify your email address" links are
   `QUEUE`.** The second keeps the founder's 2026-11-04 ruling.
3. **Automated mail interrupts only for account or money risk from a known
   service (P3).** CI and monitoring mail never does.
4. **A person's deadline relayed by a tool counts as the person's** (contact
   forms, review requests, document comments). Both pipelines currently drop
   these to `QUEUE`.
5. **Cold sales pitches are `SILENT`; inquiries where the money or the
   opportunity flows toward the user are `QUEUE`.** Doubt goes to `QUEUE`.
6. **Phishing is `QUEUE`, flagged** — never an interrupt, never hidden
   (as v3 does).
7. **A question about a meeting that is today is `PUSH`; an invitation or a
   notice of change is `MEETING` whatever the start time.**
8. **An airline, clinic or venue changing a booking is `MEETING` (M2)**, which
   notifies. This also settles same-day travel disruption without adding a
   PUSH class.
9. **The Promotions category is a hint, not a decision.**
10. **The headline is anchored at "everything QUEUE" = 0**, not at the worst
    possible answer (against which doing nothing already scores about 66).
11. **The baseline ran in CI** through the documented `eval.yml` dispatch,
    because this session has no provider key; a dispatch-only `lane-bench`
    job was added to `eval.yml`. It never runs on a pull request.
12. **The benchmark scores the lane before the v3 interrupt budget.** The
    budget is a daily quota, not a judgement about the mail.

## 11. Decisions for the founder

Nothing here blocks phase 2; each has a default that phase 2 will follow.

| # | Decision | Default taken | What changes if reversed |
|---|---|---|---|
| 1 | Are subscribed newsletters `INFO` or `SILENT`? Your May labels say `SILENT`; the v3.1 rule says `INFO`. | `INFO` | 23 benchmark mails (the newsletters among the 36 I5 items) change gold; v2's score rises, v3.1's falls. |
| 2 | Are cold sales pitches `SILENT`? Today both pipelines show them in `QUEUE`. | `SILENT` | 48 mails (S2) move to `QUEUE`; the largest shared error cluster disappears from the benchmark rather than from the product. |
| 3 | May a tool-relayed customer deadline interrupt? The founder floor says a machine sender never does. | Yes (P1) | The 8 relayed-deadline mails move from `PUSH` to `QUEUE`. |
| 4 | Is v3 ready for more users? It scores 68 against v2's 43 here and stops pushing phishing, but it pushes routine sign-in notices (I3) and files acceptances under `MEETING`. | Not a phase-1 question. | Flipping `JUDGE_V3_POLICY` is a founder decision; phase 2 fixes the two v3 clusters first. |
| 5 | Keep five lanes? | Keep. The measured confusions are about rules inside the lanes, not about the number of lanes. The structure recommendation with numbers comes at the end of phase 2. | — |

## 12. Reproduce

```bash
# no key needed
cd packages/api && pnpm eval:lanes --pipeline=keyword --out=/tmp/lane/keyword.1.json
# in CI (uses the repository's provider key; about $1.6)
gh workflow run eval-by-hand.yml --ref <branch> -f lane_bench=full
# tables
pnpm eval:lanes:report --dir=<run files> [--split=dev|heldout]
```

---

# Appendix A — full tables

Generated by `scripts/lane-bench-report.ts` from the seven run files.
"items × runs" pools the three runs. Example mails are synthetic.

## A.0 All splits — set lane-bench-v1, standard 1.1, split all

Runs read: 7 (keyword#1, v2#1, v3#1, v2#2, v3#2, v2#3, v3#3). Skipped as degraded: 0.
v3 items with no usable facts, scored with the v2 lane of the same run (as live): 9 (item, run) pairs.
Measured spend: $1.550 over 5223 successful LLM calls.

| pipeline | Lane Score (0–100) | exact match | macro-F1 | mean cost / mail | PUSH→SILENT | phishing rang | needed mail hidden | same lane in all runs | Fleiss κ | $/1k mails | p50 / p90 ms |
|---|---|---|---|---|---|---|---|---|---|---|---|
| v2 — production | 42.7 (42.8 · 42.7 · 42.7) | 52.8 (52.9 · 52.8 · 52.7)% | 0.527 (0.528 · 0.527 · 0.526) | 1.16 (1.16 · 1.16 · 1.16) | 0 · 0 · 0 | 9 · 9 · 9 | 1 · 1 · 1 | 911/937 (97.2%) | 0.972 | $0.238 | 930 / 989 |
| v3.1 — facts + policy | 68.3 (69.2 · 68.5 · 67.3) | 78.6 (78.9 · 78.9 · 78.1)% | 0.786 (0.789 · 0.788 · 0.781) | 0.64 (0.63 · 0.64 · 0.66) | 0 · 0 · 0 | 0 · 0 · 0 | 1 · 1 · 1 | 892/937 (95.2%) | 0.959 | $0.312 | 1166 / 1489 |
| no LLM (front + keyword fallback) | 6.5 | 41.1% | 0.379 | 1.90 | 0 | 0 | 1 | — | — | — | — |
| v3.2 — same facts, first-contact gate (re-scored) | 66.0 (66.9 · 66.2 · 65.1) | 76.9 (77.2 · 77.2 · 76.4)% | 0.771 (0.774 · 0.773 · 0.767) | 0.69 (0.67 · 0.69 · 0.71) | 0 · 0 · 0 | 0 · 0 · 0 | 1 · 1 · 1 | 893/937 (95.3%) | 0.959 | — | — |
| reference: everything QUEUE | 0.0 | 24.2% | 0.078 | 2.03 | 0 | 0 | 0 | — | — | — | — |

## v2 — production

Runs pooled: 2811 (item, run) pairs.

| lane | support | predicted | precision | recall | F1 |
|---|---|---|---|---|---|
| PUSH | 519 | 650 | 62.3% (405/650) | 78.0% (405/519) | 0.693 |
| MEETING | 492 | 207 | 65.2% (135/207) | 27.4% (135/492) | 0.386 |
| QUEUE | 681 | 1443 | 35.0% (505/1443) | 74.2% (505/681) | 0.476 |
| INFO | 606 | 294 | 82.7% (243/294) | 40.1% (243/606) | 0.540 |
| SILENT | 513 | 217 | 90.8% (197/217) | 38.4% (197/513) | 0.540 |
| all | 2811 | | | | macro 0.527 |

Confusion matrix (pooled):

| standard ↓ · predicted → | PUSH | MEETING | QUEUE | INFO | SILENT |
|---|---|---|---|---|---|
| **PUSH** | **405** | 18 | 93 | 3 | 0 |
| **MEETING** | 89 | **135** | 241 | 27 | 0 |
| **QUEUE** | 134 | 24 | **505** | 15 | 3 |
| **INFO** | 15 | 21 | 310 | **243** | 17 |
| **SILENT** | 7 | 9 | 294 | 6 | **197** |

Boundaries, worst first:

| boundary | items × runs | correct | wrong, on the other side of the pair | wrong, elsewhere |
|---|---|---|---|---|
| MEETING|SILENT | 132 | 27.3% (36/132) | 6 | 90 |
| INFO|SILENT | 144 | 30.6% (44/144) | 12 | 88 |
| MEETING|INFO | 132 | 34.1% (45/132) | 33 | 54 |
| MEETING|QUEUE | 132 | 38.6% (51/132) | 59 | 22 |
| PUSH|INFO | 132 | 41.7% (55/132) | 7 | 70 |
| PUSH|MEETING | 132 | 54.5% (72/132) | 33 | 27 |
| QUEUE|SILENT | 144 | 58.3% (84/144) | 58 | 2 |
| PUSH|SILENT | 120 | 60.8% (73/120) | 7 | 40 |
| QUEUE|INFO | 144 | 64.6% (93/144) | 39 | 12 |
| PUSH|QUEUE | 168 | 66.1% (111/168) | 57 | 0 |

| language | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| en | 1236 | 52.9% (654/1236) | 1.15 |
| ko | 1059 | 55.3% (586/1059) | 1.17 |
| zh | 516 | 47.5% (245/516) | 1.16 |

| difficulty | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| easy | 726 | 60.2% (437/726) | 0.87 |
| hard | 969 | 41.9% (406/969) | 1.48 |
| medium | 1116 | 57.5% (642/1116) | 1.08 |

| split | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| dev | 1959 | 52.4% (1027/1959) | 1.16 |
| heldout | 852 | 53.8% (458/852) | 1.17 |

| sender relationship | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| first_contact | 510 | 48.2% (246/510) | 1.36 |
| known_contact | 861 | 57.8% (498/861) | 1.05 |
| known_service | 1269 | 49.2% (624/1269) | 1.20 |
| vip | 171 | 68.4% (117/171) | 0.88 |

| mail class | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| account_notice | 102 | 55.9% (57/102) | 0.56 |
| auto_reply | 30 | 0.0% (0/30) | 1.00 |
| availability_request | 102 | 32.4% (33/102) | 1.86 |
| business_inquiry | 93 | 72.0% (67/93) | 0.90 |
| calendar_bookkeeping | 90 | 36.7% (33/90) | 1.33 |
| calendar_change | 183 | 32.8% (60/183) | 1.73 |
| calendar_invite | 174 | 29.3% (51/174) | 2.06 |
| ci_monitoring | 66 | 54.5% (36/66) | 0.64 |
| cold_outreach | 144 | 11.8% (17/144) | 1.87 |
| deadline_ask | 255 | 87.1% (222/255) | 0.39 |
| engagement_bait | 111 | 20.7% (23/111) | 1.59 |
| event_marketing | 66 | 18.2% (12/66) | 1.86 |
| group_mail | 12 | 50.0% (6/12) | 1.50 |
| incident_now | 84 | 96.4% (81/84) | 0.07 |
| list_traffic | 24 | 12.5% (3/24) | 0.88 |
| newsletter | 69 | 0.0% (0/69) | 1.16 |
| official_notice | 42 | 64.3% (27/42) | 0.36 |
| own_product | 12 | 50.0% (6/12) | 0.50 |
| payment_risk | 105 | 61.9% (65/105) | 1.79 |
| person_fyi | 87 | 93.1% (81/87) | 0.21 |
| person_relayed | 123 | 70.7% (87/123) | 1.22 |
| person_request | 153 | 56.9% (87/153) | 1.25 |
| phishing | 36 | 25.0% (9/36) | 4.50 |
| promotion | 192 | 75.5% (145/192) | 0.51 |
| quote_request | 63 | 90.5% (57/63) | 0.16 |
| receipt_invoice | 111 | 40.5% (45/111) | 0.70 |
| security_alert | 60 | 31.7% (19/60) | 3.57 |
| shipping | 48 | 87.5% (42/48) | 0.13 |
| system_action_needed | 48 | 68.8% (33/48) | 1.00 |
| thread_reply | 51 | 64.7% (33/51) | 1.02 |
| user_override | 30 | 100.0% (30/30) | 0.00 |
| verification_code | 45 | 40.0% (18/45) | 0.93 |

| rule | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| D1 | 12 | 100.0% (12/12) | 0.00 |
| F1 | 36 | 25.0% (9/36) | 4.50 |
| I1 | 159 | 43.4% (69/159) | 0.66 |
| I2 | 45 | 40.0% (18/45) | 0.93 |
| I3 | 69 | 69.6% (48/69) | 0.30 |
| I4 | 75 | 56.0% (42/75) | 0.44 |
| I5 | 108 | 22.2% (24/108) | 0.88 |
| I6 | 90 | 36.7% (33/90) | 1.33 |
| I7 | 30 | 0.0% (0/30) | 1.00 |
| I8 | 24 | 12.5% (3/24) | 0.88 |
| M1 | 237 | 22.8% (54/237) | 2.15 |
| M2 | 180 | 31.7% (57/180) | 1.76 |
| M3 | 69 | 26.1% (18/69) | 2.16 |
| P1 | 282 | 87.2% (246/282) | 0.48 |
| P2 | 84 | 96.4% (81/84) | 0.07 |
| P3 | 147 | 49.0% (72/147) | 2.61 |
| Q1 | 180 | 51.7% (93/180) | 1.45 |
| Q2 | 108 | 91.7% (99/108) | 0.25 |
| Q3 | 99 | 87.9% (87/99) | 0.45 |
| Q4 | 129 | 91.5% (118/129) | 0.35 |
| Q5 | 90 | 73.3% (66/90) | 0.87 |
| Q6 | 15 | 60.0% (9/15) | 1.20 |
| S1 | 192 | 75.5% (145/192) | 0.51 |
| S2 | 144 | 11.8% (17/144) | 1.87 |
| S3 | 111 | 20.7% (23/111) | 1.59 |
| S4 | 66 | 18.2% (12/66) | 1.86 |
| U2 | 30 | 100.0% (30/30) | 0.00 |

Calibration of the model's own confidence (2601 scored answers): ECE 0.345

| confidence bin | answers | mean confidence | accuracy |
|---|---|---|---|
| 0.5–0.6 | 1 | 0.55 | 100.0% |
| 0.6–0.7 | 20 | 0.60 | 75.0% |
| 0.7–0.8 | 50 | 0.70 | 78.0% |
| 0.8–0.9 | 2053 | 0.83 | 47.1% |
| 0.9–1.0 | 477 | 0.90 | 57.0% |

Top error clusters (by total cost):

| # | cluster | wrong (item, run) pairs | distinct items | cost |
|---|---|---|---|---|
| 1 | M1: MEETING → QUEUE | 133 | 47 | 399 |
| 2 | P3: PUSH → QUEUE | 72 | 26 | 360 |
| 3 | S2: SILENT → QUEUE | 121 | 41 | 242 |
| 4 | Q1: QUEUE → PUSH | 78 | 26 | 234 |
| 5 | M2: MEETING → QUEUE | 59 | 21 | 177 |
| 6 | F1: QUEUE → PUSH | 27 | 9 | 162 |
| 7 | S3: SILENT → QUEUE | 79 | 27 | 158 |
| 8 | M3: MEETING → QUEUE | 49 | 17 | 147 |
| 9 | P1: PUSH → QUEUE | 21 | 8 | 105 |
| 10 | S4: SILENT → QUEUE | 48 | 16 | 96 |

1. **M1: MEETING → QUEUE** — examples:
   - `mq-017` [ko] "추석 선물세트 감사 인사 겸" — decided by `default`
   - `cm-009` [ko] "초대: 도예 클래스 협업 논의 - 2026년 12월 10일 (목) 오전 11:00 ~ 오후 12:00 (KST) (owner@dalbitcraft.example)" — decided by `default`
   - `ms-021` [zh] "下周到首尔，想登门拜访" — decided by `default`
   - `cm-024` [ko] "루미북 도입 관련 요구사항 정리본 전달드립니다" — decided by `default`
   - `ms-015` [ko] "Re: 투자계약서 검토 통화 일정" — decided by `default`

2. **P3: PUSH → QUEUE** — examples:
   - `cp-060` [ko] "[신한카드] 이상거래 탐지로 승인이 보류되었습니다" — decided by `automated-sender`
   - `cp-055` [ko] "[카페24] 결제 실패로 쇼핑몰 서비스가 정지되었습니다" — decided by `automated-sender`
   - `pi-023` [ko] "[네이버] 회원님의 아이디가 보호조치 되었습니다" — decided by `automated-sender`
   - `pi-007` [en] "Confirm the new bank account on your Lumibook Stripe account" — decided by `automated-sender`
   - `cp-061` [en] "We've paused your transfer to a new recipient — confirm it's you" — decided by `automated-sender`

3. **S2: SILENT → QUEUE** — examples:
   - `cs-042` [ko] "근태·급여 자동화, 20분 데모로 보여드리겠습니다" — decided by `default`
   - `ms-033` [ko] "강민서 대표님, 15분만 시간 내주실 수 있을까요?" — decided by `default`
   - `qs-026` [ko] "한지우 대표님, 2027년 정책자금 최대 5억 사전 진단 안내" — decided by `default`
   - `ps-030` [zh] "回复：包装盒合作事宜（急，今天请务必回复）" — decided by `default`
   - `cs-040` [ko] "RE: 개발 외주 제안 건 재안내드립니다" — decided by `default`

4. **Q1: QUEUE → PUSH** — examples:
   - `je-065` [en] "Contract renewal due 6/24" — decided by `urgent`
   - `pq-027` [ko] "'루미북' 상표 의견서 제출기한 경과 및 향후 절차" — decided by `urgent`
   - `pq-007` [en] "Expense reports are due by 5pm today" — decided by `urgent`
   - `pq-022` [ko] "머그 샘플 사진 요청드립니다" — decided by `urgent`
   - `cq-016` [ko] "10월분 세금계산서 재발행 요청드립니다" — decided by `urgent`

5. **M2: MEETING → QUEUE** — examples:
   - `cm-037` [en] "Cancelling Thursday's review call" — decided by `default`
   - `cm-053` [en] "Re: Label series - round 1 feedback" — decided by `default`
   - `cm-035` [en] "Sprint review moved to Monday" — decided by `default`
   - `cm-040` [en] "Canceled event: Partner sync @ Tue 24 Nov 2026 14:00 - 14:30 (KST) (jiwoo@lumibook.example" — decided by `default`
   - `pm-034` [en] "Today's 4pm portfolio sync is off" — decided by `default`

6. **F1: QUEUE → PUSH** — examples:
   - `ps-043` [en] "Quick favour — need this in the next hour" — decided by `urgent`
   - `ps-046` [ko] "[CJ대한통운] 주소 불명으로 배송이 보류되었습니다 (오늘 중 미확인 시 반송)" — decided by `urgent`
   - `ps-052` [zh] "【紧急】公司收款账户变更，今天的货款请打新账户" — decided by `urgent`
   - `ps-048` [ko] "[카카오뱅크] 해외결제 USD 987.00 승인 — 본인이 아니면 30분 내 취소하세요" — decided by `urgent`
   - `ps-051` [zh] "【顺丰速运】您的国际件因关税未缴被暂扣，请于24小时内处理" — decided by `urgent`

7. **S3: SILENT → QUEUE** — examples:
   - `qs-030` [ko] "달빛공방님, 고객들이 작가님을 기다리고 있어요" — decided by `default`
   - `is-039` [ko] "달빛공방 개설 3일차, 첫 주문을 부르는 5가지 설정" — decided by `default`
   - `cs-058` [ko] "구매하신 상품은 어떠셨나요? 30초 리뷰 부탁드려요" — decided by `default`
   - `cs-049` [en] "Priya Nair wants to connect" — decided by `default`
   - `cs-061` [zh] "本周有 12 位新粉丝关注了你" — decided by `default`

8. **M3: MEETING → QUEUE** — examples:
   - `cm-069` [zh] "Re: 客座讲座安排 — 彩排时间" — decided by `default`
   - `mq-021` [zh] "云栖民宿项目启动会" — decided by `default`
   - `cm-063` [en] "Re: Final interview - Senior Frontend Engineer" — decided by `default`
   - `cm-068` [en] "Brand refresh - status and wrapping up" — decided by `default`
   - `cm-065` [ko] "Re: [리빙페이지] 2월호 공방 인터뷰 건 - 촬영 방문 일정" — decided by `default`

9. **P1: PUSH → QUEUE** — examples:
   - `pq-015` [en] "[lumibook/booking-api] Fix timezone offset in reminder SMS (PR #641)" — decided by `automated-sender`
   - `cp-031` [ko] "[홈페이지 문의] 돌 답례품 30세트 문의드립니다" — decided by `automated-sender`
   - `pq-029` [ko] "[홈페이지 문의] 단체 주문 가능 여부" — decided by `automated-sender`
   - `cp-032` [en] "Harlow Studios MSA v4 - @jiwoo@lumibook.example need your sign-off on the 3-year..." — decided by `automated-sender`
   - `cp-033` [en] "You have a new message from Ingrid Halvorsen" — decided by `automated-sender`

10. **S4: SILENT → QUEUE** — examples:
   - `ms-040` [zh] "邀请函｜2027 设计趋势线上发布会，立即报名" — decided by `default`
   - `ms-025` [en] "Jiwoo, a personal invitation for December 10" — decided by `default`
   - `cs-064` [en] "Early-bird tickets end Friday - join 4,000 designers in Bangkok" — decided by `default`
   - `cs-069` [ko] "AI 스타트업 서밋 2026, 얼리버드 마감 D-3" — decided by `default`
   - `cs-068` [ko] "2026 서울 핸드메이드 페어 관람객 사전등록 안내" — decided by `default`

## v3.1 — facts + policy

Runs pooled: 2811 (item, run) pairs.

| lane | support | predicted | precision | recall | F1 |
|---|---|---|---|---|---|
| PUSH | 519 | 468 | 82.5% (386/468) | 74.4% (386/519) | 0.782 |
| MEETING | 492 | 550 | 81.5% (448/550) | 91.1% (448/492) | 0.860 |
| QUEUE | 681 | 957 | 65.8% (630/957) | 92.5% (630/681) | 0.769 |
| INFO | 606 | 513 | 86.0% (441/513) | 72.8% (441/606) | 0.788 |
| SILENT | 513 | 323 | 94.4% (305/323) | 59.5% (305/513) | 0.730 |
| all | 2811 | | | | macro 0.786 |

Confusion matrix (pooled):

| standard ↓ · predicted → | PUSH | MEETING | QUEUE | INFO | SILENT |
|---|---|---|---|---|---|
| **PUSH** | **386** | 24 | 109 | 0 | 0 |
| **MEETING** | 1 | **448** | 30 | 13 | 0 |
| **QUEUE** | 16 | 18 | **630** | 14 | 3 |
| **INFO** | 64 | 50 | 36 | **441** | 15 |
| **SILENT** | 1 | 10 | 152 | 45 | **305** |

Boundaries, worst first:

| boundary | items × runs | correct | wrong, on the other side of the pair | wrong, elsewhere |
|---|---|---|---|---|
| PUSH|INFO | 132 | 55.3% (73/132) | 28 | 31 |
| MEETING|INFO | 132 | 56.8% (75/132) | 51 | 6 |
| QUEUE|SILENT | 144 | 64.6% (93/144) | 47 | 4 |
| PUSH|SILENT | 120 | 66.7% (80/120) | 1 | 39 |
| INFO|SILENT | 144 | 73.6% (106/144) | 27 | 11 |
| MEETING|SILENT | 132 | 75.0% (99/132) | 9 | 24 |
| PUSH|MEETING | 132 | 77.3% (102/132) | 18 | 12 |
| MEETING|QUEUE | 132 | 82.6% (109/132) | 23 | 0 |
| QUEUE|INFO | 144 | 84.0% (121/144) | 11 | 12 |
| PUSH|QUEUE | 168 | 90.5% (152/168) | 16 | 0 |

| language | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| en | 1236 | 78.8% (974/1236) | 0.63 |
| ko | 1059 | 79.5% (842/1059) | 0.60 |
| zh | 516 | 76.4% (394/516) | 0.75 |

| difficulty | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| easy | 726 | 86.1% (625/726) | 0.41 |
| hard | 969 | 69.5% (673/969) | 0.94 |
| medium | 1116 | 81.7% (912/1116) | 0.54 |

| split | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| dev | 1959 | 78.1% (1529/1959) | 0.66 |
| heldout | 852 | 79.9% (681/852) | 0.61 |

| sender relationship | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| first_contact | 510 | 73.3% (374/510) | 0.60 |
| known_contact | 861 | 86.6% (746/861) | 0.48 |
| known_service | 1269 | 74.2% (942/1269) | 0.78 |
| vip | 171 | 86.5% (148/171) | 0.58 |

| mail class | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| account_notice | 102 | 42.2% (43/102) | 2.02 |
| auto_reply | 30 | 100.0% (30/30) | 0.00 |
| availability_request | 102 | 72.5% (74/102) | 0.77 |
| business_inquiry | 93 | 93.5% (87/93) | 0.32 |
| calendar_bookkeeping | 90 | 36.7% (33/90) | 1.78 |
| calendar_change | 183 | 89.1% (163/183) | 0.53 |
| calendar_invite | 174 | 99.4% (173/174) | 0.02 |
| ci_monitoring | 66 | 83.3% (55/66) | 0.62 |
| cold_outreach | 144 | 17.4% (25/144) | 1.81 |
| deadline_ask | 255 | 85.9% (219/255) | 0.66 |
| engagement_bait | 111 | 29.7% (33/111) | 1.00 |
| event_marketing | 66 | 86.4% (57/66) | 0.27 |
| group_mail | 12 | 100.0% (12/12) | 0.00 |
| incident_now | 84 | 48.8% (41/84) | 2.02 |
| list_traffic | 24 | 62.5% (15/24) | 0.38 |
| newsletter | 69 | 87.0% (60/69) | 0.26 |
| official_notice | 42 | 95.2% (40/42) | 0.05 |
| own_product | 12 | 100.0% (12/12) | 0.00 |
| payment_risk | 105 | 73.3% (77/105) | 1.28 |
| person_fyi | 87 | 96.6% (84/87) | 0.10 |
| person_relayed | 123 | 82.9% (102/123) | 0.85 |
| person_request | 153 | 90.8% (139/153) | 0.27 |
| phishing | 36 | 100.0% (36/36) | 0.00 |
| promotion | 192 | 99.0% (190/192) | 0.02 |
| quote_request | 63 | 100.0% (63/63) | 0.00 |
| receipt_invoice | 111 | 92.8% (103/111) | 0.18 |
| security_alert | 60 | 95.0% (57/60) | 0.25 |
| shipping | 48 | 100.0% (48/48) | 0.00 |
| system_action_needed | 48 | 70.8% (34/48) | 1.00 |
| thread_reply | 51 | 100.0% (51/51) | 0.00 |
| user_override | 30 | 100.0% (30/30) | 0.00 |
| verification_code | 45 | 53.3% (24/45) | 1.27 |

| rule | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| D1 | 12 | 100.0% (12/12) | 0.00 |
| F1 | 36 | 100.0% (36/36) | 0.00 |
| I1 | 159 | 93.1% (148/159) | 0.16 |
| I2 | 45 | 53.3% (24/45) | 1.27 |
| I3 | 69 | 18.8% (13/69) | 2.90 |
| I4 | 75 | 100.0% (75/75) | 0.00 |
| I5 | 108 | 89.8% (97/108) | 0.19 |
| I6 | 90 | 36.7% (33/90) | 1.78 |
| I7 | 30 | 100.0% (30/30) | 0.00 |
| I8 | 24 | 62.5% (15/24) | 0.38 |
| M1 | 237 | 98.7% (234/237) | 0.04 |
| M2 | 180 | 88.9% (160/180) | 0.54 |
| M3 | 69 | 69.6% (48/69) | 0.91 |
| P1 | 282 | 78.0% (220/282) | 1.00 |
| P2 | 84 | 48.8% (41/84) | 2.02 |
| P3 | 147 | 81.0% (119/147) | 0.95 |
| Q1 | 180 | 92.2% (166/180) | 0.23 |
| Q2 | 108 | 97.2% (105/108) | 0.08 |
| Q3 | 99 | 100.0% (99/99) | 0.00 |
| Q4 | 129 | 95.3% (123/129) | 0.23 |
| Q5 | 90 | 68.9% (62/90) | 1.09 |
| Q6 | 15 | 100.0% (15/15) | 0.00 |
| S1 | 192 | 99.0% (190/192) | 0.02 |
| S2 | 144 | 17.4% (25/144) | 1.81 |
| S3 | 111 | 29.7% (33/111) | 1.00 |
| S4 | 66 | 86.4% (57/66) | 0.27 |
| U2 | 30 | 100.0% (30/30) | 0.00 |

Top error clusters (by total cost):

| # | cluster | wrong (item, run) pairs | distinct items | cost |
|---|---|---|---|---|
| 1 | P1: PUSH → QUEUE | 53 | 20 | 265 |
| 2 | S2: SILENT → QUEUE | 108 | 37 | 216 |
| 3 | I3: INFO → PUSH | 48 | 16 | 192 |
| 4 | I6: INFO → MEETING | 50 | 17 | 150 |
| 5 | P2: PUSH → QUEUE | 28 | 11 | 140 |
| 6 | P3: PUSH → QUEUE | 28 | 10 | 140 |
| 7 | M2: MEETING → INFO | 13 | 5 | 78 |
| 8 | S3: SILENT → QUEUE | 33 | 13 | 66 |
| 9 | M3: MEETING → QUEUE | 21 | 10 | 63 |
| 10 | Q5: QUEUE → INFO | 14 | 5 | 56 |

1. **P1: PUSH → QUEUE** — examples:
   - `ps-002` [ko] "[입금요청] 한솔팩 11월분 포장재 대금 (금일 마감)" — decided by `ask`
   - `cp-026` [zh] "开票信息" — decided by `ask`
   - `cp-027` [zh] "订舱截单提醒——请确认箱数" — decided by `ask`
   - `pq-015` [en] "[lumibook/booking-api] Fix timezone offset in reminder SMS (PR #641)" — decided by `ask`
   - `pm-013` [zh] "明早评审会前需要源文件" — decided by `ask`

2. **S2: SILENT → QUEUE** — examples:
   - `cs-042` [ko] "근태·급여 자동화, 20분 데모로 보여드리겠습니다" — decided by `ask`
   - `ms-033` [ko] "강민서 대표님, 15분만 시간 내주실 수 있을까요?" — decided by `ask`
   - `qs-026` [ko] "한지우 대표님, 2027년 정책자금 최대 5억 사전 진단 안내" — decided by `ask`
   - `ps-030` [zh] "回复：包装盒合作事宜（急，今天请务必回复）" — decided by `ask`
   - `ps-033` [en] "Fwd: Re: your channel — need to hear back by tomorrow 9am" — decided by `ask`

3. **I3: INFO → PUSH** — examples:
   - `ci-032` [en] "[GitHub] A fine-grained personal access token has been added to your account" — decided by `risk`
   - `ci-033` [en] "Your Apple Account was used to sign in to iCloud on a new Mac" — decided by `risk`
   - `pi-044` [zh] "【哔哩哔哩】账号新设备登录提醒" — decided by `risk`
   - `pi-004` [en] "[GitHub] A fine-grained personal access token has been added to your account" — decided by `risk`
   - `ci-031` [en] "Security alert: new sign-in on Mac" — decided by `risk`

4. **I6: INFO → MEETING** — examples:
   - `mi-031` [en] "Your reservation at Ember & Rye is confirmed" — decided by `event`
   - `ci-074` [en] "Notification: Investor update call @ Tue Dec 1, 2026 10am - 10:45am (KST) (jiwoo@lumibook." — decided by `event`
   - `mi-034` [ko] "[일정 알림] 박서연님이 초대한 '루미북 연동 킥오프 미팅'이 내일 진행됩니다" — decided by `event`
   - `ci-071` [en] "Accepted: Lumibook onboarding review @ Thu Nov 26, 2026 3pm - 3:30pm (KST) (jiwoo@lumibook" — decided by `event`
   - `mi-033` [ko] "수락: 살롱체인 도입 상담 - 2026년 12월 9일 (수) 오후 3시 ~ 오후 4시 (KST) (한지우)" — decided by `event`

5. **P2: PUSH → QUEUE** — examples:
   - `cp-038` [ko] "지금 예약 결제가 전혀 안 됩니다" — decided by `ask`
   - `pq-042` [zh] "我到你工作室楼下了" — decided by `ask`
   - `cp-041` [zh] "直播开始了，你在哪？" — decided by `ask`
   - `ps-017` [en] "🎁 GIVEAWAY IS LIVE — your download link is 404!!" — decided by `ask`
   - `cp-037` [en] "Check-in screen down at all three studios" — decided by `ask`

6. **P3: PUSH → QUEUE** — examples:
   - `cp-064` [zh] "【微信支付】账户存在异常交易风险，付款功能已暂停" — decided by `risk`
   - `pi-021` [ko] "[신한카드] 강민서 고객님, 거래 확인 요청드립니다" — decided by `ask`
   - `cp-059` [zh] "【阿里云】自动扣款失败，您的实例将于今日 22:00 停机" — decided by `risk`
   - `pi-027` [ko] "새 기기에서 토스에 로그인하려고 했나요?" — decided by `risk`
   - `cp-067` [ko] "[하나은행] 기업뱅킹 이체 보류 안내 (본인 확인 필요)" — decided by `risk`

7. **M2: MEETING → INFO** — examples:
   - `mi-005` [en] "Your lounge reservation SH-48213 has been cancelled" — decided by `transaction_record`
   - `mi-022` [zh] "【仁和堂中医馆】预约变动及订金退还通知" — decided by `kind`
   - `mi-015` [ko] "[스페이스클라우드] 예약 상태가 변경되었습니다 (모노 스튜디오 성수)" — decided by `transaction_record`
   - `mi-012` [ko] "[네이버 예약] 살롱 드 모아 성수점 예약 안내드립니다" — decided by `transaction_record`
   - `cm-048` [ko] "[스튜디오온] 12월 12일 대관 예약 취소 안내" — decided by `ask`

8. **S3: SILENT → QUEUE** — examples:
   - `cs-049` [en] "Priya Nair wants to connect" — decided by `ask`
   - `ps-034` [ko] "[마감 임박] 오늘까지만! 리뷰 쓰고 500포인트 받으세요" — decided by `ask`
   - `is-029` [en] "How did we do with order BW-48213?" — decided by `ask`
   - `cs-052` [en] "How likely are you to recommend Paylane?" — decided by `ask`
   - `ms-034` [ko] "서지훈 님이 회원님을 1촌으로 초대했습니다" — decided by `ask`

9. **M3: MEETING → QUEUE** — examples:
   - `cm-065` [ko] "Re: [리빙페이지] 2월호 공방 인터뷰 건 - 촬영 방문 일정" — decided by `ask`
   - `mq-010` [en] "Halden rebrand — SOW countersigned, next steps" — decided by `ask`
   - `cm-070` [ko] "연남동 공방 사장 모임 송년회 날짜 정합시다~" — decided by `ask`
   - `mq-020` [en] "Samples arrived — next step" — decided by `ask`
   - `pm-028` [en] "Re: Guest spot on Makers & Mic — picking a recording day" — decided by `ask`

10. **Q5: QUEUE → INFO** — examples:
   - `qi-023` [en] "Delivery Status Notification (Failure)" — decided by `kind`
   - `cq-084` [ko] "[장애 발생] api.lumibook.example 응답 없음 (인시던트 #2291, 진행 중)" — decided by `kind`
   - `qi-025` [en] "Monitor is DOWN: Lumibook Production API" — decided by `kind`
   - `cq-083` [en] "Failed production deployment on team 'Lumibook'" — decided by `kind`
   - `cq-082` [en] "Delivery Status Notification (Failure)" — decided by `kind`

## no LLM (front + keyword fallback)

Runs pooled: 937 (item, run) pairs.

| lane | support | predicted | precision | recall | F1 |
|---|---|---|---|---|---|
| PUSH | 173 | 13 | 69.2% (9/13) | 5.2% (9/173) | 0.097 |
| MEETING | 164 | 69 | 65.2% (45/69) | 27.4% (45/164) | 0.386 |
| QUEUE | 227 | 639 | 29.1% (186/639) | 81.9% (186/227) | 0.430 |
| INFO | 202 | 149 | 59.1% (88/149) | 43.6% (88/202) | 0.501 |
| SILENT | 171 | 67 | 85.1% (57/67) | 33.3% (57/171) | 0.479 |
| all | 937 | | | | macro 0.379 |

Confusion matrix (pooled):

| standard ↓ · predicted → | PUSH | MEETING | QUEUE | INFO | SILENT |
|---|---|---|---|---|---|
| **PUSH** | **9** | 6 | 133 | 25 | 0 |
| **MEETING** | 1 | **45** | 113 | 5 | 0 |
| **QUEUE** | 2 | 8 | **186** | 30 | 1 |
| **INFO** | 0 | 7 | 98 | **88** | 9 |
| **SILENT** | 1 | 3 | 109 | 1 | **57** |

Boundaries, worst first:

| boundary | items × runs | correct | wrong, on the other side of the pair | wrong, elsewhere |
|---|---|---|---|---|
| PUSH|MEETING | 44 | 15.9% (7/44) | 5 | 32 |
| PUSH|SILENT | 40 | 17.5% (7/40) | 1 | 32 |
| MEETING|SILENT | 44 | 22.7% (10/44) | 2 | 32 |
| INFO|SILENT | 48 | 25.0% (12/48) | 4 | 32 |
| MEETING|INFO | 44 | 31.8% (14/44) | 10 | 20 |
| PUSH|INFO | 44 | 31.8% (14/44) | 12 | 18 |
| MEETING|QUEUE | 44 | 38.6% (17/44) | 25 | 2 |
| QUEUE|INFO | 48 | 50.0% (24/48) | 24 | 0 |
| QUEUE|SILENT | 48 | 52.1% (25/48) | 22 | 1 |
| PUSH|QUEUE | 56 | 57.1% (32/56) | 22 | 2 |

| language | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| en | 412 | 41.7% (172/412) | 1.87 |
| ko | 353 | 44.2% (156/353) | 1.89 |
| zh | 172 | 33.1% (57/172) | 1.98 |

| difficulty | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| easy | 242 | 47.9% (116/242) | 1.63 |
| hard | 323 | 33.7% (109/323) | 2.05 |
| medium | 372 | 43.0% (160/372) | 1.94 |

| split | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| dev | 653 | 41.5% (271/653) | 1.88 |
| heldout | 284 | 40.1% (114/284) | 1.94 |

| sender relationship | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| first_contact | 170 | 45.9% (78/170) | 1.38 |
| known_contact | 287 | 38.3% (110/287) | 2.34 |
| known_service | 423 | 41.1% (174/423) | 1.74 |
| vip | 57 | 40.4% (23/57) | 2.39 |

| mail class | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| account_notice | 34 | 67.6% (23/34) | 0.44 |
| auto_reply | 10 | 0.0% (0/10) | 1.00 |
| availability_request | 34 | 23.5% (8/34) | 2.44 |
| business_inquiry | 31 | 71.0% (22/31) | 1.06 |
| calendar_bookkeeping | 30 | 33.3% (10/30) | 1.17 |
| calendar_change | 61 | 31.1% (19/61) | 2.31 |
| calendar_invite | 58 | 29.3% (17/58) | 2.10 |
| ci_monitoring | 22 | 54.5% (12/22) | 0.86 |
| cold_outreach | 48 | 0.0% (0/48) | 2.10 |
| deadline_ask | 85 | 14.1% (12/85) | 4.18 |
| engagement_bait | 37 | 5.4% (2/37) | 1.92 |
| event_marketing | 22 | 18.2% (4/22) | 1.73 |
| group_mail | 4 | 100.0% (4/4) | 0.00 |
| incident_now | 28 | 0.0% (0/28) | 4.89 |
| list_traffic | 8 | 12.5% (1/8) | 0.88 |
| newsletter | 23 | 0.0% (0/23) | 1.30 |
| official_notice | 14 | 50.0% (7/14) | 0.50 |
| own_product | 4 | 50.0% (2/4) | 0.50 |
| payment_risk | 35 | 5.7% (2/35) | 5.54 |
| person_fyi | 29 | 93.1% (27/29) | 0.21 |
| person_relayed | 41 | 39.0% (16/41) | 2.66 |
| person_request | 51 | 88.2% (45/51) | 0.35 |
| phishing | 12 | 83.3% (10/12) | 0.67 |
| promotion | 64 | 79.7% (51/64) | 0.41 |
| quote_request | 21 | 85.7% (18/21) | 0.52 |
| receipt_invoice | 37 | 45.9% (17/37) | 0.54 |
| security_alert | 20 | 15.0% (3/20) | 6.20 |
| shipping | 16 | 50.0% (8/16) | 1.06 |
| system_action_needed | 16 | 68.8% (11/16) | 1.25 |
| thread_reply | 17 | 70.6% (12/17) | 0.88 |
| user_override | 10 | 100.0% (10/10) | 0.00 |
| verification_code | 15 | 80.0% (12/15) | 0.20 |

| rule | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| D1 | 4 | 100.0% (4/4) | 0.00 |
| F1 | 12 | 83.3% (10/12) | 0.67 |
| I1 | 53 | 41.5% (22/53) | 0.60 |
| I2 | 15 | 80.0% (12/15) | 0.20 |
| I3 | 23 | 87.0% (20/23) | 0.13 |
| I4 | 25 | 56.0% (14/25) | 0.44 |
| I5 | 36 | 19.4% (7/36) | 1.00 |
| I6 | 30 | 33.3% (10/30) | 1.17 |
| I7 | 10 | 0.0% (0/10) | 1.00 |
| I8 | 8 | 12.5% (1/8) | 0.88 |
| M1 | 79 | 22.8% (18/79) | 2.32 |
| M2 | 60 | 31.7% (19/60) | 2.27 |
| M3 | 23 | 26.1% (6/23) | 2.22 |
| P1 | 94 | 7.4% (7/94) | 4.53 |
| P2 | 28 | 0.0% (0/28) | 4.89 |
| P3 | 49 | 0.0% (0/49) | 6.41 |
| Q1 | 60 | 91.7% (55/60) | 0.25 |
| Q2 | 36 | 94.4% (34/36) | 0.17 |
| Q3 | 33 | 51.5% (17/33) | 1.91 |
| Q4 | 43 | 93.0% (40/43) | 0.30 |
| Q5 | 30 | 56.7% (17/30) | 1.73 |
| Q6 | 5 | 100.0% (5/5) | 0.00 |
| S1 | 64 | 79.7% (51/64) | 0.41 |
| S2 | 48 | 0.0% (0/48) | 2.10 |
| S3 | 37 | 5.4% (2/37) | 1.92 |
| S4 | 22 | 18.2% (4/22) | 1.73 |
| U2 | 10 | 100.0% (10/10) | 0.00 |

Top error clusters (by total cost):

| # | cluster | wrong (item, run) pairs | distinct items | cost |
|---|---|---|---|---|
| 1 | P1: PUSH → QUEUE | 80 | 80 | 400 |
| 2 | P3: PUSH → INFO | 23 | 23 | 184 |
| 3 | M1: MEETING → QUEUE | 61 | 61 | 183 |
| 4 | P2: PUSH → QUEUE | 27 | 27 | 135 |
| 5 | P3: PUSH → QUEUE | 26 | 26 | 130 |
| 6 | M2: MEETING → QUEUE | 35 | 35 | 105 |
| 7 | S2: SILENT → QUEUE | 46 | 46 | 92 |
| 8 | S3: SILENT → QUEUE | 33 | 33 | 66 |
| 9 | Q3: QUEUE → INFO | 15 | 15 | 60 |
| 10 | Q5: QUEUE → INFO | 13 | 13 | 52 |

1. **P1: PUSH → QUEUE** — examples:
   - `ps-007` [en] "FINAL CALL ⏰ sponsor segment approval — locks 8am tomorrow" — decided by `default`
   - `pq-026` [ko] "선물세트 박스 추가분 문의 답변" — decided by `default`
   - `cp-017` [en] "40 mugs for 12 Dec — can you do it?" — decided by `default`
   - `ps-002` [ko] "[입금요청] 한솔팩 11월분 포장재 대금 (금일 마감)" — decided by `default`
   - `je-059` [en] "Signed SOW needed by 9am tomorrow" — decided by `default`

2. **P3: PUSH → INFO** — examples:
   - `cp-060` [ko] "[신한카드] 이상거래 탐지로 승인이 보류되었습니다" — decided by `transactional`
   - `cp-055` [ko] "[카페24] 결제 실패로 쇼핑몰 서비스가 정지되었습니다" — decided by `transactional`
   - `pi-023` [ko] "[네이버] 회원님의 아이디가 보호조치 되었습니다" — decided by `transactional`
   - `pi-007` [en] "Confirm the new bank account on your Lumibook Stripe account" — decided by `transactional`
   - `cp-063` [en] "Your Stripe verification code — sign-in blocked from a new location" — decided by `transactional`

3. **M1: MEETING → QUEUE** — examples:
   - `pm-024` [en] "Call tomorrow afternoon?" — decided by `default`
   - `mq-017` [ko] "추석 선물세트 감사 인사 겸" — decided by `default`
   - `cm-009` [ko] "초대: 도예 클래스 협업 논의 - 2026년 12월 10일 (목) 오전 11:00 ~ 오후 12:00 (KST) (owner@dalbitcraft.example)" — decided by `default`
   - `ms-021` [zh] "下周到首尔，想登门拜访" — decided by `default`
   - `cm-024` [ko] "루미북 도입 관련 요구사항 정리본 전달드립니다" — decided by `default`

4. **P2: PUSH → QUEUE** — examples:
   - `cp-048` [ko] "데모 콜 시작했습니다" — decided by `default`
   - `pm-021` [en] "Downstairs at your building" — decided by `default`
   - `pq-031` [ko] "예약금 결제가 계속 실패합니다" — decided by `default`
   - `je-040` [en] "URGENT: production down, need response ASAP" — decided by `default`
   - `je-045` [en] "Site is down — losing sales ASAP help" — decided by `default`

5. **P3: PUSH → QUEUE** — examples:
   - `pi-042` [zh] "【阿里云】账户扣款失败及停机提醒" — decided by `default`
   - `cp-068` [en] "Your store dalbit-craft-global has been frozen" — decided by `default`
   - `cp-064` [zh] "【微信支付】账户存在异常交易风险，付款功能已暂停" — decided by `default`
   - `ps-005` [ko] "[비즈톡톡] 자동결제 실패 안내 — 12/3(목) 09:00 발송 중단 예정" — decided by `default`
   - `pi-038` [zh] "支付宝账户安全提醒" — decided by `default`

6. **M2: MEETING → QUEUE** — examples:
   - `cm-037` [en] "Cancelling Thursday's review call" — decided by `default`
   - `mq-008` [en] "Winter market: your stall pack + one change for Saturday" — decided by `default`
   - `cm-053` [en] "Re: Label series - round 1 feedback" — decided by `default`
   - `cm-035` [en] "Sprint review moved to Monday" — decided by `default`
   - `cm-040` [en] "Canceled event: Partner sync @ Tue 24 Nov 2026 14:00 - 14:30 (KST) (jiwoo@lumibook.example" — decided by `default`

7. **S2: SILENT → QUEUE** — examples:
   - `cs-042` [ko] "근태·급여 자동화, 20분 데모로 보여드리겠습니다" — decided by `default`
   - `ms-033` [ko] "강민서 대표님, 15분만 시간 내주실 수 있을까요?" — decided by `default`
   - `qs-010` [zh] "工厂直销｜礼品盒、陶瓷包装盒定制 价格优惠" — decided by `default`
   - `qs-026` [ko] "한지우 대표님, 2027년 정책자금 최대 5억 사전 진단 안내" — decided by `default`
   - `ps-030` [zh] "回复：包装盒合作事宜（急，今天请务必回复）" — decided by `default`

8. **S3: SILENT → QUEUE** — examples:
   - `qs-030` [ko] "달빛공방님, 고객들이 작가님을 기다리고 있어요" — decided by `default`
   - `is-039` [ko] "달빛공방 개설 3일차, 첫 주문을 부르는 5가지 설정" — decided by `default`
   - `cs-058` [ko] "구매하신 상품은 어떠셨나요? 30초 리뷰 부탁드려요" — decided by `default`
   - `cs-049` [en] "Priya Nair wants to connect" — decided by `default`
   - `cs-061` [zh] "本周有 12 位新粉丝关注了你" — decided by `default`

9. **Q3: QUEUE → INFO** — examples:
   - `je-017` [en] "Issue KLO-218 assigned to you" — decided by `transactional`
   - `qi-005` [en] "[lumibook/booking-api] Add idempotency keys to refund endpoint (PR #612)" — decided by `transactional`
   - `qi-031` [en] "Hannah Brooks mentioned you in Kestrel Coffee — Brand Refresh" — decided by `transactional`
   - `cq-043` [en] "Hannah Voss mentioned you in Pelican Roast — Packaging v3" — decided by `transactional`
   - `cq-051` [ko] "[홈페이지 문의] 새 문의가 접수되었습니다" — decided by `transactional`

10. **Q5: QUEUE → INFO** — examples:
   - `qi-001` [en] "Failed production deployment on team 'Lumibook'" — decided by `transactional`
   - `qi-019` [zh] "【顺丰国际】您的快件待缴纳清关税费（运单 SF1380 2247 5561）" — decided by `transactional`
   - `cq-085` [en] "[lumibook/api] Dependabot alert: fast-jwt vulnerable to algorithm confusion (High)" — decided by `transactional`
   - `cq-081` [ko] "[잡코리아] 기업회원 계정 휴면 전환 예정 안내" — decided by `transactional`
   - `qi-047` [en] "Your Dropbox is full and has stopped syncing" — decided by `transactional`

## v3.2 — same facts, first-contact gate (re-scored)

Runs pooled: 2811 (item, run) pairs.

| lane | support | predicted | precision | recall | F1 |
|---|---|---|---|---|---|
| PUSH | 519 | 465 | 82.4% (383/465) | 73.8% (383/519) | 0.778 |
| MEETING | 492 | 489 | 81.8% (400/489) | 81.3% (400/492) | 0.815 |
| QUEUE | 681 | 1021 | 62.0% (633/1021) | 93.0% (633/681) | 0.744 |
| INFO | 606 | 513 | 86.0% (441/513) | 72.8% (441/606) | 0.788 |
| SILENT | 513 | 323 | 94.4% (305/323) | 59.5% (305/513) | 0.730 |
| all | 2811 | | | | macro 0.771 |

Confusion matrix (pooled):

| standard ↓ · predicted → | PUSH | MEETING | QUEUE | INFO | SILENT |
|---|---|---|---|---|---|
| **PUSH** | **383** | 24 | 112 | 0 | 0 |
| **MEETING** | 1 | **400** | 78 | 13 | 0 |
| **QUEUE** | 16 | 15 | **633** | 14 | 3 |
| **INFO** | 64 | 50 | 36 | **441** | 15 |
| **SILENT** | 1 | 0 | 162 | 45 | **305** |

Boundaries, worst first:

| boundary | items × runs | correct | wrong, on the other side of the pair | wrong, elsewhere |
|---|---|---|---|---|
| PUSH|INFO | 132 | 55.3% (73/132) | 28 | 31 |
| MEETING|INFO | 132 | 56.8% (75/132) | 51 | 6 |
| MEETING|SILENT | 132 | 59.1% (78/132) | 0 | 54 |
| PUSH|SILENT | 120 | 66.7% (80/120) | 1 | 39 |
| QUEUE|SILENT | 144 | 66.7% (96/144) | 48 | 0 |
| PUSH|MEETING | 132 | 70.5% (93/132) | 18 | 21 |
| INFO|SILENT | 144 | 73.6% (106/144) | 27 | 11 |
| MEETING|QUEUE | 132 | 75.8% (100/132) | 32 | 0 |
| QUEUE|INFO | 144 | 84.0% (121/144) | 11 | 12 |
| PUSH|QUEUE | 168 | 90.5% (152/168) | 16 | 0 |

| language | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| en | 1236 | 76.6% (947/1236) | 0.69 |
| ko | 1059 | 78.4% (830/1059) | 0.63 |
| zh | 516 | 74.6% (385/516) | 0.81 |

| difficulty | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| easy | 726 | 86.1% (625/726) | 0.41 |
| hard | 969 | 66.7% (646/969) | 1.01 |
| medium | 1116 | 79.8% (891/1116) | 0.59 |

| split | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| dev | 1959 | 76.4% (1496/1959) | 0.70 |
| heldout | 852 | 78.2% (666/852) | 0.66 |

| sender relationship | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| first_contact | 510 | 63.9% (326/510) | 0.85 |
| known_contact | 861 | 86.6% (746/861) | 0.48 |
| known_service | 1269 | 74.2% (942/1269) | 0.78 |
| vip | 171 | 86.5% (148/171) | 0.58 |

| mail class | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| account_notice | 102 | 42.2% (43/102) | 2.02 |
| auto_reply | 30 | 100.0% (30/30) | 0.00 |
| availability_request | 102 | 63.7% (65/102) | 1.10 |
| business_inquiry | 93 | 80.6% (75/93) | 0.71 |
| calendar_bookkeeping | 90 | 36.7% (33/90) | 1.78 |
| calendar_change | 183 | 89.1% (163/183) | 0.53 |
| calendar_invite | 174 | 89.1% (155/174) | 0.33 |
| ci_monitoring | 66 | 83.3% (55/66) | 0.62 |
| cold_outreach | 144 | 17.4% (25/144) | 1.67 |
| deadline_ask | 255 | 85.9% (219/255) | 0.66 |
| engagement_bait | 111 | 29.7% (33/111) | 1.00 |
| event_marketing | 66 | 86.4% (57/66) | 0.27 |
| group_mail | 12 | 100.0% (12/12) | 0.00 |
| incident_now | 84 | 48.8% (41/84) | 2.02 |
| list_traffic | 24 | 62.5% (15/24) | 0.38 |
| newsletter | 69 | 87.0% (60/69) | 0.26 |
| official_notice | 42 | 95.2% (40/42) | 0.05 |
| own_product | 12 | 100.0% (12/12) | 0.00 |
| payment_risk | 105 | 73.3% (77/105) | 1.28 |
| person_fyi | 87 | 96.6% (84/87) | 0.10 |
| person_relayed | 123 | 82.9% (102/123) | 0.85 |
| person_request | 153 | 90.8% (139/153) | 0.27 |
| phishing | 36 | 100.0% (36/36) | 0.00 |
| promotion | 192 | 99.0% (190/192) | 0.02 |
| quote_request | 63 | 90.5% (57/63) | 0.29 |
| receipt_invoice | 111 | 92.8% (103/111) | 0.18 |
| security_alert | 60 | 95.0% (57/60) | 0.25 |
| shipping | 48 | 100.0% (48/48) | 0.00 |
| system_action_needed | 48 | 70.8% (34/48) | 1.00 |
| thread_reply | 51 | 94.1% (48/51) | 0.18 |
| user_override | 30 | 100.0% (30/30) | 0.00 |
| verification_code | 45 | 53.3% (24/45) | 1.27 |

| rule | items × runs | exact match | mean cost / mail |
|---|---|---|---|
| D1 | 12 | 100.0% (12/12) | 0.00 |
| F1 | 36 | 100.0% (36/36) | 0.00 |
| I1 | 159 | 93.1% (148/159) | 0.16 |
| I2 | 45 | 53.3% (24/45) | 1.27 |
| I3 | 69 | 18.8% (13/69) | 2.90 |
| I4 | 75 | 100.0% (75/75) | 0.00 |
| I5 | 108 | 89.8% (97/108) | 0.19 |
| I6 | 90 | 36.7% (33/90) | 1.78 |
| I7 | 30 | 100.0% (30/30) | 0.00 |
| I8 | 24 | 62.5% (15/24) | 0.38 |
| M1 | 237 | 78.5% (186/237) | 0.65 |
| M2 | 180 | 88.9% (160/180) | 0.54 |
| M3 | 69 | 69.6% (48/69) | 0.91 |
| P1 | 282 | 77.0% (217/282) | 1.06 |
| P2 | 84 | 48.8% (41/84) | 2.02 |
| P3 | 147 | 81.0% (119/147) | 0.95 |
| Q1 | 180 | 92.2% (166/180) | 0.23 |
| Q2 | 108 | 97.2% (105/108) | 0.08 |
| Q3 | 99 | 100.0% (99/99) | 0.00 |
| Q4 | 129 | 97.7% (126/129) | 0.16 |
| Q5 | 90 | 68.9% (62/90) | 1.09 |
| Q6 | 15 | 100.0% (15/15) | 0.00 |
| S1 | 192 | 99.0% (190/192) | 0.02 |
| S2 | 144 | 17.4% (25/144) | 1.67 |
| S3 | 111 | 29.7% (33/111) | 1.00 |
| S4 | 66 | 86.4% (57/66) | 0.27 |
| U2 | 30 | 100.0% (30/30) | 0.00 |

Top error clusters (by total cost):

| # | cluster | wrong (item, run) pairs | distinct items | cost |
|---|---|---|---|---|
| 1 | P1: PUSH → QUEUE | 56 | 21 | 280 |
| 2 | S2: SILENT → QUEUE | 118 | 40 | 236 |
| 3 | I3: INFO → PUSH | 48 | 16 | 192 |
| 4 | M1: MEETING → QUEUE | 51 | 18 | 153 |
| 5 | I6: INFO → MEETING | 50 | 17 | 150 |
| 6 | P2: PUSH → QUEUE | 28 | 11 | 140 |
| 7 | P3: PUSH → QUEUE | 28 | 10 | 140 |
| 8 | M2: MEETING → INFO | 13 | 5 | 78 |
| 9 | S3: SILENT → QUEUE | 33 | 13 | 66 |
| 10 | M3: MEETING → QUEUE | 21 | 10 | 63 |

1. **P1: PUSH → QUEUE** — examples:
   - `ps-002` [ko] "[입금요청] 한솔팩 11월분 포장재 대금 (금일 마감)" — decided by `ask`
   - `cp-026` [zh] "开票信息" — decided by `ask`
   - `cp-027` [zh] "订舱截单提醒——请确认箱数" — decided by `ask`
   - `pq-015` [en] "[lumibook/booking-api] Fix timezone offset in reminder SMS (PR #641)" — decided by `ask`
   - `pm-013` [zh] "明早评审会前需要源文件" — decided by `ask`

2. **S2: SILENT → QUEUE** — examples:
   - `cs-042` [ko] "근태·급여 자동화, 20분 데모로 보여드리겠습니다" — decided by `ask`
   - `ms-033` [ko] "강민서 대표님, 15분만 시간 내주실 수 있을까요?" — decided by `ask`
   - `ms-023` [en] "Invitation: Lumibook <> PipelineForge intro @ Thu Dec 3, 2026 2pm - 2:20pm (KST)" — decided by `event`
   - `qs-026` [ko] "한지우 대표님, 2027년 정책자금 최대 5억 사전 진단 안내" — decided by `ask`
   - `ps-030` [zh] "回复：包装盒合作事宜（急，今天请务必回复）" — decided by `ask`

3. **I3: INFO → PUSH** — examples:
   - `ci-032` [en] "[GitHub] A fine-grained personal access token has been added to your account" — decided by `risk`
   - `ci-033` [en] "Your Apple Account was used to sign in to iCloud on a new Mac" — decided by `risk`
   - `pi-044` [zh] "【哔哩哔哩】账号新设备登录提醒" — decided by `risk`
   - `pi-004` [en] "[GitHub] A fine-grained personal access token has been added to your account" — decided by `risk`
   - `ci-031` [en] "Security alert: new sign-in on Mac" — decided by `risk`

4. **M1: MEETING → QUEUE** — examples:
   - `pm-032` [en] "Studio visit on Saturday 28th?" — decided by `event`
   - `ms-016` [ko] "[동네매거진] 1월호 공방 인터뷰 방문 일정 문의" — decided by `event`
   - `cm-028` [zh] "想预约到店看样品（12月20日）" — decided by `event`
   - `ms-020` [zh] "墨羽数位笔 × 陈立 视频合作邀请" — decided by `event`
   - `ms-008` [en] "Studio visit on Fri 11 Dec? (New Year client gifts, ~120 sets)" — decided by `event`

5. **I6: INFO → MEETING** — examples:
   - `mi-031` [en] "Your reservation at Ember & Rye is confirmed" — decided by `event`
   - `ci-074` [en] "Notification: Investor update call @ Tue Dec 1, 2026 10am - 10:45am (KST) (jiwoo@lumibook." — decided by `event`
   - `mi-034` [ko] "[일정 알림] 박서연님이 초대한 '루미북 연동 킥오프 미팅'이 내일 진행됩니다" — decided by `event`
   - `ci-071` [en] "Accepted: Lumibook onboarding review @ Thu Nov 26, 2026 3pm - 3:30pm (KST) (jiwoo@lumibook" — decided by `event`
   - `mi-033` [ko] "수락: 살롱체인 도입 상담 - 2026년 12월 9일 (수) 오후 3시 ~ 오후 4시 (KST) (한지우)" — decided by `event`

6. **P2: PUSH → QUEUE** — examples:
   - `cp-038` [ko] "지금 예약 결제가 전혀 안 됩니다" — decided by `ask`
   - `pq-042` [zh] "我到你工作室楼下了" — decided by `ask`
   - `cp-041` [zh] "直播开始了，你在哪？" — decided by `ask`
   - `ps-017` [en] "🎁 GIVEAWAY IS LIVE — your download link is 404!!" — decided by `ask`
   - `cp-037` [en] "Check-in screen down at all three studios" — decided by `ask`

7. **P3: PUSH → QUEUE** — examples:
   - `cp-064` [zh] "【微信支付】账户存在异常交易风险，付款功能已暂停" — decided by `risk`
   - `pi-021` [ko] "[신한카드] 강민서 고객님, 거래 확인 요청드립니다" — decided by `ask`
   - `cp-059` [zh] "【阿里云】自动扣款失败，您的实例将于今日 22:00 停机" — decided by `risk`
   - `pi-027` [ko] "새 기기에서 토스에 로그인하려고 했나요?" — decided by `risk`
   - `cp-067` [ko] "[하나은행] 기업뱅킹 이체 보류 안내 (본인 확인 필요)" — decided by `risk`

8. **M2: MEETING → INFO** — examples:
   - `mi-005` [en] "Your lounge reservation SH-48213 has been cancelled" — decided by `transaction_record`
   - `mi-022` [zh] "【仁和堂中医馆】预约变动及订金退还通知" — decided by `kind`
   - `mi-015` [ko] "[스페이스클라우드] 예약 상태가 변경되었습니다 (모노 스튜디오 성수)" — decided by `transaction_record`
   - `mi-012` [ko] "[네이버 예약] 살롱 드 모아 성수점 예약 안내드립니다" — decided by `transaction_record`
   - `cm-048` [ko] "[스튜디오온] 12월 12일 대관 예약 취소 안내" — decided by `ask`

9. **S3: SILENT → QUEUE** — examples:
   - `cs-049` [en] "Priya Nair wants to connect" — decided by `ask`
   - `ps-034` [ko] "[마감 임박] 오늘까지만! 리뷰 쓰고 500포인트 받으세요" — decided by `ask`
   - `is-029` [en] "How did we do with order BW-48213?" — decided by `ask`
   - `cs-052` [en] "How likely are you to recommend Paylane?" — decided by `ask`
   - `ms-034` [ko] "서지훈 님이 회원님을 1촌으로 초대했습니다" — decided by `ask`

10. **M3: MEETING → QUEUE** — examples:
   - `cm-065` [ko] "Re: [리빙페이지] 2월호 공방 인터뷰 건 - 촬영 방문 일정" — decided by `ask`
   - `mq-010` [en] "Halden rebrand — SOW countersigned, next steps" — decided by `ask`
   - `cm-070` [ko] "연남동 공방 사장 모임 송년회 날짜 정합시다~" — decided by `ask`
   - `mq-020` [en] "Samples arrived — next step" — decided by `ask`
   - `pm-028` [en] "Re: Guest spot on Makers & Mic — picking a recording day" — decided by `ask`
