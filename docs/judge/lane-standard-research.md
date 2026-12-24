# What others do, and what the lane standard takes from them

Background for `lane-standard.md`. Compiled 2026-12-24.

**How far to trust this page.** Four sources were read in full: the Gmail
Priority Inbox paper, Wang et al. 2019, Yang et al. 2017 and the CHIIR 2019
triage survey. The network this was written from blocked the vendors' help
centres, so every product definition below comes from search-result excerpts
of the linked page and is a paraphrase, not a quotation. Items marked
*(unverified)* could not be confirmed against a primary source at all. Check
the link before quoting any wording.

## 1. Products

### Gmail

- **Tabs.** Primary (people you know and whatever fits no other tab), Social
  (social-network notifications), Promotions (deals, offers, marketing),
  Updates (automated confirmations, receipts, bills, statements), Forums
  (mailing lists, discussion boards).
  <https://support.google.com/mail/answer/3094499>
- **Priority Inbox** (Aberdeen, Pacovsky, Slater 2010). Importance is defined
  by behaviour: the probability that the user acts on the mail (opens,
  replies, corrects the marker) within a time window after delivery. Features
  are social (how much of this sender's mail the user reads), content, thread
  (did the user start it) and label. A global model plus a per-user model,
  with a **per-user threshold**, because "users do not agree on the cost of a
  false positive versus a false negative". Reported accuracy about 80 ± 5% on
  a control group; on manually corrected mail the error falls from 45%
  (global model) to 31% (per-user model and threshold). The system runs with
  a false-negative rate 3–4 times the false-positive rate.
  <https://storage.googleapis.com/gweb-research2023-media/pubtools/pdf/36955.pdf>
- **High-priority notifications**: notify only for mail the model marks high
  priority — an interrupt layer on top of the tabs.
  <https://workspaceupdates.googleblog.com/2018/06/gmail-ios-high-priority-notifications.html>

### Outlook Focused Inbox and Clutter

- Two tabs, Focused and Other, trained by moving mail and by per-sender
  "always move" overrides.
  <https://support.microsoft.com/office/f445ad7f-02f4-4294-a82e-71d8964e3978>
- Clutter (its predecessor) moved the mail a user was most likely to ignore,
  looking at the sender and whether the user took part in the conversation;
  mail from oneself, one's management chain and direct reports was never
  clutter.
  <https://support.microsoft.com/en-us/office/use-clutter-to-sort-low-priority-messages-in-outlook-on-the-web-fe4d64ca-bf73-48f1-91b4-9a659e008bce>
- No published accuracy for either.

### SaneBox

- Decides from headers and past behaviour (what you open, answer, how fast),
  not from content.
  <https://sanebox.com/help/155-how-does-sanebox-work>
- Folders: SaneLater (unimportant, look once a day), SaneNews (newsletters,
  lists), SaneCC (you are only copied), SaneBlackHole (senders you never want
  again; user-driven).

### Superhuman

- Split Inbox: Important (person-to-person and high priority) vs Other
  (marketing, social, automatic updates).
  <https://help.superhuman.com/hc/en-us/articles/38449611367187-Split-Inbox-Basics>
- Auto Labels: Marketing, **Pitch**, Social, News. Auto-archive can make
  marketing, cold pitches and social updates skip the inbox, **but never for
  people you have emailed before or people on your own domain**.
  <https://help.superhuman.com/hc/en-us/articles/40127432866323>,
  <https://techcrunch.com/2025/02/19/superhuman-introduces-ai-powered-categorization-to-reduce-spammy-emails-in-your-inbox>

### Fyxer, Apple Mail, HEY, Shortwave

- **Fyxer** (fixed label set): To Respond, FYI, Comment (mentions and
  comments from document tools), Notification, Meeting Update (invites, time
  changes, cancellations), Marketing ("newsletters, sales outreach"),
  Awaiting Reply, Actioned.
  <https://support.fyxer.com/en/articles/13107658-fyxer-email-categorization-handbook>
- **Apple Mail** (iOS 18.2+): Primary (personal and time-sensitive),
  Transactions (confirmations, receipts, shipping), Updates (news,
  newsletters, social), Promotions. A time-sensitive message in another
  category **is also shown in Primary**.
  <https://support.apple.com/guide/icloud-ipad/mmafbebd3108/icloud>
- **HEY**: the Screener (a first-time sender waits for a yes or no), the
  Imbox, The Feed (newsletters), Paper Trail (receipts and transactions) —
  routing is per sender and chosen by the user.
  <https://help.hey.com/article/722-the-screener>
- **Shortwave**: bundles such as Newsletters, Promotions, Travel; newsletters
  can be delivered on a schedule.
  <https://www.shortwave.com/docs/guides/customize-your-shortwave-settings/>

## 2. Published research

- **Speech acts in email** (Cohen, Carvalho, Mitchell 2004): a message is a
  set of verb–noun acts (request, propose, commit, deliver, remind, amend…);
  one mail often carries several. Annotator agreement for these acts is
  reported as κ 0.72–0.85 in the follow-up papers.
  <https://aclanthology.org/W04-3240/>,
  <https://vitordecarvalho.github.io/papers/sigir05.pdf>
- **Requests and commitments** (Lampert, Dale, Paris 2008, 2010): loose
  definitions do not give reliable agreement; conditional requests need
  explicit guidance. Restricting the classifier to the author's own text (not
  quotes or signatures) raises request detection to 83.8%.
  <https://aclanthology.org/U08-1009.pdf>, <https://aclanthology.org/N10-1142/>
