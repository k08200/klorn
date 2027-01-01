import { describe, expect, it } from "vitest";
import {
  isSendLimit,
  maySendOwnMail,
  ownSendRefusal,
  sendRefusalOf,
  sendsOnFree,
} from "../../../web/src/lib/own-send";
import { translations } from "../../../web/src/lib/translate";
import { FREE_OWN_SEND_RECIPIENTS } from "../mail/free-send-count.js";

const full = {
  error: "server words",
  code: "FREE_SEND_LIMIT",
  limit: 50,
  opensAt: "2027-01-01T05:04:12.345Z",
};
const err = (status: number, body: object) => new Error(`API ${status}: ${JSON.stringify(body)}`);

describe("who may send", () => {
  it("is the server's answer", () => {
    expect(maySendOwnMail({ entitled: false, canSendOwnMail: true })).toBe(true);
    expect(maySendOwnMail({ entitled: false, canSendOwnMail: false })).toBe(false);
  });

  it("an older API does not say, so nothing is told beforehand", () => {
    for (const user of [{ entitled: false }, { entitled: true }, {}, null]) {
      expect(maySendOwnMail(user)).toBe(true);
      expect(sendsOnFree(user)).toBe(false);
    }
  });

  it("only a Free user the server lets send sends on Free", () => {
    expect(sendsOnFree({ entitled: false, canSendOwnMail: true })).toBe(true);
    expect(sendsOnFree({ entitled: false, canSendOwnMail: false })).toBe(false);
    expect(sendsOnFree({ entitled: true, canSendOwnMail: true })).toBe(false);
  });
});

describe("ownSendRefusal", () => {
  it.each([
    ["en", "Jan 1, 2:05 PM"],
    ["ko", "1월 1일 오후 2:05"],
    ["zh", "1月1日 14:05"],
  ] as const)("%s: says the limit and the time it opens, never early", (locale, time) => {
    const said = ownSendRefusal(sendRefusalOf(err(429, full)), locale, "Asia/Seoul");
    expect(said?.replace(/\s/g, " ")).toContain(time);
    expect(said).toContain("50");
    expect(said).not.toContain("server words");
    expect(said).not.toMatch(/[{}]/);
  });

  it("leaves the time out when it cannot be told", () => {
    for (const [body, zone] of [
      [{ ...full, opensAt: "soon" }, "UTC"],
      [full, "Not/AZone"],
    ] as const) {
      expect(ownSendRefusal(body, "en", zone)).toMatch(/50 people.*try again later/);
    }
  });

  it("says that nothing went when the count could not be read", () => {
    const body = { error: "x", code: "FREE_SEND_UNAVAILABLE" };
    expect(ownSendRefusal(sendRefusalOf(err(503, body)), "en", "UTC")).toContain("not sent");
  });

  it("only the full day is no fault, so only it has a heading of its own", () => {
    expect(isSendLimit(sendRefusalOf(err(429, full)))).toBe(true);
    for (const body of [{ code: "FREE_SEND_UNAVAILABLE" }, {}])
      expect(isSendLimit(sendRefusalOf(err(503, body)))).toBe(false);
    expect(isSendLimit(null)).toBe(false);
  });

  it("leaves every other answer to the caller", () => {
    for (const other of [err(403, { code: "ENTITLEMENT_REQUIRED" }), err(429, {}), new Error("x")])
      expect(ownSendRefusal(sendRefusalOf(other), "en", "UTC")).toBeNull();
    expect(ownSendRefusal(null, "en", "UTC")).toBeNull();
  });
});

it("the plan page names the limit the server holds", () => {
  for (const words of Object.values(translations)) {
    expect(words["billing.faq.freeVsPro.ownMail"]).toContain(String(FREE_OWN_SEND_RECIPIENTS));
  }
});
