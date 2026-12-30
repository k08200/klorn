import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { isVerificationSubject, parseVerificationCode } from "../mail/verification-code.js";
import { mailPushContent, mailPushPresentation } from "../notify/mail-push-content.js";
import { formatUrgentEmailBody } from "../notify/notification-format.js";

process.env.PUSH_ALLOWED_ORIGINS = "https://app.klorn.ai";

it("hides the code from standard notification text, summaries, quotes, and structured presentation", () => {
  const mail = {
    from: "004219 <login@example.test>",
    subject: "Your verification code is 004219",
    summary: "The code is 004219",
    reason: { text: "004219", quote: "004219", verified: true, quoteIn: "body" as const },
    allowQuote: true,
    language: "en",
  };
  expect(
    JSON.stringify([
      mailPushContent(mail),
      mailPushPresentation({ ...mail, lane: "PUSH" }),
      formatUrgentEmailBody([mail]),
      formatUrgentEmailBody([mail, mail]),
    ]),
  ).not.toContain("004219");
  expect(
    parseVerificationCode("Hotel booking confirmation code", "Confirmation code is 274815"),
  ).toBeNull();
});

const mocks = vi.hoisted(() => ({
  readMail: vi.fn(),
  readRecentMail: vi.fn(),
  readAccounts: vi.fn(),
  checkGate: vi.fn(),
  markBell: vi.fn(),
}));

