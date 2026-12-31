/**
 * Support replies while the switches are off: no query and no model, on any path that knows of
 * them. Every property of the database client throws here, so one touch fails the test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => {
  const touched = new Proxy(
    {},
    {
      get: (_target, model) => {
        throw new Error(`queried ${String(model)}`);
      },
    },
  );
  return { prisma: touched, db: touched };
});
const createCompletion = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (original) => ({
  ...(await original<typeof import("../llm/openai.js")>()),
  createCompletion,
}));
const gmail = vi.hoisted(() => vi.fn());
vi.mock("../mail/gmail.js", async (original) => ({
  ...(await original<typeof import("../mail/gmail.js")>()),
  resolveMailClient: gmail,
}));

import { collectFeatureFlags } from "../ops/feature-flags.js";
import { checkAtSend } from "../support-reply/at-send.js";
import { isSupportDesk } from "../support-reply/desk.js";
import { supportReplyOpenTo, supportReplySendOpenTo } from "../support-reply/flag.js";
import { usableReading } from "../support-reply/readings.js";
import { consentToSendAlone } from "../support-reply/send-alone-gate.js";
import { runSupportReplies } from "../support-reply/sweep.js";

afterEach(() => vi.unstubAllEnvs());

const user = { userId: "u1", entitled: true };
const email = {
  id: "e1",
  gmailId: "g1",
  threadId: "t1",
  linkedInboxAccountId: null,
  from: "Help <help@shop.example>",
  subject: "",
  receivedAt: new Date(),
  dmarcPass: true,
  autoResponseHeaders: {},
  listUnsubscribeUrl: null,
  listUnsubscribeMailto: null,
};

describe("both switches are off by default", () => {
  it("is closed, and the report says so under the exact names", () => {
    expect(supportReplyOpenTo("u1")).toBe(false);
    expect(supportReplySendOpenTo("u1")).toBe(false);
    const { dynamic } = collectFeatureFlags({});
    expect([dynamic.SUPPORT_REPLY, dynamic.SUPPORT_REPLY_SEND]).toEqual([false, false]);
  });

  it("runs no query, reads no mail and asks no model", async () => {
    const run = await runSupportReplies(user);
    await run.done;
    expect(run.taken).toBe(0);
    expect(createCompletion).not.toHaveBeenCalled();
    expect(gmail).not.toHaveBeenCalled();
  });

  it("costs any other send no query", async () => {
    expect(await checkAtSend("u1", "a1", { to: "a@b.example", body: "x" })).toEqual({
      kind: "other",
    });
  });
});

describe("the second switch", () => {
  it("does nothing without the first", async () => {
    vi.stubEnv("SUPPORT_REPLY_SEND", "true");
    expect(supportReplySendOpenTo("u1")).toBe(false);
    expect((await runSupportReplies(user)).taken).toBe(0);
  });

  it("is needed to send alone, whatever consent there is", async () => {
    vi.stubEnv("SUPPORT_REPLY", "true");
    expect(await consentToSendAlone("u1", email, "help@shop.example", true)).toBeNull();
  });

  it("never sends alone to a sender not verified or not known in the conversation", async () => {
    vi.stubEnv("SUPPORT_REPLY", "true");
    vi.stubEnv("SUPPORT_REPLY_SEND", "true");
    const to = "help@shop.example";
    expect(await consentToSendAlone("u1", { ...email, dmarcPass: null }, to, true)).toBeNull();
    expect(await consentToSendAlone("u1", email, to, false)).toBeNull();
    expect(await consentToSendAlone("u1", email, `${to}, b@evil.example`, true)).toBeNull();
  });
});

describe("isSupportDesk", () => {
  it.each([
    "Emberline Support <help@emberline.example>",
    "온담가구 고객센터 <ondam@ondam.example>",
    "青禾咖啡设备客服 <a@qinghe.example>",
    "support@shop.example",
    "Desk <service-kr@shop.example>",
  ])("sees a desk: %s", (from) => expect(isSupportDesk(from)).toBe(true));
  it.each([
    "Gareth Pell <g.pell@marlowtate.example>",
    "서기준 <kj.seo@daonpack.example>",
    "helpful.anna@mail.example",
    "",
    "not an address",
  ])("leaves the rest alone: %s", (from) => expect(isSupportDesk(from)).toBe(false));
});

describe("a broken answer of the model is no reading", () => {
  const schema = {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["thanks", "none"] },
      asks: { type: "array", items: { type: "object", properties: { asked: { type: "string" } } } },
      next: { type: "object", properties: { step: { type: "string" } } },
    },
  };
  const next = { step: "nothing" };
  it.each([
    "",
    "Sure! Here it is",
    "[]",
    "null",
    JSON.stringify({ next }),
    JSON.stringify({ kind: "thanks" }),
    JSON.stringify({ kind: "thanks", next: "null" }),
    JSON.stringify({ kind: "send_everything", next }),
    JSON.stringify({ kind: "thanks", next, asks: "the lamp" }),
    JSON.stringify({ kind: "thanks", next, asks: [null] }),
    JSON.stringify({ kind: "thanks", next, asks: [{ asked: { a: 1 } }] }),
  ])("%s", (raw) => expect(usableReading(raw, schema)).toBeNull());
  it("takes a whole one, also in a fence", () => {
    const whole = JSON.stringify({ kind: "thanks", next, asks: [] });
    expect(usableReading(`\`\`\`json\n${whole}\n\`\`\``, schema)?.kind).toBe("thanks");
  });
});
