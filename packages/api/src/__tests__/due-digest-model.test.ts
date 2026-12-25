/**
 * DUE_DIGEST, the pure parts (deadline plan decision 4):
 *   - a mail's dated asks become USER ledger rows (and which mail never does);
 *   - the user's promise in a reply is read, quoted history is not;
 *   - completion signals: the user's reply (a), the sender's "got it" (b), and
 *     a promise reply that is the next commitment, never completion;
 *   - signal 3's "closed by the user" rule;
 *   - the due-soon selection (24 h horizon, overdue cap, Later hides, the
 *     bundle drops suggested rows, a promise supersedes the ask it answered,
 *     buckets in the user's zone);
 *   - the bundle's text.
 */

import type { DueSoonItem } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import {
  ASK_COMMITMENT_CONFIDENCE,
  type AskSource,
  askCommitmentDrafts,
  askDedupKey,
  MAX_ASKS_PER_MAIL,
} from "../pim/ask-commitments.js";
import {
  type CompletionCandidate,
  isAcknowledgement,
  matchCompletionSuggestions,
  type ThreadInbound,
  type ThreadSend,
  toCompletionCandidate,
} from "../pim/commitment-completion.js";
import { commitmentReceiptData, receiptHash } from "../pim/commitment-receipts.js";
import { dueDigestContent, dueDigestKey } from "../pim/due-digest.js";
import {
  closedByUser,
  countReadLate,
  type DueSoonRow,
  originOf,
  selectDueSoon,
} from "../pim/due-soon.js";
import { promiseDedupKey, promiseSendIdOf } from "../pim/promise-keys.js";
import { ownReplyText, promiseCandidates } from "../pim/reply-promise.js";

const HOUR = 3_600_000;
const NOW = new Date("2026-12-16T01:00:00.000Z"); // 10:00 in Seoul, Wednesday
const ME = new Set(["me@klorn.test"]);

const DEFAULT_FACTS = Symbol("default");
function source(over: Partial<AskSource> = {}, facts: unknown = DEFAULT_FACTS): AskSource {
  return {
    mail: {
      emailId: "mail-1",
      threadId: "t-1",
      from: "Sarah Kim <sarah@acme.example>",
      subject: "Deck",
      labels: ["INBOX"],
    },
    facts:
      facts !== DEFAULT_FACTS
        ? facts
        : {
            addressedTo: "me_direct",
            asks: [
              {
                kind: "provide",
                object: "send the Q4 deck",
                due: "2026-12-18T18:00:00+09:00",
                evidence: "Could you send the Q4 deck by Friday 6pm?",
              },
            ],
          },
    tier: "QUEUE",
    itemStatus: "OPEN",
    v3Due: null,
    readAt: new Date("2026-12-16T01:00:00.000Z"),
    ...over,
  };
}

