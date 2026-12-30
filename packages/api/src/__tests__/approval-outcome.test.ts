import { describe, expect, it } from "vitest";
import {
  approvalOutcome,
  CANCELLED_RESULT,
  draftVersion,
  EDITED_SENT_RESULT,
  expiredResult,
  LEGACY_SEND_OUTCOME_UNKNOWN_RESULT,
} from "../agentcore/approval-outcome.js";
import { SUPERSEDED_RESULT } from "../agentcore/superseded-proposal.js";
import { SEND_OUTCOME_UNKNOWN_MESSAGE } from "../mail/providers/send-outcome-unknown.js";

describe("approvalOutcome", () => {
  it.each([
    ["PENDING", null, "PENDING"],
    ["EXECUTED", null, "RUNNING"],
    ["EXECUTED", '{"success":true}', "DONE"],
    ["EXECUTED", "Event created", "DONE"],
    ["EXECUTED", '{"error":"Gmail not connected","needsReconnect":true}', "FAILED"],
    ["EXECUTED", '{"unsupported":true}', "FAILED"],
    ["FAILED", SEND_OUTCOME_UNKNOWN_MESSAGE, "UNKNOWN"],
    ["FAILED", LEGACY_SEND_OUTCOME_UNKNOWN_RESULT, "UNKNOWN"],
    ["FAILED", "Tool failed: internal error", "FAILED"],
    ["REJECTED", "User rejected without reason", "REJECTED"],
    ["REJECTED", `Rejected: ${EDITED_SENT_RESULT}`, "REJECTED"],
    ["REJECTED", null, "REJECTED"],
    ["REJECTED", EDITED_SENT_RESULT, "EDITED_SENT"],
    ["REJECTED", SUPERSEDED_RESULT, "SUPERSEDED"],
    ["REJECTED", CANCELLED_RESULT, "CANCELLED"],
    ["REJECTED", expiredResult(6), "EXPIRED"],
  ])("%s with %s is %s", (status, result, outcome) => {
    expect(approvalOutcome({ status, result })).toBe(outcome);
  });
});

describe("draftVersion", () => {
  const mail = { to: "a@x.example", subject: "S", body: "B" };

  it("is the same for an object and for an older row's JSON string", () => {
    expect(draftVersion("send_email", JSON.stringify(mail))).toBe(draftVersion("send_email", mail));
  });

  it("changes with every part of the mail, the one it answers and its account included", () => {
    const versions = [
      mail,
      { ...mail, to: "b@x.example" },
      { ...mail, subject: "S2" },
      { ...mail, body: "B2" },
      { ...mail, in_reply_to_email_id: "email-1" },
      { ...mail, from_inbox: "work" },
    ].map((m) => draftVersion("send_email", m));
    expect(new Set(versions).size).toBe(6);
  });

  it("is null for anything but a prepared mail", () => {
    expect(draftVersion("create_event", {})).toBeNull();
  });
});