- **Intent in enterprise mail** (Wang et al., SIGIR 2019, Avocado): four
  intent families — information exchange, task management, **scheduling and
  planning**, social. Three annotators per thread, κ 0.694; close to half the
  messages carry more than one intent; sentence-level agreement α ≈ 0.58.
  <https://www.microsoft.com/en-us/research/uploads/prod/2019/05/Wang_SIGIR19.pdf>
- **Who gets a reply** (Yang et al., SIGIR 2017, 938k mails): 7.7% of mails
  are replied to; 14.8% when a request is detected vs 7.5% without.
  Interaction-history features alone reach AUC 0.69, close to all features
  together. Accuracy is meaningless at 92% negatives, so they report AUC.
  <https://www.microsoft.com/en-us/research/uploads/prod/2017/04/sigir17a.pdf>
- **Triage behaviour** (CHIIR 2019 survey): 77% of people had at least one
  deferred mail; 75% of deferred mails needed a task.
  <https://www.microsoft.com/en-us/research/uploads/prod/2019/02/Email_Triage_CHIIR19.pdf>
- **Acting on a message** (Dabbish et al., CHI 2005): how a message is
  handled depends on more than its rated importance.
  <https://www.doi.org/10.1145/1054972.1055068>
- **Recent LLM work**: a cascade of small models matching a large model's
  importance labels at ~150× lower cost (2026); agent benchmarks test
  workflows rather than triage classes.
  <https://arxiv.org/abs/2605.21604> *(unverified beyond the abstract)*

## 3. Evaluation method

- **Asymmetric costs.** When the two kinds of error cost differently, the
  decision threshold follows from the costs (Elkan 2001), and Gmail tunes it
  per user. <https://ijcai.org/proceedings/2001/133>
- **Alert fatigue.** Clinical decision-support alerts are overridden in
  roughly 50–96% of cases: an interrupt channel that over-fires stops being
  read. <https://medinform.jmir.org/2020/7/e15653/>
- **Imbalance.** Report per-class recall and precision and a macro average,
  not accuracy alone (Yang et al. above).
- **Agreement.** Cohen's / Fleiss' κ for raters or repeated runs; the usual
  reading is 0.61–0.80 substantial, 0.81–1.00 almost perfect.
  <https://en.wikipedia.org/wiki/Fleiss%27s_kappa>
- **Calibration.** Expected calibration error: the weighted gap between
  confidence and accuracy over confidence bins (Guo et al. 2017).
  <https://proceedings.mlr.press/v70/guo17a.html>

## 4. Law and protocol as deterministic signals

- **Korea.** Advertising email must show `(광고)` at the start of the
  subject; mid-subject or body placement does not satisfy the rule, and
  evasive spellings are prohibited (정보통신망법 제50조제4항, 시행령
  제61조제3항 별표 6). An easy, free opt-out is required.
  <https://www.law.go.kr/LSW/flDownload.do?gubun=&flSeq=58034301&bylClsCd=110201>
