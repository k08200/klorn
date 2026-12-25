import { describe, expect, it } from "vitest";
import {
  extraRecipients,
  MAX_REPLY_RECIPIENTS,
  reachedCount,
  recipientsProblem,
  TO_SENDER,
} from "../../../web/src/app/email/[id]/_v2/reply-all-model";
import { MAX_RECIPIENTS } from "../mail/outbound-message.js";

const person = (address: string) => ({ address, name: null, list: false });
const OFFER = {
  people: [person("min@partner.example"), person("jun@office.example")],
  noReply: [],
  ownLeftOut: false,
  incomplete: false,
};
const ALL = { ...TO_SENDER, everyone: true };
const TO = "seoyeon@partner.example";

describe("who a web reply goes to", () => {
  it("is the sender alone unless Reply all is chosen, whatever was filled in before", () => {
    expect(extraRecipients(OFFER, undefined)).toEqual({});
    expect(extraRecipients(OFFER, { ...TO_SENDER, cc: "a@b.example", bcc: "c@d.example" })).toEqual(
      {},
    );
  });

  it("is everyone still ticked, plus the typed Cc and Bcc", () => {
    const choice = {
      ...ALL,
      leftOut: ["min@partner.example"],
      cc: "a@b.example, c@d.example",
      bcc: "boss@office.example",
    };
    expect(extraRecipients(OFFER, choice)).toEqual({
      cc: ["jun@office.example", "a@b.example", "c@d.example"],
      bcc: ["boss@office.example"],
    });
  });

  it("counts each mailbox once", () => {
    const extra = extraRecipients(OFFER, { ...ALL, cc: "MIN@partner.example", bcc: TO });
    expect(reachedCount(TO, extra)).toBe(3);
  });

  it("names a mistyped address and stops at the server's limit", () => {
    const typed = (cc: string) => recipientsProblem(TO, extraRecipients(OFFER, { ...ALL, cc }));
    expect(typed("")).toBeNull();
    expect(typed("jun@office")).toEqual({ kind: "address", address: "jun@office" });
    const crowd = (n: number) => Array.from({ length: n }, (_, i) => `p${i}@c.example`).join(" ");
    expect(typed(crowd(17))).toBeNull();
    expect(typed(crowd(18))).toEqual({ kind: "tooMany" });
    expect(MAX_REPLY_RECIPIENTS).toBe(MAX_RECIPIENTS);
  });
});
