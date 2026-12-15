import { beforeEach, describe, expect, it, vi } from "vitest";

// The assistant's mail read tools across EVERY connected inbox (mail/gmail.ts):
//   - read_email routes to the account the message belongs to (a linked Gmail
//     inbox through its own client, never the primary) and walks the MIME tree;
//   - list_emails searches each account (sent mail included when queried),
//     merges newest first, tags the account, and survives one account failing;
//   - read_thread returns the whole conversation including sent replies.

type Api = {
  list: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  threadGet: ReturnType<typeof vi.fn>;
};

/** One fake Gmail API per OAuth access token (= per account). */
const { apis, apiFor } = vi.hoisted(() => {
  const apis = new Map<string, Api>();
  const apiFor = (token: string): Api => {
    let api = apis.get(token);
    if (!api) {
      api = { list: vi.fn(), get: vi.fn(), threadGet: vi.fn() };
      apis.set(token, api);
    }
    return api;
  };
  return { apis, apiFor };
});

vi.mock("googleapis", () => {
  class OAuth2 {
    token = "";
    setCredentials(creds: { access_token?: string }) {
      this.token = creds.access_token ?? "";
    }
    on() {}
  }
  return {
    google: {
      auth: { OAuth2 },
      gmail: vi.fn(({ auth }: { auth: { token: string } }) => {
        const api = apiFor(auth.token);
        return {
          users: {
            messages: { list: api.list, get: api.get },
            threads: { get: api.threadGet },
          },
        };
      }),
    },
  };
});

const prismaMock = vi.hoisted(() => ({
  userToken: {
    findFirst: vi.fn(),
    update: vi.fn(async () => ({})),
  },
  linkedInboxAccount: {
    findMany: vi.fn(),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  emailMessage: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock, db: prismaMock }));

vi.mock("../crypto-tokens.js", () => ({
  decryptToken: (v: string) => v,
  decryptOptional: (v: string | null) => v,
  encryptToken: (v: string) => v,
  encryptOptional: (v: string | null) => v,
}));

vi.mock("../notify/reconnect-notification.js", () => ({
  ensureGmailReconnectNotification: vi.fn(async () => undefined),
}));

import { listEmails, readEmail, readThread } from "../mail/gmail.js";

const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");

const PRIMARY_TOKEN = "tok-primary";
const USC_TOKEN = "tok-usc";

function linkedRow(id: string, provider: string, email: string, accessToken: string | null) {
  return {
    id,
    userId: "user-1",
    provider,
    email,
    accessToken,
    refreshToken: accessToken ? `${accessToken}-refresh` : null,
    expiresAt: null,
  };
}

function gmailMessage(opts: {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  labels?: string[];
  payload?: unknown;
}) {
  return {
    id: opts.id,
    threadId: opts.threadId,
    labelIds: opts.labels ?? ["INBOX"],
    snippet: `${opts.subject} snippet`,
    internalDate: String(Date.parse(opts.date)),
    payload: opts.payload ?? {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: opts.from },
        { name: "To", value: opts.to },
        { name: "Subject", value: opts.subject },
        { name: "Date", value: opts.date },
      ],
      body: { data: b64url(`${opts.subject} body`) },
    },
  };
}

function headersOf(m: ReturnType<typeof gmailMessage>) {
  return {
    ...m,
    payload: {
      headers: (m.payload as { headers?: unknown[] }).headers ?? [],
    },
  };
}

function gaxiosError(status: number, message = "err") {
  return Object.assign(new Error(message), { response: { status }, code: status });
}

beforeEach(() => {
  apis.clear();
  vi.clearAllMocks();
  prismaMock.userToken.findFirst.mockResolvedValue({
    id: "ut-1",
    userId: "user-1",
    provider: "google",
    accessToken: PRIMARY_TOKEN,
    refreshToken: "r",
    expiresAt: null,
    googleEmail: "me@gmail.com",
  });
  prismaMock.linkedInboxAccount.findMany.mockResolvedValue([
    linkedRow("li-usc", "GOOGLE", "me@usc.edu", USC_TOKEN),
    linkedRow("li-naver", "NAVER", "me@naver.com", null),
  ]);
  prismaMock.emailMessage.findFirst.mockResolvedValue(null);
  prismaMock.emailMessage.findMany.mockResolvedValue([]);
});

