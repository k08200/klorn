import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FloorReceiptRequiredError } from "../agentcore/floor-receipt-error.js";
import { sendEmailPayloadHash } from "../judge/attention-floor.js";

// Capture executeToolCall calls; the helper must route the send through it
// (the single gated floor path) instead of calling gmail.sendEmail directly.
// Default = the send_email SUCCESS arm of the provider result union.
const SENT = JSON.stringify({ success: true, messageId: "m-1", threadId: "t-1" });
const executeToolCall = vi.fn(async (..._args: unknown[]) => SENT);
// The floor re-checks consent right before the send (epic #1844).
const consentStillHolds = vi.fn(async (..._args: unknown[]) => true);
vi.mock("../agentcore/unattended-consent.js", () => ({
  consentStillHolds: (...args: unknown[]) => consentStillHolds(...args),
}));
const GRANT = { kind: "grant" as const, grantId: "g-1" };
// One unattended reply per thread per 24h, claimed at the floor (PR1b).
const claimThreadSlotForEmail = vi.fn(async (..._args: unknown[]) => "claimed");
const releaseThreadSlotForEmail = vi.fn(async (..._args: unknown[]) => {});
vi.mock("../agentcore/unattended-thread-slot.js", () => ({
  claimThreadSlotForEmail: (...args: unknown[]) => claimThreadSlotForEmail(...args),
  releaseThreadSlotForEmail: (...args: unknown[]) => releaseThreadSlotForEmail(...args),
}));
vi.mock("../agentcore/tool-executor.js", () => ({
  executeToolCall: (...args: unknown[]) => executeToolCall(...args),
}));

const {
  AutoReplyConsentWithdrawnError,
  AutoReplyNotSentError,
  AutoReplyRefusedError,
  AutoReplyThreadSlotError,
  sendAutoReplyViaFloor,
} = await import("../agentcore/auto-reply-send.js");

beforeEach(() => {
  claimThreadSlotForEmail.mockReset();
  claimThreadSlotForEmail.mockImplementation(async () => "claimed");
  releaseThreadSlotForEmail.mockReset();
  releaseThreadSlotForEmail.mockImplementation(async () => {});
});

describe("sendAutoReplyViaFloor — autonomous AUTO_REPLY routes through the floor (W1)", () => {
  beforeEach(() => {
    executeToolCall.mockReset();
    executeToolCall.mockImplementation(async () => SENT);
    consentStillHolds.mockReset();
    consentStillHolds.mockImplementation(async () => true);
  });

  it("sends via executeToolCall(send_email) with a receipt that binds the exact bytes", async () => {
    const to = "Bob@Example.com ";
    const subject = "Re: Lunch?";
    const body = "Sure — see you at noon.";
    const trimmed = "Bob@Example.com";

    await sendAutoReplyViaFloor("user-1", to, subject, body, "email-1", GRANT);

    expect(executeToolCall).toHaveBeenCalledTimes(1);
    const [userId, tool, args, receipt] = executeToolCall.mock.calls[0] as [
      string,
      string,
      Record<string, string>,
      { action: string; payloadHash: string; target: string; approvedBy: string },
    ];
    expect(userId).toBe("user-1");
    expect(tool).toBe("send_email");
    expect(args).toEqual({ to: trimmed, subject, body, in_reply_to_email_id: "email-1" });
    // The minted receipt must hash the SAME bytes the executor will re-hash,
    // otherwise the floor's verifyReceipt would refuse the send.
    expect(receipt.action).toBe("send_email");
    expect(receipt.payloadHash).toBe(sendEmailPayloadHash({ to: trimmed, subject, body }));
    expect(receipt.target).toBe("bob@example.com");
    expect(receipt.approvedBy).toBe("user-1");
  });

  it("asks the executor to record the send as an auto reply, never as the user's", async () => {
    await sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-1", GRANT);
    expect(executeToolCall.mock.calls[0]?.[4]).toEqual({
      sentOrigin: "auto_reply",
      autonomyGrantId: "g-1",
    });
  });

  it("threads in_reply_to_email_id through to the executor for per-account routing, without touching the hashed bytes", async () => {
    await sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-42", GRANT);

    const [, , args, receipt] = executeToolCall.mock.calls[0] as [
      string,
      string,
      Record<string, string>,
      { payloadHash: string },
    ];
    // The executor resolves the source row server-side and sends from THAT
    // account (tool-executor's send_email case) — the id is routing metadata.
    expect(args).toEqual({
      to: "bob@example.com",
      subject: "Re: x",
      body: "hi",
      in_reply_to_email_id: "email-42",
    });
    // Routing must not change the receipt: the floor hashes {to,subject,body}.
    expect(receipt.payloadHash).toBe(
      sendEmailPayloadHash({ to: "bob@example.com", subject: "Re: x", body: "hi" }),
    );
  });

  it("refuses a multi-recipient / crafted address and never sends", async () => {
    await expect(
      sendAutoReplyViaFloor(
        "user-1",
        "victim@real.com, attacker@evil.com",
        "Re: x",
        "hi",
        "email-1",
        GRANT,
      ),
    ).rejects.toThrow(/^(?!.*(?:evil\.com|victim@)).*single valid address/s);
    expect(executeToolCall).not.toHaveBeenCalled();
  });
});