vi.mock("../mail/email.js", () => ({
  sendVerificationEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthUrl: vi.fn(),
  getLoginAuthUrl: vi.fn(),
  getAuthedClient: vi.fn(),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
}));
vi.mock("../background.js", () => ({
  getNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  clearNotifications: vi.fn(),
}));
vi.mock("../notify/push.js", () => ({
  getVapidPublicKey: vi.fn(),
  sendPushNotification: vi.fn(),
}));
vi.mock("../notify/push-device.js", () => ({ sendDevicePush: vi.fn() }));
vi.mock("../notify/push-delivery.js", () => ({
  recordPushReceipt: vi.fn(),
  getPushDeliveryStats: vi.fn(),
}));
vi.mock("../notify/notification-prefs.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../notify/notification-prefs.js")>()),
  evaluateNotificationGate: mocks.checkGate,
}));
vi.mock("../db.js", () => {
  const prisma = {
    emailMessage: { findFirst: mocks.readMail, findMany: mocks.readRecentMail },
    linkedInboxAccount: { findMany: mocks.readAccounts },
    notification: { updateMany: mocks.markBell },
    user: { findUnique: vi.fn(async () => ({ id: "user-1", plan: "FREE", role: "USER" })) },
    device: {
      findUnique: vi.fn(async () => ({ id: "device-1" })),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});

describe("verification code copy", () => {
  it("recognizes an English verification subject and extracts an explicitly labeled code", () => {
    const subject = "Your account verification code";
    expect(isVerificationSubject(subject)).toBe(true);
    expect(
      parseVerificationCode(subject, "Your verification code is 274815. It expires soon."),
    ).toBe("274815");
  });

  it("recognizes Korean verification mail and preserves leading zeros", () => {
    const subject = "로그인 인증번호";
    expect(isVerificationSubject(subject)).toBe(true);
    expect(parseVerificationCode(subject, "인증번호는 004219입니다.")).toBe("004219");
  });

  it.each([
    ["登录验证码 771205", "您的验证码是 771205，5 分钟内有效。", "771205"],
    ["【云盘】邮箱验证码", "您的验证码为：004219，请勿告诉他人。", "004219"],
    ["您的动态密码", "771205 是您的动态密码，10 分钟内有效。", "771205"],
    ["一次性密码", "一次性密码：【60431】", "60431"],
  ])("reads a Chinese code mail: %s", (subject, body, code) => {
    expect(isVerificationSubject(subject)).toBe(true);
    expect(parseVerificationCode(subject, null, body)).toBe(code);
  });

  it("reads six digits written in two groups, and as one with the plain form", () => {
    const subject = "Your sign-in code";
    expect(parseVerificationCode(subject, "Your code is 402 918. It works for 10 minutes.")).toBe(
      "402918",
    );
    expect(parseVerificationCode(subject, "Your code is 402918.", "402-918")).toBe("402918");
  });

  it.each([
    ["您的订单 771205 已发货", "订单号 771205，预计明天送达。"],
    ["关于验证码安全的提醒", "请勿将验证码告诉他人。客服电话 95588。"],
    ["取件码", "您的取件码是 731846。"],
    ["Your sign-in code", "Call 402 918 5512 if you need help."],
    ["Your sign-in code", "Your code is 402 918 5512."],
  ])("finds no code in: %s / %s", (subject, body) => {
    expect(parseVerificationCode(subject, null, body)).toBeNull();
  });

  it.each([
    ["Your code: 402913", "Use 402913 to sign in. It expires in 5 minutes.", "402913"],
    ["402913 is your Acme code", "It is valid for 10 minutes.", "402913"],
    ["Your Acme code is 402 918", "Enter it to log in.", "402918"],
  ])("reads a code whose subject names no purpose: %s", (subject, body, code) => {
    expect(isVerificationSubject(subject)).toBe(true);
    expect(parseVerificationCode(subject, null, body)).toBe(code);
  });

  it.each([
    ["Your code: 20405", "Take 20% off everything this weekend."],
    ["Your discount code: 20405", "Sign in to use it."],
    ["Your order code is 402913", "It ships in 30 minutes."],
    ["Your code review is ready 2026", "Log in to read it."],
    ["Your code: 402913", "Use 771205 to sign in. It expires in 5 minutes."],
  ])("does not read: %s / %s", (subject, body) => {
    expect(parseVerificationCode(subject, null, body)).toBeNull();
  });

  it("keeps a Chinese code out of notification text", () => {
    const mail = {
      from: "云盘 <login@example.test>",
      subject: "登录验证码 771205",
      language: "zh",
    };
    expect(
      JSON.stringify([mailPushContent(mail as never), formatUrgentEmailBody([mail])]),
    ).not.toContain("771205");
  });

  it("does not mistake an order number in ordinary mail for a verification code", () => {
    const subject = "Your order confirmation";
    expect(isVerificationSubject(subject)).toBe(false);
    expect(parseVerificationCode(subject, "Your order number is 274815.")).toBeNull();
  });

  it("does not expose a bare invoice number from the signature of a code email", () => {
    expect(
      parseVerificationCode("Your verification code", "Need help? Reference 274815."),
    ).toBeNull();
  });

  it("refuses ambiguous mail with two different candidate codes", () => {
    expect(
      parseVerificationCode(
        "Your verification code",
        "Your verification code is 274815. Your verification code is 381902.",
      ),
    ).toBeNull();
  });
});

const path = "/api/notifications/desktop-verification-codes";
const userId = "user-1";
const id = "11111111-2222-4333-8444-555555555555";
const fixtureCode = "274815";
const codeURL = `${path}/${id}`;
const headers = {
  authorization: `Bearer ${signToken({ userId, email: "fixture@example.test" })}`,
};

function message(receivedAt: Date) {
  return {
    id,
    userId,
    gmailId: "19b3456c78abdf",
    linkedInboxAccountId: null,
    isRead: false,
    labels: ["INBOX", "UNREAD"],
    subject: "Your verification code",
    snippet: `Your verification code is ${fixtureCode}.`,
    body: null,
    receivedAt,
    createdAt: receivedAt,
  };
}

interface MailQuery {
  where: {
    userId?: string;
    id?: string;
    receivedAt?: { gt?: Date; gte?: Date };
    OR?: Array<{ linkedInboxAccountId: null | { in: string[] } }>;
    labels?: { has: string };
    NOT?: { labels: { hasSome: string[] } };
  };
}

type FixtureMail = Omit<ReturnType<typeof message>, "linkedInboxAccountId"> & {
  linkedInboxAccountId: string | null;
};

function matchingMail({ where }: MailQuery, row: FixtureMail) {
  if (where.userId !== row.userId || (where.id !== undefined && where.id !== row.id)) return null;
  if (where.receivedAt?.gt && row.receivedAt <= where.receivedAt.gt) return null;
  if (where.receivedAt?.gte && row.receivedAt < where.receivedAt.gte) return null;
  if (where.labels && !row.labels.includes(where.labels.has)) return null;
  if (where.NOT?.labels.hasSome.some((label) => row.labels.includes(label))) return null;
  const account = row.linkedInboxAccountId;
  if (
    where.OR &&
    !where.OR.some(({ linkedInboxAccountId }) =>
      linkedInboxAccountId === null
        ? account === null
        : account !== null && linkedInboxAccountId.in.includes(account),
    )
  )
    return null;
  return row;
}

describe("authenticated desktop code routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.checkGate.mockResolvedValue({ allowed: true });
    mocks.readAccounts.mockResolvedValue([]);
    mocks.markBell.mockResolvedValue({ count: 1 });
    const row = message(new Date());
    mocks.readMail.mockImplementation(async (query: MailQuery) => matchingMail(query, row));
    mocks.readRecentMail.mockImplementation(async (query: MailQuery) =>
      matchingMail(query, row) ? [row] : [],
    );
    const { notificationRoutes } = await import("../routes/notifications.js");
    app = Fastify();
    await app.register(notificationRoutes, { prefix: "/api/notifications" });
  });

  afterEach(async () => {
    await app?.close();
  });

  it("sends only opaque identity and expiry to notification discovery", async () => {
    const response = await app.inject({ method: "GET", url: path, headers });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(fixtureCode);
    expect(response.json()).toEqual({ items: [{ id, expiresAt: expect.any(String) }] });
    expect(mocks.checkGate).toHaveBeenCalledWith(userId, "email_urgent", expect.any(Date));
    expect(mocks.readRecentMail).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId, isRead: false }) }),
    );
  });

  it("discovery respects quiet hours and does not read the user's mail", async () => {
    mocks.checkGate.mockResolvedValueOnce({ allowed: false, reason: "quiet_hours" });
    const response = await app.inject({ method: "GET", url: path, headers });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: [] });
    expect(mocks.readRecentMail).not.toHaveBeenCalled();
  });

  it("returns the code only on the authenticated copy request and forbids caching", async () => {
    const response = await app.inject({ method: "POST", url: codeURL, headers });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ code: fixtureCode, expiresAt: expect.any(String) });
    expect(mocks.markBell).toHaveBeenCalledTimes(1);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(mocks.readMail).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id, userId }) }),
    );
  });

  it("still answers nine minutes after the mail arrived", async () => {
    const recent = message(new Date(Date.now() - 9 * 60_000));
    mocks.readMail.mockImplementation(async (query: MailQuery) => matchingMail(query, recent));
    const response = await app.inject({ method: "POST", url: codeURL, headers });
    expect(response.json().code).toBe(fixtureCode);
  });

  it("does not reveal a code older than ten minutes", async () => {
    const old = message(new Date(Date.now() - 601_000));
    mocks.readMail.mockImplementation(async (query: MailQuery) => matchingMail(query, old));
    const response = await app.inject({ method: "POST", url: codeURL, headers });
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain(fixtureCode);
  });

  it.each([
    "linked-gmail-1",
    "outlook-1",
    "imap-1",
  ])("reads an inbox message of any of the caller's mailboxes (%s), never spam or trash", async (linkedInboxAccountId) => {
    const linked = { ...message(new Date()), linkedInboxAccountId };
    mocks.readMail.mockImplementation(async (query: MailQuery) => matchingMail(query, linked));
    const allowed = await app.inject({ method: "POST", url: codeURL, headers });
    expect(allowed.json().code).toBe(fixtureCode);

    for (const label of ["SPAM", "TRASH"]) {
      const gone = { ...linked, labels: [...linked.labels, label] };
      mocks.readMail.mockImplementation(async (query: MailQuery) => matchingMail(query, gone));
      const blocked = await app.inject({ method: "POST", url: codeURL, headers });
      expect(blocked.statusCode).toBe(404);
      expect(blocked.body).not.toContain(fixtureCode);
    }
  });

  it("does not reveal an unauthenticated or foreign message", async () => {
    const discovery = await app.inject({ method: "GET", url: path });
    expect(discovery.statusCode).toBe(401);
    expect(mocks.readRecentMail).not.toHaveBeenCalled();
    const unauthorized = await app.inject({ method: "POST", url: codeURL });
    expect(unauthorized.statusCode).toBe(401);
    expect(mocks.readMail).not.toHaveBeenCalled();
    const otherUser = signToken({ userId: "user-2", email: "other@example.test" });
    const foreign = await app.inject({
      method: "POST",
      url: codeURL,
      headers: { authorization: `Bearer ${otherUser}` },
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).not.toContain(fixtureCode);
  });

  describe("Enter (CODE_ENTER)", () => {
    const enterURL = `${codeURL}/enter`;
    const mismatchURL = `${path}/enter-mismatch`;

    beforeEach(() => {
      process.env.CODE_ENTER = "true";
      const row = {
        ...message(new Date()),
        from: "Example <no-reply@mail.example.co.kr>",
        dmarcPass: true,
      };
      mocks.readMail.mockImplementation(async (query: MailQuery) => matchingMail(query, row));
      mocks.readRecentMail.mockResolvedValue([]);
    });

    afterEach(() => {
      delete process.env.CODE_ENTER;
      delete process.env.CODE_ENTER_MAC;
      delete process.env.ROLLOUT_COHORT_USER_IDS;
    });

    describe("each app on its own", () => {
      const sites = async (query = "") =>
        (await app.inject({ method: "GET", url: `${enterURL}${query}`, headers })).statusCode;
      const code = async (query = "") =>
        (await app.inject({ method: "POST", url: `${codeURL}${query}`, headers })).statusCode;

      it.each([
        undefined,
        "false",
        "off",
      ])("the Mac's own flag %s keeps it closed there", async (mac) => {
        if (mac !== undefined) process.env.CODE_ENTER_MAC = mac;
        expect(await sites("?app=mac")).toBe(404);
        expect(await code("?for=enter&app=mac")).toBe(404);
        // Windows names nothing, and copying is open to both.
        expect([await sites(), await code(), await code("?app=mac")]).toEqual([200, 200, 200]);
      });

      it("opens the Mac with both flags, not with its own alone", async () => {
        process.env.CODE_ENTER_MAC = "true";
        expect([await sites("?app=mac"), await code("?for=enter&app=mac")]).toEqual([200, 200]);
        process.env.CODE_ENTER = "false";
        expect([await sites("?app=mac"), await code("?for=enter&app=mac")]).toEqual([404, 404]);
        expect([await sites(), await code("?for=enter")]).toEqual([404, 404]);
        expect(await code()).toBe(200);
      });

      it("opens the Mac to the cohort only", async () => {
        process.env.CODE_ENTER_MAC = "cohort";
        process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
        expect([await sites("?app=mac"), await code("?for=enter&app=mac")]).toEqual([404, 404]);
        expect(await sites()).toBe(200);
        process.env.ROLLOUT_COHORT_USER_IDS = userId;
        expect([await sites("?app=mac"), await code("?for=enter&app=mac")]).toEqual([200, 200]);
      });

      it.each(["linux", "MAC", "", "mac&app=mac"])("refuses the unknown name %j", async (name) => {
        process.env.CODE_ENTER_MAC = "true";
        expect(await sites(`?app=${name}`)).toBe(404);
        expect(await code(`?for=enter&app=${name}`)).toBe(404);
      });

      it("refuses an unknown purpose, and a refusal reads no mail and marks nothing", async () => {
        expect(await code("?for=other")).toBe(404);
        expect(await code("?for=enter&app=mac")).toBe(404);
        expect(mocks.readMail).not.toHaveBeenCalled();
        expect(mocks.markBell).not.toHaveBeenCalled();
      });
    });

    describe("in the list of codes", () => {
      const list = async (query = "") => {
        const response = await app.inject({ method: "GET", url: `${path}${query}`, headers });
        expect(response.statusCode).toBe(200);
        expect(response.body).not.toContain(fixtureCode);
        return response.json().items;
      };
      const unmarked = [{ id, expiresAt: expect.any(String) }];
      const marked = [{ ...unmarked[0], enter: true }];

      beforeEach(() => {
        process.env.CODE_ENTER_MAC = "true";
        // The list, then the search for a newer code of the same sender.
        mocks.readRecentMail.mockReset();
        mocks.readRecentMail.mockResolvedValueOnce([message(new Date())]).mockResolvedValue([]);
      });

      it("marks a code for the app that names itself", async () => {
        expect(await list("?app=mac")).toEqual(marked);
        expect(mocks.markBell).not.toHaveBeenCalled();
      });

      it.each([
        ["no name, as released apps send", "", {}],
        ["an unknown name", "?app=linux", {}],
        ["the main flag closed", "?app=mac", { CODE_ENTER: "false" }],
        ["the Mac's own flag closed", "?app=mac", { CODE_ENTER_MAC: "false" }],
        ["a user outside the cohort", "?app=mac", { CODE_ENTER_MAC: "cohort" }],
      ])("answers as before with %s, without another lookup", async (_name, query, env) => {
        Object.assign(process.env, env);
        expect(await list(query)).toEqual(unmarked);
        expect(mocks.readMail).not.toHaveBeenCalled();
        expect(mocks.readRecentMail).toHaveBeenCalledTimes(1);
      });

      it("keeps the code without the mark when it may not be entered or the lookup fails", async () => {
        mocks.readMail.mockResolvedValueOnce(null);
        expect(await list("?app=mac")).toEqual(unmarked);
        mocks.readRecentMail.mockResolvedValueOnce([message(new Date())]);
        mocks.readMail.mockRejectedValueOnce(new Error("database"));
        expect(await list("?app=mac")).toEqual(unmarked);
      });
    });

    it("answers the sender's site, never the code, and marks nothing read", async () => {
      const response = await app.inject({ method: "GET", url: enterURL, headers });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        sender: "example.co.kr",
        hosts: [],
      });
      expect(response.body).not.toContain(fixtureCode);
      expect(response.headers["cache-control"]).toContain("no-store");
      expect(mocks.markBell).not.toHaveBeenCalled();
    });

    it("is the default 404 while closed, session or not", async () => {
      for (const value of [undefined, "false"]) {
        if (value === undefined) delete process.env.CODE_ENTER;
        else process.env.CODE_ENTER = value;
        for (const request of [
          { method: "GET", url: enterURL } as const,
          { method: "GET", url: enterURL, headers } as const,
          { method: "POST", url: mismatchURL, headers } as const,
        ]) {
          const response = await app.inject(request);
          expect(response.statusCode).toBe(404);
          expect(response.json().message).toBe(`Route ${request.method}:${request.url} not found`);
        }
      }
      expect(mocks.readMail).not.toHaveBeenCalled();
      // Copy code does not depend on the flag.
      expect((await app.inject({ method: "POST", url: codeURL, headers })).statusCode).toBe(200);
    });

    it("cohort opens it to its members only", async () => {
      process.env.CODE_ENTER = "cohort";
      process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
      const ask = () => app.inject({ method: "GET", url: enterURL, headers });
      expect((await ask()).statusCode).toBe(404);
      process.env.ROLLOUT_COHORT_USER_IDS = `someone-else,${userId}`;
      expect((await ask()).statusCode).toBe(200);
    });

    it("needs a session and the caller's own live mail", async () => {
      expect((await app.inject({ method: "GET", url: enterURL })).statusCode).toBe(401);
      expect((await app.inject({ method: "POST", url: mismatchURL })).statusCode).toBe(401);
      expect(mocks.readMail).not.toHaveBeenCalled();
      const otherUser = signToken({ userId: "user-2", email: "other@example.test" });
      const foreign = await app.inject({
        method: "GET",
        url: enterURL,
        headers: { authorization: `Bearer ${otherUser}` },
      });
      expect(foreign.statusCode).toBe(404);
      const old = { ...message(new Date(Date.now() - 601_000)), from: "a@example.com" };
      mocks.readMail.mockImplementation(async (query: MailQuery) => matchingMail(query, old));
      const gone = await app.inject({ method: "GET", url: enterURL, headers });
      expect(gone.statusCode).toBe(404);
    });

    describe("when the same sender sent a newer code", () => {
      type Mail = FixtureMail & { from: string; dmarcPass: boolean | null };
      const at = (ago: number, over: Partial<Mail> = {}): Mail => ({
        ...message(new Date(Date.now() - ago)),
        from: "Example <no-reply@example.com>",
        dmarcPass: true,
        ...over,
      });
      /** The database's part of the lookup, on the fields it asks for. */
      const ask = async (mail: Mail, others: Mail[]) => {
        mocks.readMail.mockImplementation(async (query: MailQuery) => matchingMail(query, mail));
        mocks.readRecentMail.mockImplementation(
          async ({
            where,
          }: {
            where: MailQuery["where"] & {
              receivedAt: { gt: Date; lte: Date };
              linkedInboxAccountId: string | null;
              dmarcPass: boolean;
              from: { contains: string; mode: string };
            };
          }) => {
            expect(where).toHaveProperty("linkedInboxAccountId");
            expect(where.from.mode).toBe("insensitive");
            const wanted = where.from.contains.replace(/\\(.)/g, "$1").toLowerCase();
            return others.filter(
              (row) =>
                matchingMail({ where }, row) !== null &&
                row.receivedAt <= where.receivedAt.lte &&
                row.linkedInboxAccountId === where.linkedInboxAccountId &&
                row.dmarcPass === where.dmarcPass &&
                row.from.toLowerCase().includes(wanted),
            );
          },
        );
        return (await app.inject({ method: "GET", url: enterURL, headers })).statusCode;
      };

      it("retires the older one, for Enter only", async () => {
        const newer = at(1_000, { id: "newer", from: "Another name <No-Reply@example.com>" });
        expect(await ask(at(60_000), [newer])).toBe(404);
        const copy = await app.inject({ method: "POST", url: codeURL, headers });
        expect(copy.statusCode).toBe(200);
        // In a linked mailbox too.
        const linked = { linkedInboxAccountId: "inbox-1" };
        expect(await ask(at(60_000, linked), [{ ...newer, ...linked }])).toBe(404);
      });

      it.each<[string, Partial<Mail>]>([
        ["an older one", { receivedAt: new Date(Date.now() - 120_000) }],
        ["one that failed DMARC", { dmarcPass: false }],
        ["one with no DMARC verdict", { dmarcPass: null }],
        ["another mailbox's", { linkedInboxAccountId: "inbox-1" }],
        ["another address of the domain", { from: "other@example.com" }],
        ["one that only names the address", { from: '"no-reply@example.com" <x@evil.com>' }],
        ["a longer address that ends the same", { from: "xno-reply@example.com" }],
        ["one that left the inbox", { labels: ["TRASH"] }],
        ["one without a code", { subject: "Welcome", snippet: "Thanks for joining." }],
      ])("is not retired by %s", async (_name, over) => {
        expect(await ask(at(60_000), [at(1_000, { id: "newer", ...over })])).toBe(200);
      });

      it("never retires a mail whose own sender is not proven", async () => {
        const newer = at(1_000, { id: "newer" });
        expect(await ask(at(60_000, { dmarcPass: null }), [newer])).toBe(200);
      });
    });

    it("counts a mismatch and keeps nothing an app sends with it", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        const response = await app.inject({
          method: "POST",
          url: mismatchURL,
          headers,
          payload: { page: "evil.example" },
        });
        expect(response.statusCode).toBe(204);
        expect(log.mock.calls).toEqual([
          [expect.stringMatching(/^\[CODE_ENTER\] site mismatches since start: \d+$/)],
        ]);
      } finally {
        log.mockRestore();
      }
    });
  });
});