describe("askCommitmentDrafts — what the user was asked, with its deadline", () => {
  it("a dated ask in a QUEUE mail becomes one row, due as the ask says", () => {
    const [draft, ...rest] = askCommitmentDrafts(source(), ME);
    expect(rest).toEqual([]);
    expect(draft.title).toBe("send the Q4 deck");
    expect(draft.kind).toBe("DELIVERABLE");
    expect(draft.dueAt.toISOString()).toBe("2026-12-18T09:00:00.000Z");
    expect(draft.evidence).toBe("Could you send the Q4 deck by Friday 6pm?");
    expect(draft.dueText).toMatch(/Friday/i);
    expect(draft.dedupKey).toBe(askDedupKey("mail-1", "provide", "send the Q4 deck"));
    expect(ASK_COMMITMENT_CONFIDENCE).toBeLessThan(0.5); // never rings, no second lane card
  });

  it("the dedupKey is stable per (mail, ask) and differs across mails", () => {
    expect(askDedupKey("m", "reply", "Answer  the  quote")).toBe(
      askDedupKey("m", "reply", "answer the quote"),
    );
    expect(askDedupKey("m", "reply", "x")).not.toBe(askDedupKey("n", "reply", "x"));
  });

  it("PUSH mail counts too; INFO, SILENT and MEETING mail never do", () => {
    expect(askCommitmentDrafts(source({ tier: "PUSH" }), ME)).toHaveLength(1);
    for (const tier of ["INFO", "SILENT", "MEETING"]) {
      expect(askCommitmentDrafts(source({ tier }), ME)).toEqual([]);
    }
  });

  it("mail the user already closed in Klorn, sent, wrote, or got as a list makes nothing", () => {
    expect(askCommitmentDrafts(source({ itemStatus: "RESOLVED" }), ME)).toEqual([]);
    expect(askCommitmentDrafts(source({ itemStatus: "DISMISSED" }), ME)).toEqual([]);
    const sent = source();
    sent.mail = { ...sent.mail, labels: ["SENT"] };
    expect(askCommitmentDrafts(sent, ME)).toEqual([]);
    const mine = source();
    mine.mail = { ...mine.mail, from: "Me <ME@klorn.test>" };
    expect(askCommitmentDrafts(mine, ME)).toEqual([]);
    const bulk = source(
      {},
      { addressedTo: "bulk", asks: (source().facts as { asks: unknown[] }).asks },
    );
    expect(askCommitmentDrafts(bulk, ME)).toEqual([]);
  });

  it("a snoozed (Later) mail still records its ask; the list hides it while snoozed", () => {
    expect(askCommitmentDrafts(source({ itemStatus: "SNOOZED" }), ME)).toHaveLength(1);
  });

  it("an ask with no deadline makes nothing, unless the v3 policy has one for the mail", () => {
    const undated = {
      asks: [{ kind: "reply", object: "reply about pricing", due: null, evidence: "Let me know" }],
    };
    expect(askCommitmentDrafts(source({}, undated), ME)).toEqual([]);
    const v3Due = new Date("2026-12-17T00:00:00.000Z");
    const [draft] = askCommitmentDrafts(source({ v3Due }, undated), ME);
    expect(draft.dueAt).toEqual(v3Due);
    expect(draft.kind).toBe("FOLLOW_UP");
  });

  it("a sign-in code mail makes nothing; any other transaction still does", () => {
    const facts = source().facts as Record<string, unknown>;
    const withKind = (kind: string) =>
      source({}, { ...facts, transaction: { kind, actionRequired: true } });
    expect(askCommitmentDrafts(withKind("code"), ME)).toEqual([]);
    expect(askCommitmentDrafts(withKind("bill"), ME)).toHaveLength(1);
  });

  it("a deadline more than 24 hours past when the mail was read makes nothing", () => {
    // The ask is due 2026-12-18T09:00Z.
    const readAt = (iso: string) => source({ readAt: new Date(iso) });
    expect(askCommitmentDrafts(readAt("2026-12-19T09:00:00.000Z"), ME)).toHaveLength(1);
    expect(askCommitmentDrafts(readAt("2026-12-19T09:00:01.000Z"), ME)).toEqual([]);
    // A dated ask dropped this way does not fall back to the policy's deadline.
    const late = source({
      readAt: new Date("2026-12-25T00:00:00.000Z"),
      v3Due: new Date("2026-12-26T00:00:00.000Z"),
    });
    expect(askCommitmentDrafts(late, ME)).toEqual([]);
  });

  it("attend (a meeting) and unreadable asks are skipped; at most three, earliest first", () => {
    const asks = [
      {
        kind: "attend",
        object: "join the call",
        due: "2026-12-17T10:00:00+09:00",
        evidence: "join",
      },
      { kind: "provide", object: "", due: "2026-12-17T10:00:00+09:00", evidence: "x" },
      { kind: "provide", object: "bad date", due: "Friday", evidence: "x" },
      {
        kind: "review",
        object: "review the draft",
        due: "2026-12-20T10:00:00+09:00",
        evidence: "a",
      },
      { kind: "decide", object: "pick a vendor", due: "2026-12-17T10:00:00+09:00", evidence: "b" },
      { kind: "pay", object: "pay the invoice", due: "2026-12-19T10:00:00+09:00", evidence: "c" },
      {
        kind: "reply",
        object: "confirm the date",
        due: "2026-12-21T10:00:00+09:00",
        evidence: "d",
      },
    ];
    const drafts = askCommitmentDrafts(source({}, { asks }), ME);
    expect(drafts.map((d) => d.title)).toEqual([
      "pick a vendor",
      "pay the invoice",
      "review the draft",
    ]);
    expect(drafts).toHaveLength(MAX_ASKS_PER_MAIL);
    expect(drafts.map((d) => d.kind)).toEqual(["DECISION", "DELIVERABLE", "REVIEW"]);
  });

  it("reads stored facts leniently: no facts, no asks, garbage — nothing, never a throw", () => {
    for (const facts of [null, 42, "x", { asks: "no" }, { asks: [null, 1, { kind: 3 }] }]) {
      expect(askCommitmentDrafts(source({}, facts), ME)).toEqual([]);
    }
  });
});