// executeToolCall's send_email case does NOT throw on a provider failure: it
// resolves with JSON.stringify(result) where result is the SendMailResult
// union — { success: true, … } | { error } | { unsupported: true, error }
// (a thrown provider error is also folded into { error } by the executor's
// catch). The helper must turn every non-success into a rejection so a caller
// can never record a reply that did not leave.
describe("sendAutoReplyViaFloor — only a proven send resolves", () => {
  beforeEach(() => {
    executeToolCall.mockReset();
  });

  async function sendWithResult(raw: string) {
    executeToolCall.mockResolvedValueOnce(raw);
    return sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-42", GRANT);
  }

  it("resolves when the executor reports { success: true }", async () => {
    await expect(sendWithResult(SENT)).resolves.toBeUndefined();
  });

  it("rejects with AutoReplyNotSentError when the executor returns { error }", async () => {
    const err = await sendWithResult(JSON.stringify({ error: "Gmail not connected." })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AutoReplyNotSentError);
    expect((err as InstanceType<typeof AutoReplyNotSentError>).reason).toBe("error");
  });

  it("rejects with reason 'unsupported' for { unsupported: true, error } (NAVER/iCloud row)", async () => {
    const err = await sendWithResult(
      JSON.stringify({
        unsupported: true,
        error: "This mailbox's provider does not support sending mail from Klorn yet.",
      }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AutoReplyNotSentError);
    expect((err as InstanceType<typeof AutoReplyNotSentError>).reason).toBe("unsupported");
  });

  it("carries the reason code only: provider detail (it can contain the recipient) never reaches the message", async () => {
    const err = await sendWithResult(
      JSON.stringify({
        error: 'Invalid email address: "bob@example.com" at smtp.internal.example',
      }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AutoReplyNotSentError);
    const message = (err as Error).message;
    expect(message).toContain("error");
    expect(message).not.toContain("@");
    expect(message).not.toContain("bob");
    expect(message).not.toContain("smtp.internal");
  });

  it("treats unsupported as a failure even if it is (wrongly) paired with success: true", async () => {
    await expect(
      sendWithResult(JSON.stringify({ success: true, unsupported: true, error: "x" })),
    ).rejects.toBeInstanceOf(AutoReplyNotSentError);
  });

  it("treats error as a failure even if it is (wrongly) paired with success: true", async () => {
    await expect(
      sendWithResult(JSON.stringify({ success: true, error: "partial" })),
    ).rejects.toBeInstanceOf(AutoReplyNotSentError);
  });

  it.each([
    ["non-JSON text", "not json at all"],
    ["an empty string", ""],
    ["a JSON array", "[]"],
    ["JSON null", "null"],
    ["a JSON string", JSON.stringify("sent")],
    ["an object without success", JSON.stringify({ ok: true })],
    ["success: false", JSON.stringify({ success: false })],
    ["success as a truthy string", JSON.stringify({ success: "true" })],
    ["the truncation wrapper", JSON.stringify({ truncated: true, content: "{" })],
  ])("fails closed on %s — an unproven send is never a sent reply", async (_label, raw) => {
    const err = await sendWithResult(raw).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AutoReplyNotSentError);
    expect((err as InstanceType<typeof AutoReplyNotSentError>).reason).toBe("unrecognized");
  });

  it("lets a floor refusal thrown by the executor propagate unchanged", async () => {
    const floor = new Error("floor refused");
    executeToolCall.mockRejectedValueOnce(floor);
    await expect(
      sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-1", GRANT),
    ).rejects.toBe(floor);
  });
});

// Epic #1844: the LLM draft takes seconds; a revoke (or an account swap)
// during it must stop the send. The floor re-checks the exact consent.
describe("sendAutoReplyViaFloor — consent re-checked at the floor", () => {
  beforeEach(() => {
    executeToolCall.mockReset();
    executeToolCall.mockImplementation(async () => SENT);
    consentStillHolds.mockReset();
  });

  it("re-checks the exact consent for this recipient and source mail before minting", async () => {
    consentStillHolds.mockResolvedValue(true);
    await sendAutoReplyViaFloor("u1", " bob@example.com ", "Re: x", "hi", "email-9", GRANT);
    expect(consentStillHolds).toHaveBeenCalledWith("u1", GRANT, {
      inReplyToEmailId: "email-9",
      recipient: "bob@example.com",
    });
    expect(executeToolCall).toHaveBeenCalledTimes(1);
  });

  it("refuses the send when consent no longer holds", async () => {
    consentStillHolds.mockResolvedValue(false);
    await expect(
      sendAutoReplyViaFloor("u1", "bob@example.com", "Re: x", "hi", "email-9", GRANT),
    ).rejects.toBeInstanceOf(AutoReplyConsentWithdrawnError);
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it("stamps no grant id on a send that a rule's exact address allowed", async () => {
    consentStillHolds.mockResolvedValue(true);
    await sendAutoReplyViaFloor("u1", "bob@example.com", "Re: x", "hi", "email-9", {
      kind: "rule",
      ruleId: "r-1",
    });
    expect(executeToolCall.mock.calls[0]?.[4]).toEqual({ sentOrigin: "auto_reply" });
  });

  it("claims the thread's one reply for 24h after consent holds, right before the send", async () => {
    const order: string[] = [];
    consentStillHolds.mockImplementation(async () => {
      order.push("consent");
      return true;
    });
    claimThreadSlotForEmail.mockImplementation(async () => {
      order.push("slot");
      return "claimed";
    });
    executeToolCall.mockImplementation(async () => {
      order.push("send");
      return SENT;
    });
    await sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-7", GRANT);
    expect(order).toEqual(["consent", "slot", "send"]);
    expect(claimThreadSlotForEmail.mock.calls[0]?.slice(0, 2)).toEqual(["user-1", "email-7"]);
  });

  it("never sends when the thread already had its reply, or has no conversation id", async () => {
    for (const outcome of ["held", "thread-unknown"] as const) {
      executeToolCall.mockClear();
      claimThreadSlotForEmail.mockImplementation(async () => outcome);
      const err = await sendAutoReplyViaFloor(
        "user-1",
        "bob@example.com",
        "Re: x",
        "hi",
        "e",
        GRANT,
      )
        .then(() => null)
        .catch((e: unknown) => e);
      expect(err, outcome).toBeInstanceOf(AutoReplyThreadSlotError);
      expect((err as { reason: string }).reason).toBe(outcome);
      expect(executeToolCall).not.toHaveBeenCalled();
    }
  });

  it("does not take the thread's slot when consent no longer holds", async () => {
    consentStillHolds.mockImplementation(async () => false);
    await expect(
      sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "e", GRANT),
    ).rejects.toBeInstanceOf(AutoReplyConsentWithdrawnError);
    expect(claimThreadSlotForEmail).not.toHaveBeenCalled();
  });

  it("classes every certain refusal as AutoReplyRefusedError (nothing left the mailbox)", () => {
    expect(new AutoReplyConsentWithdrawnError()).toBeInstanceOf(AutoReplyRefusedError);
    expect(new AutoReplyThreadSlotError("held")).toBeInstanceOf(AutoReplyRefusedError);
    expect(new AutoReplyNotSentError("error")).not.toBeInstanceOf(AutoReplyRefusedError);
  });

  it("gives the thread's slot back only when nothing can have left: unsupported, or a refusal thrown before the provider", async () => {
    executeToolCall.mockImplementation(async () =>
      JSON.stringify({ unsupported: true, error: "no send surface" }),
    );
    await expect(
      sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-1", GRANT),
    ).rejects.toBeInstanceOf(AutoReplyNotSentError);
    const claimedAt = claimThreadSlotForEmail.mock.calls[0]?.[2];
    expect(claimedAt).toBeInstanceOf(Date);
    expect(releaseThreadSlotForEmail).toHaveBeenCalledWith("user-1", "email-1", claimedAt);

    releaseThreadSlotForEmail.mockClear();
    const refusal = new FloorReceiptRequiredError("send_email");
    executeToolCall.mockRejectedValueOnce(refusal);
    await expect(
      sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-1", GRANT),
    ).rejects.toBe(refusal);
    expect(releaseThreadSlotForEmail).toHaveBeenCalledTimes(1);
  });

  it("keeps the slot for any error it does not know to be before the send", async () => {
    // The executor throws only floor refusals today. If it ever throws after a
    // provider call, the reply may have left: a second one must not follow it.
    executeToolCall.mockRejectedValueOnce(new Error("socket hang up"));
    await expect(
      sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-1", GRANT),
    ).rejects.toThrow("socket hang up");
    expect(releaseThreadSlotForEmail).not.toHaveBeenCalled();
  });

  it("keeps the slot when the reply may have left ({ error } or an unrecognized answer)", async () => {
    for (const raw of [JSON.stringify({ error: "429" }), "not json"]) {
      executeToolCall.mockImplementation(async () => raw);
      await expect(
        sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "email-1", GRANT),
      ).rejects.toBeInstanceOf(AutoReplyNotSentError);
    }
    expect(releaseThreadSlotForEmail).not.toHaveBeenCalled();
  });

  it("a failed give-back never hides the send's own error", async () => {
    executeToolCall.mockImplementation(async () =>
      JSON.stringify({ unsupported: true, error: "x" }),
    );
    releaseThreadSlotForEmail.mockRejectedValueOnce(new Error("db down"));
    const err = await sendAutoReplyViaFloor("user-1", "bob@example.com", "Re: x", "hi", "e", GRANT)
      .then(() => null)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AutoReplyNotSentError);
  });
});

describe("the slot give-back allowlist", () => {
  it("is exactly the errors the executor rethrows, all raised before any provider call", () => {
    const read = (file: string) =>
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "agentcore", file), "utf8");
    const classesIn = (code: string) =>
      [...code.matchAll(/err instanceof (\w+)/g)].map((match) => match[1]).sort();
    const executor = read("tool-executor.ts");
    const rethrown = executor.slice(
      executor.indexOf("// Floor refusals bubble up to the caller"),
      executor.indexOf("throw err;", executor.indexOf("// Floor refusals bubble up")),
    );
    const floor = read("auto-reply-send.ts");
    const allow = floor.slice(
      floor.indexOf("function certainlyNotSent"),
      floor.indexOf("async function giveSlotBack"),
    );
    const refusals = classesIn(rethrown);
    expect(refusals).toHaveLength(3);
    expect(classesIn(allow).filter((name) => name !== "AutoReplyNotSentError")).toEqual(refusals);
  });
});