- **United States.** CAN-SPAM requires identifying the message as an ad but
  prescribes no subject tag.
  <https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business>
- **RFC 8058 and Gmail's 2024 bulk-sender rules.** One-click unsubscribe
  (`List-Unsubscribe` + `List-Unsubscribe-Post`) is required of large senders
  for marketing mail; transactional mail is exempt.
  <https://www.rfc-editor.org/rfc/rfc8058>,
  <https://support.google.com/a/answer/14229414>

## 5. What the standard takes, and what it rejects

| From | Taken | Rejected, and why |
|---|---|---|
| Gmail tabs, Apple categories, HEY Paper Trail | Transactions and promotions are different things everywhere → `INFO` vs `SILENT`. | Sorting by *sender type* alone. A tab says who sent it, not what the user must do: an unpaid invoice and a receipt share "Updates". The standard splits them (`QUEUE` Q5 vs `INFO` I1). |
| Gmail Priority Inbox | "Important" means the user will act; relationship features carry most of the signal; errors are asymmetric and reported as such. | Importance defined by observed behaviour. Klorn must be right on the first mail from a new customer, before any behaviour exists, so the standard is defined on the mail plus stated context. Behaviour belongs in the user's overrides (U1, U2). |
| Apple's time-sensitive overlay, Gmail's high-priority notifications | Urgency is a layer over "needs a person": `PUSH` is `QUEUE`-type mail plus a 24-hour clock, or account risk. | A learned, unexplained "time-sensitive" flag. The standard makes the clock explicit (C1) so a label can be checked by hand. |
| Fyxer "Meeting update", Superhuman's Calendar split, Wang et al.'s scheduling intent | Scheduling is its own class → `MEETING`. | Putting every calendar notification there. Acceptances and reminders need no decision → `INFO` (I6). |
| Fyxer "To respond / FYI / Comment / Notification" | The need-a-reply axis; comments and assignments relayed by tools are people talking → person-relayed (C3, Q3). | Fyxer's "FYI" as a separate lane. A person's FYI stays in `QUEUE`: five lanes are fixed, and a person's words should be read. Whether to split `QUEUE` is a question for the structure recommendation, with numbers. |
| Fyxer "Marketing = newsletters, sales outreach"; Apple "Updates = newsletters"; HEY The Feed; SaneNews | Newsletters are the unstable boundary across products. | Fyxer's merge of newsletters into marketing. Klorn's `SILENT` is marked read and is the candidate for auto-tidy; a subscribed newsletter must not be there → `INFO` (I5). |
| Superhuman "Pitch", HEY Screener | Cold pitches are a class of their own and keyed to first contact → `SILENT` (S2) requires `first_contact`. Superhuman's guard ("never auto-archive people you emailed before") → once the user has replied, it is a conversation. | Holding every first-time sender (HEY). A first-time sender is often a customer; the standard sends inbound business to `QUEUE` (Q4). |
| SaneBox, Clutter | Header and relationship signals are cheap and strong; "only copied" is a signal. | Deciding from headers alone. The 24-hour clock, phishing signs and the buy-vs-sell direction are in the content. |
| SaneCC | Group and CC mail should not interrupt → C4. | A separate CC lane. |
| Speech-act and intent research | An ask (C2) is the unit; one mail can hold several intents, so the standard needs a priority order (§4, C6); agreement between careful annotators on such labels is κ ≈ 0.7–0.85, so a blind second labelling is reported with the benchmark as its ceiling. | A multi-label output. The product shows one lane. |
| Lampert et al. | Judge the author's own text, not quoted history or signatures. Recorded for phase 2 (a quoted "urgent" three replies down is not this mail's ask). | — |
| Elkan, alert-fatigue literature, Gmail's skewed errors | A cost matrix with a missed interrupt above a false one, both non-zero (`eval-v3/metrics.ts` `LANE_COST`). | A single accuracy number as the headline. |
| Yang et al., Guo et al., Fleiss | Macro-F1 and per-lane recall/precision; ECE for the v2 confidence; κ across three runs. | — |
| Korean (광고) rule, RFC 8058 | `(광고)` at the start of the subject is a deterministic `SILENT` (S1). | `List-Unsubscribe`, `수신거부` or "unsubscribe" as a `SILENT` signal: newsletters and many notices carry them too. They prove "bulk", not "selling". |