describe("reply promises — the user's own words, not the quote", () => {
  it("a promise with a deadline is a USER candidate carrying its wording", () => {
    const [c] = promiseCandidates("Thanks Sarah! I'll send the revised deck by Thursday.");
    expect(c.owner).toBe("USER");
    expect(c.dueHint).toMatch(/Thursday/i);
    const [ko] = promiseCandidates("네, 내일까지 견적서 보내드릴게요.");
    expect(ko.owner).toBe("USER");
    expect(ko.dueHint).toBe("내일");
  });

  it("quoted history is cut: '>' lines and everything after an 'On … wrote:' header", () => {
    const text = [
      "Sounds good.",
      "",
      "On Tue, Dec 15, 2026 at 9:00 AM Sarah <sarah@acme.example> wrote:",
      "> I'll send the contract tomorrow.",
    ].join("\n");
    expect(ownReplyText(text)).toBe("Sounds good.");
    expect(promiseCandidates(text)).toEqual([]);
    expect(promiseCandidates("> I'll send it Friday\nok")).toEqual([]);
    expect(
      ownReplyText(
        "확인했습니다.\n\n2026년 12월 15일 (화) 오전 9:00, Sarah <s@a.example>님이 작성:\n내일 보내드릴게요",
      ),
    ).toBe("확인했습니다.");
  });

  it("one-line Gmail snippets: the quoted header inside the line is cut too", () => {
    expect(
      promiseCandidates(
        "Sounds good. On Tue, Dec 15, 2026 at 9:00 AM Sarah <sarah@acme.example> wrote: I'll send the contract tomorrow.",
      ),
    ).toEqual([]);
    expect(
      promiseCandidates(
        "확인했습니다. 2026년 12월 15일 (화) 오전 9:00, Sarah <s@a.example>님이 작성: 내일까지 보내드릴게요",
      ),
    ).toEqual([]);
    expect(
      promiseCandidates("好的。2026年12月15日 Sarah <s@a.example> 写道：我明天会发给你"),
    ).toEqual([]);
    expect(
      promiseCandidates("OK ---------- Forwarded message --------- I'll send it Friday"),
    ).toEqual([]);
    // The user's own promise before the quote is kept.
    const [kept] = promiseCandidates(
      "I'll send the deck by Friday. On 12/15/2026 Sarah <s@a.example> wrote: can you send it?",
    );
    expect(kept.owner).toBe("USER");
    expect(kept.dueHint).toMatch(/Friday/i);
    // A sentence of the user's own that starts with "On" is not a quote header.
    expect(promiseCandidates("On it. I'll send the deck by Friday.")).toHaveLength(1);
  });

  it("a reply that promises nothing makes nothing", () => {
    expect(promiseCandidates("Thanks, got it.")).toEqual([]);
    expect(promiseCandidates("")).toEqual([]);
  });

  it("the promise key names its send and reads back, even with ':' in the id", () => {
    const key = promiseDedupKey("primary", "msg-1", "I'll send it");
    expect(key.startsWith("reply:primary:msg-1:")).toBe(true);
    expect(promiseSendIdOf(key)).toBe("msg-1");
    expect(promiseSendIdOf(promiseDedupKey("acct", "<a:b@x>", "t"))).toBe("<a:b@x>");
    expect(promiseSendIdOf("ask:mail:abc")).toBeNull();
    expect(promiseSendIdOf(null)).toBeNull();
    expect(originOf(key)).toBe("promise");
    expect(originOf("ask:m:h")).toBe("ask");
    expect(originOf("email:t:h")).toBe("ledger");
  });
});

describe("isAcknowledgement — the sender's 'got it'", () => {
  it.each([
    "잘 받았습니다. 감사합니다!",
    "자료 받았어요",
    "Thanks, got it.",
    "Received, thank you",
    "Thank you for sending the deck",
    "已收到，谢谢",
  ])("acknowledges: %s", (text) => expect(isAcknowledgement(text)).toBe(true));

  it.each([
    "I haven't received it yet",
    "I haven’t received the file",
    "아직 못 받았습니다",
    "Not received — can you resend?",
    "还没收到",
    "Any update on the deck?",
    "감사합니다",
    "",
  ])("does not: %s", (text) => expect(isAcknowledgement(text)).toBe(false));
});