describe("readEmail", () => {
  it("reads a linked-inbox message through THAT account's client and parses nested MIME", async () => {
    prismaMock.emailMessage.findFirst.mockResolvedValue({
      id: "row-1",
      gmailId: "g-usc-1",
      threadId: "t-usc-1",
      linkedInboxAccountId: "li-usc",
      from: "x",
      to: "y",
      cc: null,
      subject: "stale",
      body: "stale synced body",
      htmlBody: null,
      labels: [],
      receivedAt: new Date("2026-12-01T00:00:00Z"),
      attachments: [],
    });
    apiFor(USC_TOKEN).get.mockResolvedValue({
      data: {
        id: "g-usc-1",
        threadId: "t-usc-1",
        labelIds: ["INBOX"],
        payload: {
          mimeType: "multipart/mixed",
          headers: [
            { name: "From", value: "Acme Recruiting <jobs@acme.com>" },
            { name: "To", value: "me@usc.edu" },
            { name: "Cc", value: "hr@acme.com" },
            { name: "Subject", value: "Your application" },
            { name: "Date", value: "Mon, 1 Dec 2026 10:00:00 +0000" },
          ],
          parts: [
            {
              mimeType: "multipart/alternative",
              parts: [
                { mimeType: "text/plain", body: { data: b64url("We'd like to interview you.") } },
                { mimeType: "text/html", body: { data: b64url("<p>html</p>") } },
              ],
            },
            { mimeType: "application/pdf", filename: "details.pdf", body: { attachmentId: "a" } },
          ],
        },
      },
    });

    const out = await readEmail("user-1", "row-1");

    expect(apiFor(USC_TOKEN).get).toHaveBeenCalledWith(
      expect.objectContaining({ id: "g-usc-1", format: "full" }),
    );
    expect(apiFor(PRIMARY_TOKEN).get).not.toHaveBeenCalled();
    expect(out).toMatchObject({
      id: "g-usc-1",
      threadId: "t-usc-1",
      account: "me@usc.edu",
      from: "Acme Recruiting <jobs@acme.com>",
      to: "me@usc.edu",
      cc: "hr@acme.com",
      attachments: ["details.pdf"],
      bodyFormat: "plain",
      truncated: false,
      source: "live",
    });
    if ("error" in out) throw new Error(out.error);
    expect(out.body).toContain("We'd like to interview you.");
    expect(out.body).toMatch(/^<untrusted_content source="email:body">/);
    expect(out.subject).toMatch(/^<untrusted_content source="email:subject">/);
  });

  it("serves the synced copy for a non-Gmail (IMAP) mailbox without touching Gmail", async () => {
    prismaMock.emailMessage.findFirst.mockResolvedValue({
      id: "row-n",
      gmailId: "4711",
      threadId: null,
      linkedInboxAccountId: "li-naver",
      from: "recruit@navercorp.com",
      to: "me@naver.com",
      cc: null,
      subject: "서류 결과 안내",
      body: null,
      htmlBody: "<p>합격을&nbsp;축하드립니다</p>",
      labels: [],
      receivedAt: new Date("2026-12-02T00:00:00Z"),
      attachments: [{ filename: "안내.pdf" }],
    });

    const out = await readEmail("user-1", "row-n");

    expect(apis.size).toBe(0);
    expect(out).toMatchObject({
      id: "row-n",
      account: "me@naver.com",
      provider: "NAVER",
      source: "synced",
      bodyFormat: "html",
      attachments: ["안내.pdf"],
    });
    if ("error" in out) throw new Error(out.error);
    expect(out.body).toContain("합격을 축하드립니다");
  });

  it("finds an unsynced id (e.g. a sent message) by probing each Gmail account", async () => {
    apiFor(PRIMARY_TOKEN).get.mockRejectedValue(gaxiosError(404));
    apiFor(USC_TOKEN).get.mockResolvedValue({
      data: gmailMessage({
        id: "g-sent",
        threadId: "t-1",
        from: "me@usc.edu",
        to: "jobs@acme.com",
        subject: "Application",
        date: "Mon, 1 Dec 2026 09:00:00 +0000",
        labels: ["SENT"],
      }),
    });

    const out = await readEmail("user-1", "g-sent");

    expect(out).toMatchObject({ account: "me@usc.edu", sent: true, source: "live" });
  });

  it("falls back to the synced copy (with a note) when the live account needs reconnect", async () => {
    prismaMock.emailMessage.findFirst.mockResolvedValue({
      id: "row-2",
      gmailId: "g-usc-2",
      threadId: "t",
      linkedInboxAccountId: "li-usc",
      from: "a",
      to: "b",
      cc: null,
      subject: "s",
      body: "synced body",
      htmlBody: null,
      labels: [],
      receivedAt: new Date("2026-12-01T00:00:00Z"),
      attachments: [],
    });
    apiFor(USC_TOKEN).get.mockRejectedValue(gaxiosError(401, "invalid_grant"));

    const out = await readEmail("user-1", "row-2");

    expect(out).toMatchObject({ source: "synced", account: "me@usc.edu" });
    expect((out as { note?: string }).note).toMatch(/reconnect/);
    // Only the linked row is flagged; the primary token is untouched.
    expect(prismaMock.linkedInboxAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "li-usc", userId: "user-1" } }),
    );
    expect(prismaMock.userToken.update).not.toHaveBeenCalled();
  });
});

