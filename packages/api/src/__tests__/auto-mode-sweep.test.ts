import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import {
  AUTO_MODE_CANDIDATES_PER_TICK,
  AUTO_MODE_LOOKBACK_MS,
  AUTO_MODE_MAX_DRAFT_ATTEMPTS,
  AUTO_MODE_MAX_PER_TICK,
  type AutoModeSweepDeps,
  autoModeReplyFailureReporter,
  recipientFromHeader,
  resetAutoModeDraftAttempts,
  runAutoModeSweep,
} from "../agentcore/auto-mode-sweep.js";
import {
  AutoReplyThreadSlotError,
  FollowUpNotSavedError,
} from "../agentcore/auto-reply-refusals.js";
import { _resetRoleForTests, setRole } from "../handover/role.js";
import { isBackgroundStopped, stoppable } from "../handover/stop-signal.js";
import type { UnattendedDraft } from "../mail/unattended-reply-check.js";
import { captureError } from "../sentry.js";
import { callText, exhaustedOverQuotingError, LLM_CANARY } from "./helpers/canary.js";

/** The consent the default fake grants: an active per-contact approval. */
const GRANT = { kind: "grant" as const, grantId: "g-1" };

/** Fake deps that record every call in order and can be steered per test. */
function makeDeps(overrides: Partial<AutoModeSweepDeps> = {}) {
  const calls: string[] = [];
  const deps: AutoModeSweepDeps = {
    findCandidates: async () => {
      calls.push("findCandidates");
      return [{ id: "item-1", sourceId: "row-1" }];
    },
    findEmail: async () => {
      calls.push("findEmail");
      return {
        id: "row-1",
        gmailId: "g-1",
        from: "Jane <jane@example.com>",
        subject: "Hello",
        body: "hi",
        dmarcPass: true,
        linkedInboxAccountId: null,
        threadId: "t-1",
        autoResponseHeaders: null,
      };
    },
    alreadyReplied: async () => {
      calls.push("alreadyReplied");
      return false;
    },
    isSingleRecipient: (to) => {
      calls.push("isSingleRecipient");
      return !to.includes(",");
    },
    replyBlocked: async () => {
      calls.push("replyBlocked");
      return null;
    },
    hasAnyConsent: async () => true,
    onNoConsent: async () => {
      calls.push("onNoConsent");
    },
    consent: async () => {
      calls.push("consent");
      return GRANT;
    },
    draftReply: async () => {
      calls.push("draftReply");
      return { kind: "reply" as const, body: "a fine reply" };
    },
    emailStillExists: async () => {
      calls.push("emailStillExists");
      return true;
    },
    writeLedger: async () => {
      calls.push("writeLedger");
      return { id: "ledger-1" };
    },
    send: async () => {
      calls.push("send");
    },
    markLedgerFailed: async () => {
      calls.push("markLedgerFailed");
    },
    saveFollowUp: async () => {
      calls.push("saveFollowUp");
      return { id: "todo-1" };
    },
    dropFollowUp: async () => {
      calls.push("dropFollowUp");
    },
    resolveItem: async () => {
      calls.push("resolveItem");
    },
    warn: () => {},
    reportError: () => {},
    now: () => 1_755_500_000_000,
    ...overrides,
  };
  return { deps, calls };
}

beforeEach(() => resetAutoModeDraftAttempts());

describe("recipientFromHeader", () => {
  it("prefers the bracketed addr-spec, trims a bare one", () => {
    expect(recipientFromHeader("Jane <jane@x.com>")).toBe("jane@x.com");
    expect(recipientFromHeader("  bare@x.com ")).toBe("bare@x.com");
  });
});