describe("completion signals on a USER row", () => {
  const T0 = new Date("2026-12-14T00:00:00.000Z");
  const later = (h: number) => new Date(T0.getTime() + h * HOUR);
  const base = (acks: boolean): CompletionCandidate =>
    toCompletionCandidate(
      {
        id: "c1",
        owner: "USER",
        threadId: "t-1",
        sourceId: "mail-1",
        counterpartyEmail: "Sarah <SARAH@acme.example>",
      },
      { id: "mail-1", gmailId: "g-1", receivedAt: T0, linkedInboxAccountId: "acct-a" },
      { acknowledgements: acks },
    ) as CompletionCandidate;
  const inbound = (over: Partial<ThreadInbound>): ThreadInbound => ({
    id: "m2",
    gmailId: "g-2",
    threadId: "t-1",
    inbox: "acct-a",
    receivedAt: later(2),
    fromAddress: "sarah@acme.example",
    text: "Re: Deck\nGot it, thanks!",
    ...over,
  });
  const send = (over: Partial<ThreadSend>): ThreadSend => ({
    threadId: "t-1",
    inbox: "acct-a",
    sentAt: later(1),
    gmailId: "s-1",
    ...over,
  });

  it("(a) the user's later reply in the same thread and account suggests done", () => {
    expect(matchCompletionSuggestions([base(false)], [send({})], [])).toEqual([
      { id: "c1", at: later(1) },
    ]);
    expect(matchCompletionSuggestions([base(false)], [send({ inbox: "acct-b" })], [])).toEqual([]);
  });

  it("(a) a reply that is itself a promise is the next commitment, never this one's evidence", () => {
    expect(matchCompletionSuggestions([base(false)], [send({})], [], new Set(["s-1"]))).toEqual([]);
    const both = [send({}), send({ gmailId: "s-2", sentAt: later(5) })];
    expect(matchCompletionSuggestions([base(false)], both, [], new Set(["s-1"]))).toEqual([
      { id: "c1", at: later(5) },
    ]);
  });

  it("(b) the person owed acknowledging receipt suggests done, under the flag only", () => {
    expect(matchCompletionSuggestions([base(true)], [], [inbound({})])).toEqual([
      { id: "c1", at: later(2) },
    ]);
    expect(matchCompletionSuggestions([base(false)], [], [inbound({})])).toEqual([]);
  });

  it("(b) not from someone else, not before the ask, not another account, not without the words", () => {
    const c = base(true);
    expect(
      matchCompletionSuggestions([c], [], [inbound({ fromAddress: "bob@acme.example" })]),
    ).toEqual([]);
    expect(matchCompletionSuggestions([c], [], [inbound({ receivedAt: later(-1) })])).toEqual([]);
    expect(matchCompletionSuggestions([c], [], [inbound({ inbox: "acct-b" })])).toEqual([]);
    expect(matchCompletionSuggestions([c], [], [inbound({ text: "Any update?" })])).toEqual([]);
    expect(matchCompletionSuggestions([c], [], [inbound({ id: "mail-1" })])).toEqual([]);
  });

  it("(d) no signal: nothing is suggested", () => {
    expect(matchCompletionSuggestions([base(true)], [], [])).toEqual([]);
  });

  it("a COUNTERPARTY row keeps its old rule (their own later mail), with or without the flag", () => {
    const cp = toCompletionCandidate(
      {
        id: "c2",
        owner: "COUNTERPARTY",
        threadId: "t-1",
        sourceId: "mail-1",
        counterpartyEmail: "sarah@acme.example",
      },
      { id: "mail-1", gmailId: "g-1", receivedAt: T0, linkedInboxAccountId: "acct-a" },
      { acknowledgements: true },
    ) as CompletionCandidate;
    expect(cp.acknowledgerAddress).toBeUndefined();
    expect(matchCompletionSuggestions([cp], [], [inbound({ text: "Any update?" })])).toEqual([
      { id: "c2", at: later(2) },
    ]);
  });
});