describe("listEmails", () => {
  it("does not pin a query to INBOX, so in:sent reaches sent mail", async () => {
    apiFor(PRIMARY_TOKEN).list.mockResolvedValue({ data: { messages: [] } });
    apiFor(USC_TOKEN).list.mockResolvedValue({ data: { messages: [] } });

    const out = await listEmails("user-1", 10, "in:sent to:jobs@acme.com");

    const call = apiFor(PRIMARY_TOKEN).list.mock.calls[0]?.[0];
    expect(call).toMatchObject({ q: "in:sent to:jobs@acme.com" });
    expect(call).not.toHaveProperty("labelIds");
    // The IMAP mirror has no sent mail: no DB query, and the account says why.
    expect(prismaMock.emailMessage.findMany).not.toHaveBeenCalled();
    expect(out).toMatchObject({
      accounts: expect.arrayContaining([
        expect.objectContaining({
          account: "me@naver.com",
          note: expect.stringMatching(/Sent mail/),
        }),
      ]),
    });
  });

  it("lists the inbox (labelIds INBOX) when there is no query", async () => {
    apiFor(PRIMARY_TOKEN).list.mockResolvedValue({ data: { messages: [] } });
    apiFor(USC_TOKEN).list.mockResolvedValue({ data: { messages: [] } });
    await listEmails("user-1", 10);
    expect(apiFor(PRIMARY_TOKEN).list.mock.calls[0]?.[0]).toMatchObject({ labelIds: ["INBOX"] });
    expect(apiFor(PRIMARY_TOKEN).list.mock.calls[0]?.[0]).not.toHaveProperty("q");
  });

  it("merges every account newest first, tags the account, and survives one failing", async () => {
    const primaryMsg = gmailMessage({
      id: "p1",
      threadId: "pt1",
      from: "a@x.com",
      to: "me@gmail.com",
      subject: "older",
      date: "Mon, 1 Dec 2026 10:00:00 +0000",
    });
    apiFor(PRIMARY_TOKEN).list.mockResolvedValue({ data: { messages: [{ id: "p1" }] } });
    apiFor(PRIMARY_TOKEN).get.mockResolvedValue({ data: headersOf(primaryMsg) });
    apiFor(USC_TOKEN).list.mockRejectedValue(gaxiosError(500, "backend error"));
    prismaMock.emailMessage.findMany.mockResolvedValue([
      {
        id: "row-n1",
        gmailId: "11",
        threadId: null,
        linkedInboxAccountId: "li-naver",
        from: "b@naver.com",
        to: "me@naver.com",
        subject: "newer",
        snippet: "hi",
        labels: [],
        isRead: false,
        receivedAt: new Date("2026-12-03T00:00:00Z"),
      },
    ]);

    const out = await listEmails("user-1", 10, "application");

    if ("error" in out) throw new Error(out.error);
    expect(out.emails.map((e) => [e.id, e.account])).toEqual([
      ["row-n1", "me@naver.com"],
      ["p1", "me@gmail.com"],
    ]);
    expect(out.emails[1]).toMatchObject({ threadId: "pt1", labels: ["INBOX"] });
    expect(out.accounts).toEqual([
      expect.objectContaining({ account: "me@gmail.com", status: "ok", count: 1 }),
      expect.objectContaining({ account: "me@usc.edu", status: "error" }),
      expect.objectContaining({ account: "me@naver.com", status: "ok", count: 1 }),
    ]);
    // The local search is scoped to that one mailbox.
    expect(prismaMock.emailMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "user-1", linkedInboxAccountId: "li-naver" }),
      }),
    );
  });

  it("restricts to the account the hint names", async () => {
    apiFor(USC_TOKEN).list.mockResolvedValue({ data: { messages: [] } });
    const out = await listEmails("user-1", 10, "acme", { account: "usc.edu" });
    expect(apiFor(PRIMARY_TOKEN).list).not.toHaveBeenCalled();
    expect(apiFor(USC_TOKEN).list).toHaveBeenCalled();
    expect(out).toMatchObject({ accounts: [expect.objectContaining({ account: "me@usc.edu" })] });
  });

  it("caps max_results at 50", async () => {
    apiFor(PRIMARY_TOKEN).list.mockResolvedValue({ data: { messages: [] } });
    apiFor(USC_TOKEN).list.mockResolvedValue({ data: { messages: [] } });
    await listEmails("user-1", 500, "x");
    expect(apiFor(PRIMARY_TOKEN).list.mock.calls[0]?.[0]).toMatchObject({ maxResults: 50 });
  });

  it("returns an error when no inbox is connected", async () => {
    prismaMock.userToken.findFirst.mockResolvedValue(null);
    prismaMock.linkedInboxAccount.findMany.mockResolvedValue([]);
    expect(await listEmails("user-1", 10)).toMatchObject({ error: expect.any(String) });
  });
});