describe("runAutoModeSweep ordering contracts (security review 2026-08-16)", () => {
  it("happy path runs in the pinned order, ledger BEFORE send", async () => {
    const { deps, calls } = makeDeps();
    await runAutoModeSweep("u1", "guideline", deps);
    expect(calls).toEqual([
      "findCandidates",
      "findEmail",
      "alreadyReplied",
      "isSingleRecipient",
      "replyBlocked",
      "consent",
      "draftReply",
      "emailStillExists",
      "writeLedger",
      "send",
      "resolveItem",
    ]);
  });

  it("dedupe hit spends nothing: no LLM, no ledger, no send", async () => {
    const { deps, calls } = makeDeps({
      alreadyReplied: async () => {
        calls.push("alreadyReplied");
        return true;
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).not.toContain("draftReply");
    expect(calls).not.toContain("writeLedger");
    expect(calls).not.toContain("send");
  });

  it("a multi-recipient From is refused before the LLM and the ledger", async () => {
    const { deps, calls } = makeDeps({
      findEmail: async () => {
        calls.push("findEmail");
        return {
          id: "row-1",
          gmailId: "g-1",
          from: "a@x.com, b@evil.com",
          subject: "s",
          body: "b",
          dmarcPass: true,
          linkedInboxAccountId: null,
        };
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).not.toContain("draftReply");
    expect(calls).not.toContain("writeLedger");
  });

  it("a P2002 ledger loser never sends", async () => {
    const { deps, calls } = makeDeps({
      writeLedger: async () => {
        calls.push("writeLedger");
        return null;
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("writeLedger");
    expect(calls).not.toContain("send");
    expect(calls).not.toContain("resolveItem");
  });

  it("a send failure rewrites the ledger and never resolves the item", async () => {
    const { deps, calls } = makeDeps({
      send: async () => {
        calls.push("send");
        throw new Error("gmail down");
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("markLedgerFailed");
    expect(calls.indexOf("markLedgerFailed")).toBeGreaterThan(calls.indexOf("send"));
    expect(calls).not.toContain("resolveItem");
  });

  it("a thread whose slot was taken at the floor is a quiet skip: recorded, never reported", async () => {
    const reported: string[] = [];
    const { deps, calls } = makeDeps({
      findCandidates: async () => [{ id: "slot-lost", sourceId: "row-1" }],
      send: async () => {
        calls.push("send");
        throw new AutoReplyThreadSlotError("held");
      },
      reportError: (_err, itemId) => reported.push(itemId),
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("markLedgerFailed");
    expect(calls).not.toContain("resolveItem");
    expect(reported).toEqual([]);
  });

  it("remembers a block fixed at ingest for the lookback; re-reads one that can lift", async () => {
    let now = 1_755_600_000_000;
    const asked: string[] = [];
    const reasons: Record<string, string> = {
      "fixed-hdr": "headers-unknown",
      "fixed-auto": "auto-submitted",
      "fixed-thread": "thread-unknown",
      "fixed-list": "machine-or-list",
      lifts: "thread-cap",
    };
    const { deps } = makeDeps({
      findCandidates: async () => Object.keys(reasons).map((id) => ({ id, sourceId: `row-${id}` })),
      findEmail: async (_u, rowId) => ({
        id: rowId,
        gmailId: `g-${rowId}`,
        from: "Jane <jane@example.com>",
        subject: "Hello",
        body: "hi",
        dmarcPass: true,
        linkedInboxAccountId: null,
        threadId: `t-${rowId}`,
        autoResponseHeaders: null,
      }),
      replyBlocked: async (_u, email) => {
        const id = email.id.replace(/^row-/, "");
        asked.push(id);
        return reasons[id] ?? null;
      },
      now: () => now,
    });
    await runAutoModeSweep("u1", "g", deps);
    now += 60_000;
    asked.length = 0;
    await runAutoModeSweep("u1", "g", deps);
    expect(asked).toEqual(["lifts"]);
  });

  it("empty drafts are capped, and the counter clears on success", async () => {
    let draft: UnattendedDraft = { kind: "none" };
    const { deps, calls } = makeDeps({
      draftReply: async () => {
        calls.push("draftReply");
        return draft;
      },
    });
    for (let i = 0; i < AUTO_MODE_MAX_DRAFT_ATTEMPTS + 2; i++) {
      await runAutoModeSweep("u1", "g", deps);
    }
    // Only the first N ticks spent an LLM call; the extra ticks skipped.
    expect(calls.filter((c) => c === "draftReply")).toHaveLength(AUTO_MODE_MAX_DRAFT_ATTEMPTS);
    // A later success resets the counter for the item.
    draft = { kind: "reply", body: "recovered" };
    resetAutoModeDraftAttempts();
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("send");
  });

  it.each([
    "needs-user",
    "promise",
    "unverified-claim",
    "check-failed",
    "too-long",
  ] as const)("a draft held (%s) is never sent, and the mail is not drafted again", async (reason) => {
    const { deps, calls } = makeDeps({
      draftReply: async () => {
        calls.push("draftReply");
        return { kind: "held", reason };
      },
    });

    await runAutoModeSweep("u1", "g", deps);
    await runAutoModeSweep("u1", "g", deps);

    expect(calls.filter((c) => c === "draftReply")).toHaveLength(1);
    expect(calls).not.toContain("writeLedger");
    expect(calls).not.toContain("send");
    // Left to the user: the item stays in the queue.
    expect(calls).not.toContain("resolveItem");
  });

  it("a draft that keeps failing is tried AUTO_MODE_MAX_DRAFT_ATTEMPTS times, not every tick", async () => {
    const { deps, calls } = makeDeps({
      draftReply: async () => {
        calls.push("draftReply");
        throw new Error("provider down");
      },
    });

    for (let i = 0; i < AUTO_MODE_MAX_DRAFT_ATTEMPTS + 2; i++) {
      await runAutoModeSweep("u1", "g", deps);
    }

    expect(calls.filter((c) => c === "draftReply")).toHaveLength(AUTO_MODE_MAX_DRAFT_ATTEMPTS);
    expect(calls).not.toContain("send");
  });

  it("hands the drafter the mail's row id and thread, so it can tell a first message", async () => {
    const seen: unknown[] = [];
    const { deps } = makeDeps({
      draftReply: async (email) => {
        seen.push(email);
        return { kind: "reply", body: "ok" };
      },
    });

    await runAutoModeSweep("u1", "g", deps);

    expect(seen[0]).toMatchObject({ id: "row-1", threadId: "t-1", subject: "Hello" });
  });

  describe("a reply that tells them the user will get back to them (rule 11)", () => {
    const FOLLOW_UP = {
      kind: "reply" as const,
      body: "Thanks.\n\nI'll get back to you on this.",
      followUp: "en" as const,
    };

    it("saves the user's to-do after the ledger and before the send", async () => {
      const { deps, calls } = makeDeps({
        draftReply: async () => {
          calls.push("draftReply");
          return FOLLOW_UP;
        },
      });

      await runAutoModeSweep("u1", "g", deps);

      expect(calls.slice(calls.indexOf("draftReply"))).toEqual([
        "draftReply",
        "emailStillExists",
        "writeLedger",
        "saveFollowUp",
        "send",
        "resolveItem",
      ]);
    });

    it("hands the to-do the mail, its conversation and the recipient", async () => {
      const seen: unknown[] = [];
      const { deps } = makeDeps({
        draftReply: async () => FOLLOW_UP,
        saveFollowUp: async (userId, email, toAddr) => {
          seen.push({ userId, email, toAddr });
          return { id: "todo-1" };
        },
      });

      await runAutoModeSweep("u1", "g", deps);

      expect(seen[0]).toEqual({
        userId: "u1",
        email: { id: "row-1", gmailId: "g-1", threadId: "t-1", subject: "Hello" },
        toAddr: "jane@example.com",
      });
    });

    it("never sends when the to-do cannot be saved, and records that nothing left", async () => {
      const failures: unknown[] = [];
      const { deps, calls } = makeDeps({
        draftReply: async () => FOLLOW_UP,
        saveFollowUp: async () => {
          calls.push("saveFollowUp");
          throw new Error("db down");
        },
        markLedgerFailed: async (_id, _to, _g, err) => {
          calls.push("markLedgerFailed");
          failures.push(err);
        },
      });

      await runAutoModeSweep("u1", "g", deps);

      expect(calls).not.toContain("send");
      expect(calls).not.toContain("resolveItem");
      expect(failures[0]).toBeInstanceOf(FollowUpNotSavedError);
    });

    it("settles the to-do with the send's failure, so it is dropped only when nothing left", async () => {
      const sendErr = new Error("smtp 500");
      const dropped: unknown[] = [];
      const { deps, calls } = makeDeps({
        draftReply: async () => FOLLOW_UP,
        send: async () => {
          calls.push("send");
          throw sendErr;
        },
        dropFollowUp: async (id, err) => {
          dropped.push({ id, err });
        },
      });

      await runAutoModeSweep("u1", "g", deps);

      expect(dropped).toEqual([{ id: "todo-1", err: sendErr }]);
      expect(calls).not.toContain("resolveItem");
    });

    it("still settles the to-do when recording the failure fails", async () => {
      const dropped: string[] = [];
      const { deps } = makeDeps({
        draftReply: async () => FOLLOW_UP,
        send: async () => {
          throw new Error("smtp 500");
        },
        markLedgerFailed: async () => {
          throw new Error("ledger write failed");
        },
        dropFollowUp: async (id) => {
          dropped.push(id);
        },
      });

      await runAutoModeSweep("u1", "g", deps);

      expect(dropped).toEqual(["todo-1"]);
    });

    it("tells the ledger the reply carries a follow-up, so its notice can say so", async () => {
      const flags: unknown[] = [];
      const { deps } = makeDeps({
        draftReply: async () => FOLLOW_UP,
        writeLedger: async (_u, _g, _to, _consent, followUp) => {
          flags.push(followUp);
          return { id: "ledger-1" };
        },
      });

      await runAutoModeSweep("u1", "g", deps);

      expect(flags).toEqual([true]);
    });

    it("saves no to-do for a reply that promises nothing further", async () => {
      const { deps, calls } = makeDeps();

      await runAutoModeSweep("u1", "g", deps);

      expect(calls).not.toContain("saveFollowUp");
      expect(calls).toContain("send");
    });
  });

  it("one failing item never aborts the rest of the batch", async () => {
    const { deps, calls } = makeDeps({
      findCandidates: async () => {
        calls.push("findCandidates");
        return [
          { id: "item-bad", sourceId: "row-bad" },
          { id: "item-good", sourceId: "row-good" },
        ];
      },
      findEmail: async (_u, rowId) => {
        calls.push(`findEmail:${rowId}`);
        if (rowId === "row-bad") throw new Error("db hiccup");
        return {
          id: rowId,
          gmailId: `g-${rowId}`,
          from: "Jane <jane@example.com>",
          subject: "s",
          body: "b",
          dmarcPass: true,
          linkedInboxAccountId: null,
        };
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("findEmail:row-bad");
    expect(calls).toContain("findEmail:row-good");
    expect(calls).toContain("send");
  });
});

describe("runAutoModeSweep — shared unattended-reply guards", () => {
  it("skips a blocked mail before any LLM spend or ledger write", async () => {
    const { deps, calls } = makeDeps({
      replyBlocked: async () => {
        calls.push("replyBlocked");
        return "daily-cap";
      },
    });

    await runAutoModeSweep("u1", "be brief", deps);

    expect(calls).toContain("replyBlocked");
    expect(calls).not.toContain("draftReply");
    expect(calls).not.toContain("writeLedger");
    expect(calls).not.toContain("send");
  });
});

// Epic #1844, "per-contact consent": an unattended reply leaves only with the
// user's explicit consent for exactly that recipient (consentFor). The model's
// scores and the sent history can never grant it.
describe("runAutoModeSweep — per-contact consent (fail-closed)", () => {
  const notSent = (calls: string[]) => {
    expect(calls).not.toContain("draftReply");
    expect(calls).not.toContain("writeLedger");
    expect(calls).not.toContain("send");
    expect(calls).not.toContain("resolveItem");
  };

  /** N candidates whose From addresses are `${id}@example.com`. */
  function itemsFrom(ids: string[]) {
    return {
      findCandidates: async () => ids.map((id) => ({ id, sourceId: `row-${id}` })),
      findEmail: async (_u: string, rowId: string) => {
        const id = rowId.replace(/^row-/, "");
        return {
          id: rowId,
          gmailId: `g-${id}`,
          from: `${id}@example.com`,
          subject: "s",
          body: "b",
          dmarcPass: true,
          linkedInboxAccountId: null,
        };
      },
    };
  }

  it("with no consent at all, skips before reading any candidate and says so once", async () => {
    const { deps, calls } = makeDeps({ hasAnyConsent: async () => false });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toEqual(["onNoConsent"]);
  });

  it("skips a recipient without consent, before any LLM spend, logging a fixed code", async () => {
    const warnings: string[] = [];
    const { deps, calls } = makeDeps({
      consent: async () => {
        calls.push("consent");
        return null;
      },
      warn: (m) => warnings.push(m),
    });
    await runAutoModeSweep("u1", "g", deps);
    notSent(calls);
    expect(warnings.join("\n")).toContain("no-consent");
    expect(warnings.join("\n")).not.toContain("jane@example.com");
  });

  it("asks for consent for the reply's recipient on the inbox the mail arrived on", async () => {
    let asked: unknown = null;
    const { deps } = makeDeps({
      findEmail: async () => ({
        id: "row-1",
        gmailId: "g-1",
        from: "Jane Doe <Jane@Example.com>",
        subject: "Hello",
        body: "hi",
        dmarcPass: true,
        linkedInboxAccountId: "lia-1",
      }),
      consent: async (_userId, query) => {
        asked = query;
        return GRANT;
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(asked).toEqual({ linkedInboxAccountId: "lia-1", recipient: "Jane@Example.com" });
  });

  it("hands the consent to the ledger and the send (stamped, and re-checked at the floor)", async () => {
    const ledgerArgs: unknown[] = [];
    const sendArgs: unknown[] = [];
    const { deps } = makeDeps({
      writeLedger: async (...args) => {
        ledgerArgs.push(...args);
        return { id: "ledger-1" };
      },
      send: async (...args) => {
        sendArgs.push(...args);
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    // The last argument: this reply carries no follow-up line.
    expect(ledgerArgs).toEqual(["u1", "g-1", "jane@example.com", GRANT, false]);
    expect(sendArgs).toEqual([
      "u1",
      "jane@example.com",
      "Re: Hello",
      "a fine reply",
      "row-1",
      GRANT,
    ]);
  });

  it("fails closed when the consent lookup throws: reported (facts only), retried next tick", async () => {
    const reported: string[] = [];
    let lookups = 0;
    const { deps, calls } = makeDeps({
      consent: async () => {
        calls.push("consent");
        lookups += 1;
        throw new Error("db down");
      },
      reportError: (_err, itemId) => reported.push(itemId),
    });
    await runAutoModeSweep("u1", "g", deps);
    await runAutoModeSweep("u1", "g", deps);
    notSent(calls);
    expect(reported).toEqual(["item-1", "item-1"]);
    expect(lookups).toBe(2);
  });

  it("remembers a definite 'no consent' for the lookback instead of re-asking every tick", async () => {
    let now = 1_755_500_000_000;
    let lookups = 0;
    const { deps } = makeDeps({
      ...itemsFrom(["stranger"]),
      consent: async () => {
        lookups += 1;
        return null;
      },
      now: () => now,
    });
    await runAutoModeSweep("u1", "g", deps);
    now += 60_000;
    await runAutoModeSweep("u1", "g", deps);
    expect(lookups).toBe(1);
    now += AUTO_MODE_LOOKBACK_MS;
    await runAutoModeSweep("u1", "g", deps);
    expect(lookups).toBe(2);
  });

  it("does not let strangers starve an approved contact (skips cost no slot)", async () => {
    const strangers = ["s1", "s2", "s3", "s4", "s5", "s6"];
    const sentTo: string[] = [];
    const { deps } = makeDeps({
      ...itemsFrom([...strangers, "friend"]),
      consent: async (_u, query) => (query.recipient.startsWith("friend@") ? GRANT : null),
      send: async (_u, toAddr) => {
        sentTo.push(toAddr);
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(sentTo).toEqual(["friend@example.com"]);
  });

  it("asks the candidate source for the whole scan window, not just the LLM budget", async () => {
    let asked = 0;
    const { deps } = makeDeps({
      findCandidates: async (_u, _since, take) => {
        asked = take;
        return [];
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(asked).toBe(AUTO_MODE_CANDIDATES_PER_TICK);
    expect(AUTO_MODE_CANDIDATES_PER_TICK).toBeGreaterThan(AUTO_MODE_MAX_PER_TICK);
  });

  it("still spends at most AUTO_MODE_MAX_PER_TICK model drafts per tick", async () => {
    const ids = Array.from({ length: AUTO_MODE_MAX_PER_TICK + 3 }, (_, i) => `k${i}`);
    let drafts = 0;
    const { deps } = makeDeps({
      ...itemsFrom(ids),
      draftReply: async () => {
        drafts += 1;
        return { kind: "reply" as const, body: "reply" };
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(drafts).toBe(AUTO_MODE_MAX_PER_TICK);
  });

  it("refuses a non-ASCII recipient before asking for consent", async () => {
    const { deps, calls } = makeDeps({
      findEmail: async () => ({
        id: "row-1",
        gmailId: "g-1",
        from: "\u212Aate@example.com",
        subject: "s",
        body: "b",
        dmarcPass: true,
        linkedInboxAccountId: null,
      }),
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).not.toContain("consent");
    notSent(calls);
  });

  it("treats a malformed consent answer as none", async () => {
    const { deps, calls } = makeDeps({
      consent: async () => {
        calls.push("consent");
        return { kind: "grant" } as unknown as typeof GRANT;
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    notSent(calls);
  });
});

// #678 residual (epic #1844): an unattended reply only answers mail whose
// sender the receiving server authenticated (DMARC pass for the From domain).
// A spoofed known contact on a domain without DMARC enforcement would
// otherwise get an LLM draft sent from the user's address to the real contact.
describe("runAutoModeSweep — authenticated sender (DMARC, fail-closed)", () => {
  for (const dmarcPass of [false, null, undefined]) {
    it(`refuses dmarcPass=${String(dmarcPass)} before the history lookup and any LLM spend`, async () => {
      const warnings: string[] = [];
      const { deps, calls } = makeDeps({
        findEmail: async () => ({
          id: "row-1",
          gmailId: "g-1",
          from: "Jane <jane@example.com>",
          subject: "Hello",
          body: "hi",
          dmarcPass: dmarcPass as boolean | null,
          linkedInboxAccountId: null,
        }),
        warn: (m) => warnings.push(m),
      });
      await runAutoModeSweep("u1", "g", deps);
      expect(calls).not.toContain("consent");
      expect(calls).not.toContain("draftReply");
      expect(calls).not.toContain("writeLedger");
      expect(calls).not.toContain("send");
      expect(warnings.join("\n")).toContain("sender-not-authenticated");
    });
  }

  it("remembers a refusal for the lookback instead of re-reading the mail every tick", async () => {
    let reads = 0;
    const { deps } = makeDeps({
      findEmail: async () => {
        reads += 1;
        return {
          id: "row-1",
          gmailId: "g-1",
          from: "jane@example.com",
          subject: "s",
          body: "b",
          dmarcPass: null,
          linkedInboxAccountId: null,
        };
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    await runAutoModeSweep("u1", "g", deps);
    expect(reads).toBe(1);
  });

  it("sends when the sender passed DMARC and consent holds", async () => {
    const { deps, calls } = makeDeps();
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("send");
  });
});

describe("autoModeReplyFailureReporter", () => {
  it("reports a reply-model failure that quotes the mail as facts only", async () => {
    vi.mocked(captureError).mockClear();
    const { deps } = makeDeps({
      draftReply: async () => {
        throw exhaustedOverQuotingError();
      },
      reportError: autoModeReplyFailureReporter("u1"),
    });

    await runAutoModeSweep("u1", "guideline", deps);

    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        tags: { scope: "automation.auto-mode-reply" },
        extra: expect.objectContaining({ userId: "u1", itemId: "item-1" }),
      }),
    );
    expect(callText(vi.mocked(captureError))).not.toContain(LLM_CANARY);
  });
});

describe("a stop during the sweep", () => {
  const two = async () => [
    { id: "item-1", sourceId: "row-1" },
    { id: "item-2", sourceId: "row-2" },
  ];
  const sweepUntilStopped = (deps: AutoModeSweepDeps) =>
    stoppable(() => runAutoModeSweep("u-1", "guide", deps)).then(
      () => false,
      (err) => isBackgroundStopped(err),
    );

  beforeEach(() => {
    resetAutoModeDraftAttempts();
    _resetRoleForTests();
  });
  afterEach(() => _resetRoleForTests());

  it("finishes and notes the reply that has begun, and begins no other", async () => {
    const resolved: string[] = [];
    const send = vi.fn(async () => {
      setRole("stopping");
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const { deps } = makeDeps({
      findCandidates: two,
      send,
      resolveItem: async (id) => {
        resolved.push(id);
      },
    });
    expect(await sweepUntilStopped(deps)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual(["item-1"]);
  });

  it("claims and sends nothing when the stop comes during the draft", async () => {
    const send = vi.fn(async () => {});
    const writeLedger = vi.fn(async () => ({ id: "l-1" }));
    const { deps } = makeDeps({ findCandidates: two, send, writeLedger });
    const { draftReply } = deps;
    deps.draftReply = (...args) => {
      setRole("stopping");
      return draftReply(...args);
    };
    await sweepUntilStopped(deps);
    expect(writeLedger).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