describe("closedByUser — signal 3", () => {
  it("Done/archive (RESOLVED by the user or 'aging:acted') and dismiss close; age-outs and Later do not", () => {
    expect(closedByUser({ status: "RESOLVED", resolvedReason: null })).toBe(true);
    expect(closedByUser({ status: "RESOLVED", resolvedReason: "aging:acted" })).toBe(true);
    expect(closedByUser({ status: "DISMISSED", resolvedReason: null })).toBe(true);
    expect(closedByUser({ status: "RESOLVED", resolvedReason: "aging:queue" })).toBe(false);
    expect(closedByUser({ status: "RESOLVED", resolvedReason: "aging:silent" })).toBe(false);
    expect(closedByUser({ status: "SNOOZED", resolvedReason: null })).toBe(false);
    expect(closedByUser({ status: "OPEN", resolvedReason: null })).toBe(false);
  });
});

function row(over: Partial<DueSoonRow> & { id: string; dueAt: Date | null }): DueSoonRow {
  return {
    title: over.id,
    status: "OPEN",
    dueText: null,
    evidenceText: null,
    dedupKey: `ask:${over.id}:h`,
    counterpartyName: null,
    counterpartyEmail: null,
    completionSuggestedAt: null,
    threadId: `t-${over.id}`,
    createdAt: new Date(NOW.getTime() - 48 * HOUR),
    mail: { id: `mail-${over.id}`, subject: "s", linkedInboxAccountId: null },
    mailItemStatus: "OPEN",
    ...over,
  };
}