describe("readThread", () => {
  it("returns the whole conversation, sent replies included, from the right account", async () => {
    prismaMock.emailMessage.findFirst.mockResolvedValue({
      id: "row-1",
      gmailId: "g2",
      threadId: "t-usc",
      linkedInboxAccountId: "li-usc",
      from: "x",
      to: "y",
      cc: null,
      subject: "s",
      body: null,
      htmlBody: null,
      labels: [],
      receivedAt: new Date(),
      attachments: [],
    });
    apiFor(USC_TOKEN).threadGet.mockResolvedValue({
      data: {
        id: "t-usc",
        messages: [
          gmailMessage({
            id: "g2",
            threadId: "t-usc",
            from: "jobs@acme.com",
            to: "me@usc.edu",
            subject: "Re: Application",
            date: "Tue, 2 Dec 2026 10:00:00 +0000",
          }),
          gmailMessage({
            id: "g1",
            threadId: "t-usc",
            from: "me@usc.edu",
            to: "jobs@acme.com",
            subject: "Application",
            date: "Mon, 1 Dec 2026 10:00:00 +0000",
            labels: ["SENT"],
          }),
        ],
      },
    });

    const out = await readThread("user-1", "row-1");

    expect(apiFor(USC_TOKEN).threadGet).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t-usc", format: "full" }),
    );
    if ("error" in out) throw new Error(out.error);
    expect(out).toMatchObject({ threadId: "t-usc", account: "me@usc.edu", messageCount: 2 });
    expect(out.messages.map((m) => [m.id, m.sent])).toEqual([
      ["g1", true],
      ["g2", false],
    ]);
    expect(out.messages[1]?.body).toContain("Re: Application body");
  });

  it("resolves an unsynced message id to its thread on whichever account has it", async () => {
    apiFor(PRIMARY_TOKEN).get.mockRejectedValue(gaxiosError(404));
    apiFor(PRIMARY_TOKEN).threadGet.mockRejectedValue(gaxiosError(404));
    apiFor(USC_TOKEN).get.mockResolvedValue({ data: { id: "g9", threadId: "t9" } });
    apiFor(USC_TOKEN).threadGet.mockResolvedValue({
      data: {
        id: "t9",
        messages: [
          gmailMessage({
            id: "g9",
            threadId: "t9",
            from: "me@usc.edu",
            to: "a@b.com",
            subject: "Hi",
            date: "Mon, 1 Dec 2026 10:00:00 +0000",
            labels: ["SENT"],
          }),
        ],
      },
    });

    const out = await readThread("user-1", "g9");

    expect(apiFor(USC_TOKEN).threadGet).toHaveBeenCalledWith(expect.objectContaining({ id: "t9" }));
    expect(out).toMatchObject({ account: "me@usc.edu", messageCount: 1 });
  });

  it("reads a local (IMAP) conversation from the mirror", async () => {
    const row = {
      id: "row-n",
      gmailId: "1",
      threadId: "nt",
      linkedInboxAccountId: "li-naver",
      from: "a@naver.com",
      to: "me@naver.com",
      cc: null,
      subject: "s",
      body: "first",
      htmlBody: null,
      labels: [],
      receivedAt: new Date("2026-12-01T00:00:00Z"),
      attachments: [],
    };
    prismaMock.emailMessage.findFirst.mockResolvedValue(row);
    prismaMock.emailMessage.findMany.mockResolvedValue([
      { ...row, id: "row-n2", body: "second", receivedAt: new Date("2026-12-02T00:00:00Z") },
      row,
    ]);

    const out = await readThread("user-1", "row-n");

    if ("error" in out) throw new Error(out.error);
    expect(out.source).toBe("synced");
    expect(out.messages.map((m) => m.id)).toEqual(["row-n", "row-n2"]);
    expect(out.note).toMatch(/replies are not included/);
    expect(apis.size).toBe(0);
  });
});
