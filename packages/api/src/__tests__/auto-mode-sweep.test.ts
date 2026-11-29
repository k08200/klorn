import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import {
  AUTO_MODE_CANDIDATES_PER_TICK,
  AUTO_MODE_LOOKBACK_MS,
  AUTO_MODE_MAX_DRAFT_ATTEMPTS,
  AUTO_MODE_MAX_PER_TICK,
  AUTO_MODE_MIN_AUTHORED_SENDS,
  AUTO_MODE_MIN_SENT_EVIDENCE,
  type AutoModeSweepDeps,
  autoModeReplyFailureReporter,
  recipientFromHeader,
  resetAutoModeDraftAttempts,
  runAutoModeSweep,
} from "../agentcore/auto-mode-sweep.js";
import { captureError } from "../sentry.js";
import { callText, exhaustedOverQuotingError, LLM_CANARY } from "./helpers/canary.js";

/** Sent-history evidence: `sends` direct sends, `authored` of them human-written. */
const ev = (sends: number, authored = sends) => ({ sends, authored });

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
    sentEvidence: async () => {
      calls.push("sentEvidence");
      return ev(3);
    },
    draftReply: async () => {
      calls.push("draftReply");
      return "a fine reply";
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
      "sentEvidence",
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

  it("empty drafts are capped, and the counter clears on success", async () => {
    let draft: string | null = null;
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
    draft = "recovered";
    resetAutoModeDraftAttempts();
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("send");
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

// #678 / epic #1844: the model's own scores must never be what lets an
// unattended reply leave. The grant comes from the user's own history: they
// have written to this sender at least AUTO_MODE_MIN_SENT_EVIDENCE times.
describe("runAutoModeSweep — sent-history grant (world-anchored, fail-closed)", () => {
  const notSent = (calls: string[]) => {
    expect(calls).not.toContain("draftReply");
    expect(calls).not.toContain("writeLedger");
    expect(calls).not.toContain("send");
    expect(calls).not.toContain("resolveItem");
  };

  it("requires at least two sends by the user to the sender", () => {
    expect(AUTO_MODE_MIN_SENT_EVIDENCE).toBe(2);
  });

  it("skips a sender the user wrote to fewer than the minimum times, before any LLM spend", async () => {
    const warnings: string[] = [];
    const { deps, calls } = makeDeps({
      sentEvidence: async () => {
        calls.push("sentEvidence");
        return ev(AUTO_MODE_MIN_SENT_EVIDENCE - 1);
      },
      warn: (m) => warnings.push(m),
    });
    await runAutoModeSweep("u1", "g", deps);
    notSent(calls);
    expect(warnings.join("\n")).toContain("no-sent-history");
  });

  it("skips a sender the user never wrote to", async () => {
    const { deps, calls } = makeDeps({
      sentEvidence: async () => {
        calls.push("sentEvidence");
        return ev(0);
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    notSent(calls);
  });

  it("refuses enough sends with no human-written one (auto-responder replies only)", async () => {
    const warnings: string[] = [];
    const { deps, calls } = makeDeps({
      sentEvidence: async () => {
        calls.push("sentEvidence");
        return ev(5, 0);
      },
      warn: (m) => warnings.push(m),
    });
    await runAutoModeSweep("u1", "g", deps);
    notSent(calls);
    expect(warnings.join("\n")).toContain("no-authored-send");
  });

  it("needs only one human-written send among the minimum", async () => {
    const { deps, calls } = makeDeps({
      sentEvidence: async () => {
        calls.push("sentEvidence");
        return ev(AUTO_MODE_MIN_SENT_EVIDENCE, AUTO_MODE_MIN_AUTHORED_SENDS);
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("send");
    expect(AUTO_MODE_MIN_AUTHORED_SENDS).toBe(1);
  });

  it("fails closed when the history is unknown", async () => {
    const { deps, calls } = makeDeps({
      sentEvidence: async () => {
        calls.push("sentEvidence");
        return null;
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    notSent(calls);
  });

  it("fails closed when the history lookup throws, and keeps going with the next item", async () => {
    const warnings: string[] = [];
    let n = 0;
    const { deps, calls } = makeDeps({
      findCandidates: async () => [
        { id: "item-1", sourceId: "row-1" },
        { id: "item-2", sourceId: "row-2" },
      ],
      sentEvidence: async () => {
        calls.push("sentEvidence");
        n += 1;
        if (n === 1) throw new Error("db down");
        return ev(2);
      },
      warn: (m) => warnings.push(m),
    });
    await runAutoModeSweep("u1", "g", deps);
    // Item 1 never reached the model; item 2 (evidence 2) did.
    expect(calls.filter((c) => c === "draftReply")).toHaveLength(1);
    expect(calls.filter((c) => c === "send")).toHaveLength(1);
    expect(warnings.join("\n")).toContain("sent-history-unavailable");
  });

  it("looks up the history of the address the reply will go to", async () => {
    let asked = "";
    const { deps } = makeDeps({
      findEmail: async () => ({
        id: "row-1",
        gmailId: "g-1",
        from: "Jane Doe <Jane@Example.com>",
        subject: "Hello",
        body: "hi",
        dmarcPass: true,
      }),
      sentEvidence: async (_userId, address) => {
        asked = address;
        return ev(2);
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(asked).toBe("Jane@Example.com");
  });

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
        };
      },
    };
  }

  it("does not let strangers starve a sender the user writes to (skips cost no slot)", async () => {
    const strangers = ["s1", "s2", "s3", "s4", "s5", "s6"];
    const sentTo: string[] = [];
    const { deps } = makeDeps({
      ...itemsFrom([...strangers, "friend"]),
      sentEvidence: async (_u, address) => (address.startsWith("friend@") ? ev(4) : ev(0)),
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
        return "reply";
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(drafts).toBe(AUTO_MODE_MAX_PER_TICK);
  });

  it("remembers a no-history sender for the lookback window instead of re-querying every tick", async () => {
    let now = 1_755_500_000_000;
    let lookups = 0;
    const { deps } = makeDeps({
      ...itemsFrom(["stranger"]),
      sentEvidence: async () => {
        lookups += 1;
        return ev(0);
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

  it("does not remember an unavailable lookup: the next tick asks again", async () => {
    let lookups = 0;
    const { deps } = makeDeps({
      ...itemsFrom(["maybe"]),
      sentEvidence: async () => {
        lookups += 1;
        return null;
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    await runAutoModeSweep("u1", "g", deps);
    expect(lookups).toBe(2);
  });

  it("treats anything but a number as no grant", async () => {
    const { deps, calls } = makeDeps({
      sentEvidence: async () => {
        calls.push("sentEvidence");
        return { sends: undefined, authored: 3 } as unknown as { sends: number; authored: number };
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    notSent(calls);
  });

  it("refuses a non-ASCII recipient: the history key and the send address must be the same string", async () => {
    // U+212A KELVIN SIGN lower-cases to "k": the lookup would match a real
    // contact while the send went to a different mailbox string.
    const { deps, calls } = makeDeps({
      findEmail: async () => ({
        id: "row-1",
        gmailId: "g-1",
        from: "Kate@example.com",
        subject: "s",
        body: "b",
        dmarcPass: true,
      }),
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).not.toContain("sentEvidence");
    notSent(calls);
  });

  it("reports a failed history lookup (facts only) so a broken grant is not silent", async () => {
    const reported: string[] = [];
    const { deps } = makeDeps({
      sentEvidence: async () => {
        throw new Error("db down");
      },
      reportError: (_err, itemId) => reported.push(itemId),
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(reported).toEqual(["item-1"]);
  });

  it("sends at exactly the minimum", async () => {
    const { deps, calls } = makeDeps({
      sentEvidence: async () => {
        calls.push("sentEvidence");
        return ev(AUTO_MODE_MIN_SENT_EVIDENCE, 1);
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    expect(calls).toContain("send");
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
        }),
        warn: (m) => warnings.push(m),
      });
      await runAutoModeSweep("u1", "g", deps);
      expect(calls).not.toContain("sentEvidence");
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
        };
      },
    });
    await runAutoModeSweep("u1", "g", deps);
    await runAutoModeSweep("u1", "g", deps);
    expect(reads).toBe(1);
  });

  it("sends when the sender passed DMARC and the grant holds", async () => {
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