describe("selectDueSoon — what Today lists and the bundle names", () => {
  const SEOUL = "Asia/Seoul";
  const at = (h: number) => new Date(NOW.getTime() + h * HOUR);

  it("due within 24 hours or overdue (up to 30 days), what is ahead first, with buckets in the user's zone", () => {
    const rows = [
      row({ id: "later", dueAt: at(30) }),
      row({ id: "tomorrow", dueAt: at(23) }),
      row({ id: "today", dueAt: at(5) }),
      row({ id: "late", dueAt: at(-50) }),
      row({ id: "ancient", dueAt: at(-31 * 24) }),
      row({ id: "undated", dueAt: null }),
      row({ id: "done", dueAt: at(1), status: "DONE" }),
    ];
    const items = selectDueSoon(rows, NOW, SEOUL, { includeSuggested: true });
    expect(items.map((i) => [i.id, i.dueBucket, i.dueDays])).toEqual([
      ["today", "today", 0],
      ["tomorrow", "within24h", 1],
      ["late", "overdue", -2],
    ]);
    expect(items[0].emailId).toBe("mail-today");
  });

  it("a mail that says 'right now' is due today, ahead of the rest, not overdue", () => {
    const rows = [
      row({ id: "missed", dueAt: at(-1), evidenceText: null }),
      row({ id: "later", dueAt: at(3) }),
      row({ id: "now", dueAt: at(-0.1), evidenceText: "I'm downstairs right now" }),
    ];
    const items = selectDueSoon(rows, NOW, SEOUL, { includeSuggested: true });
    expect(items.map((i) => [i.id, i.dueBucket])).toEqual([
      ["now", "today"],
      ["later", expect.any(String)],
      ["missed", "overdue"],
    ]);
  });

  it("says whether a row's words give its hour", () => {
    const known = (over: Partial<DueSoonRow>) =>
      selectDueSoon([row({ id: "x", dueAt: at(5), dedupKey: "ask:x", ...over })], NOW, SEOUL, {
        includeSuggested: true,
      })[0].dueTimeKnown;
    const hour = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: SEOUL,
    }).format(at(5));
    expect(known({ dueText: hour, evidenceText: "send it" })).toBe(true);
    expect(known({ dueText: null, evidenceText: `please send it by ${hour}` })).toBe(true);
    expect(known({ dueText: "today", evidenceText: "send it today" })).toBe(false);
    expect(known({ dueText: null, evidenceText: "within the hour" })).toBe(false);
    // Made by hand, or with no words: the time is what someone entered.
    expect(known({ dueText: "today", dedupKey: null })).toBe(true);
    expect(known({ dueText: null, evidenceText: null })).toBe(true);
  });

  it("missed rows follow what is ahead, the most recent miss first", () => {
    const made = { createdAt: at(-30 * 24) };
    const rows = [
      row({ id: "missed-20d", dueAt: at(-20 * 24), ...made }),
      row({ id: "ahead-20h", dueAt: at(20) }),
      row({ id: "missed-1h", dueAt: at(-1), ...made }),
      row({ id: "ahead-1h", dueAt: at(1) }),
      row({ id: "missed-3d", dueAt: at(-72), ...made }),
    ];
    expect(selectDueSoon(rows, NOW, SEOUL, { includeSuggested: false }).map((i) => i.id)).toEqual([
      "ahead-1h",
      "ahead-20h",
      "missed-1h",
      "missed-3d",
      "missed-20d",
    ]);
  });

  it("leaves out asks never owed: a code mail's, or one long past due when it was read", () => {
    const mail = (subject: string) => ({ id: "m", subject, linkedInboxAccountId: null });
    const lateRead = { dueAt: at(-100), createdAt: at(-10) };
    const rows = [
      row({ id: "code", dueAt: at(2), mail: mail("Your verification code") }),
      row({ id: "code-ko", dueAt: at(2), mail: mail("인증번호 안내") }),
      row({ id: "read-late", ...lateRead }),
      row({ id: "read-in-time", dueAt: at(-20), createdAt: at(-10) }),
      // Only asks: a promise or a row made by hand is the user's own.
      row({ id: "hand-made", ...lateRead, dedupKey: null }),
      row({ id: "hand-made-code", dueAt: at(3), dedupKey: null, mail: mail("Your OTP") }),
    ];
    expect(selectDueSoon(rows, NOW, SEOUL, { includeSuggested: true }).map((i) => i.id)).toEqual([
      "hand-made-code",
      "read-in-time",
      "hand-made",
    ]);
    expect(countReadLate(rows)).toBe(1);
  });

  it("the 24-hour edge: exactly 24 h away is in, a minute past is out", () => {
    const items = selectDueSoon(
      [
        row({ id: "edge", dueAt: at(24) }),
        row({ id: "past", dueAt: new Date(at(24).getTime() + 60_000) }),
      ],
      NOW,
      SEOUL,
      { includeSuggested: true },
    );
    expect(items.map((i) => i.id)).toEqual(["edge"]);
  });

  it("the same instant is 'today' in Seoul and 'tomorrow' (D-1) in Los Angeles", () => {
    // 2026-12-16 14:00 UTC = 23:00 Seoul (Wed) = 06:00 LA (Wed). Now = 01:00 UTC = 17:00 LA (Tue).
    const due = new Date("2026-12-16T14:00:00.000Z");
    const seoul = selectDueSoon([row({ id: "x", dueAt: due })], NOW, SEOUL, {
      includeSuggested: true,
    });
    const la = selectDueSoon([row({ id: "x", dueAt: due })], NOW, "America/Los_Angeles", {
      includeSuggested: true,
    });
    expect([seoul[0].dueBucket, seoul[0].dueDays]).toEqual(["today", 0]);
    expect([la[0].dueBucket, la[0].dueDays]).toEqual(["within24h", 1]);
  });

  it("an invalid zone falls back to Asia/Seoul", () => {
    const [item] = selectDueSoon([row({ id: "x", dueAt: at(5) })], NOW, "Not/AZone", {
      includeSuggested: true,
    });
    expect(item.dueBucket).toBe("today");
  });

  it("'Later' on the mail hides the row; the bundle drops suggested rows, Today marks them", () => {
    const rows = [
      row({ id: "snoozed", dueAt: at(2), mailItemStatus: "SNOOZED" }),
      row({ id: "suggested", dueAt: at(3), completionSuggestedAt: at(-1) }),
      row({ id: "plain", dueAt: at(4) }),
    ];
    expect(selectDueSoon(rows, NOW, SEOUL, { includeSuggested: false }).map((i) => i.id)).toEqual([
      "plain",
    ]);
    const today = selectDueSoon(rows, NOW, SEOUL, { includeSuggested: true });
    expect(today.map((i) => [i.id, i.completionSuggested])).toEqual([
      ["suggested", true],
      ["plain", false],
    ]);
  });

  it("a later promise in the same thread and account supersedes the ask; another account's does not", () => {
    const ask = row({ id: "ask", dueAt: at(3), threadId: "t", createdAt: at(-10) });
    const promise = row({
      id: "promise",
      dueAt: at(20),
      threadId: "t",
      dedupKey: "reply:primary:s-1:h",
      createdAt: at(-1),
    });
    const ids = (rows: DueSoonRow[]) =>
      selectDueSoon(rows, NOW, SEOUL, { includeSuggested: true }).map((i) => [i.id, i.origin]);
    expect(ids([ask, promise])).toEqual([["promise", "promise"]]);
    const elsewhere = {
      ...promise,
      mail: { id: "m", subject: null, linkedInboxAccountId: "acct-b" },
    };
    expect(ids([ask, elsewhere])).toEqual([
      ["ask", "ask"],
      ["promise", "promise"],
    ]);
    // An ask that arrived after the promise is a new request: it stays.
    expect(ids([{ ...ask, createdAt: at(-0.5) }, promise]).map(([id]) => id)).toEqual([
      "ask",
      "promise",
    ]);
  });

  it("carries the account the mail lives in", () => {
    const [item] = selectDueSoon(
      [
        row({
          id: "a",
          dueAt: at(1),
          mail: { id: "m", subject: "S", linkedInboxAccountId: "acct-a" },
        }),
      ],
      NOW,
      SEOUL,
      { includeSuggested: true },
    );
    expect(item.linkedInboxAccountId).toBe("acct-a");
    expect(item.subject).toBe("S");
  });
});

function item(id: string, bucket: DueSoonItem["dueBucket"], title = id): DueSoonItem {
  return {
    id,
    title,
    dueAt: NOW.toISOString(),
    dueText: null,
    dueBucket: bucket,
    dueDays: bucket === "within24h" ? 1 : bucket === "overdue" ? -1 : 0,
    evidence: null,
    origin: "ask",
    counterpartyName: null,
    counterpartyEmail: null,
    emailId: null,
    subject: null,
    linkedInboxAccountId: null,
    completionSuggested: false,
  };
}

describe("dueDigestContent — one bundle, not one push per item", () => {
  it("nothing due: nothing to send", () => {
    expect(dueDigestContent([], "ko")).toBeNull();
  });

  it("names up to three with their chip, then '+k', in the user's notification language", () => {
    const items = [
      item("a", "overdue", "견적서 회신"),
      item("b", "today", "계약서 검토"),
      item("c", "within24h", "자료 전달"),
      item("d", "within24h", "일정 확인"),
    ];
    expect(dueDigestContent(items, "ko")).toEqual({
      title: "마감 임박 4건",
      body: "지남 · 견적서 회신, 오늘 · 계약서 검토, D-1 · 자료 전달 외 1건",
      message: "지남 · 견적서 회신\n오늘 · 계약서 검토\nD-1 · 자료 전달\nD-1 · 일정 확인",
    });
    expect(dueDigestContent(items.slice(0, 1), "en")?.title).toBe("1 item due soon");
    expect(dueDigestContent(items, "en")?.body).toBe(
      "Overdue · 견적서 회신, Today · 계약서 검토, D-1 · 자료 전달 +1 more",
    );
    expect(dueDigestContent(items, "zh")?.title).toBe("4 项即将到期");
  });

  it("long titles are clipped", () => {
    const content = dueDigestContent([item("a", "today", "x".repeat(200))], "en");
    expect(content?.body.length).toBeLessThan(60);
  });

  it("the day's key is the user's local date", () => {
    // 2026-12-16 16:00 UTC: already the 17th in Seoul, still the 16th in Los Angeles.
    const t = new Date("2026-12-16T16:00:00.000Z");
    expect(dueDigestKey(t, "Asia/Seoul")).toBe("due-digest:2026-12-17");
    expect(dueDigestKey(t, "America/Los_Angeles")).toBe("due-digest:2026-12-16");
  });
});

describe("receipts", () => {
  it("hashes canonically (key order does not matter) and keeps ActionReceipt's fields", () => {
    expect(receiptHash({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(
      receiptHash({ b: [1, { d: 3, c: 2 }], a: 1 }),
    );
    expect(receiptHash({ a: 1 })).not.toBe(receiptHash({ a: 2 }));
    const data = commitmentReceiptData({
      userId: "u",
      action: "commitment_mark_handled",
      target: "c1",
      input: { x: 1 },
      payload: { status: "DONE" },
      commitmentIds: ["c1"],
      linkedInboxAccountId: "acct-a",
      outcome: "done",
      approvedAt: NOW,
      approvedBy: "u",
    });
    expect(data).toMatchObject({
      v: "v1",
      action: "commitment_mark_handled",
      target: "c1",
      linkedInboxAccountId: "acct-a",
      approvedBy: "u",
    });
    expect(data.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(data.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect("dedupeKey" in data).toBe(false);
  });
});
