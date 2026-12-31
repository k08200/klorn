/**
 * IMAP List-Unsubscribe headers (docs/design/mail-cleanup-actions.md, PR5): with
 * LIST_UNSUBSCRIBE_ALL_PROVIDERS open to the mailbox's user, the poll and the
 * single-UID ingest ask for `list-unsubscribe` and `list-unsubscribe-post` in the
 * same HEADER.FIELDS fetch item and persist the parsed targets into the existing
 * columns. With it off (or the user outside the cohort) the fetch and the persist
 * call are exactly what they were.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const imap = vi.hoisted(() => ({ fetch: vi.fn(), release: vi.fn() }));

class FakeImapFlow {
  connect = vi.fn(async () => undefined);
  getMailboxLock = vi.fn(async () => ({ release: imap.release }));
  logout = vi.fn(async () => undefined);
  close = vi.fn();
  on = vi.fn();
  status = vi.fn(async () => ({ messages: 1 }));
  fetch = imap.fetch;
}

vi.mock("imapflow", () => ({ ImapFlow: FakeImapFlow }));

const persistGmailEmail = vi.hoisted(() => vi.fn());
vi.mock("../judge/email-firewall.js", () => ({ persistGmailEmail }));
vi.mock("../mail/attachment-scan-gate.js", () => ({
  needsAttachmentScan: vi.fn(async () => false),
  wasAttachmentScanned: vi.fn(() => true),
  rememberAttachmentScan: vi.fn(),
}));
vi.mock("../db.js", () => ({
  // No rows yet: every listed message is new, so its body is downloaded.
  prisma: { emailMessage: { findMany: async () => [] }, $queryRaw: async () => [] },
  db: {},
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { syncImapInbox, syncImapMessage } = await import("../mail/imap-sync.js");
const { IMAP_PROVIDERS } = await import("../mail/imap-providers.js");
const { imapHeaderFields, listUnsubscribeFromImapHeaders } = await import(
  "../mail/imap-list-unsubscribe.js"
);
const { MAX_HEADER_BYTES } = await import("../mail/imap-body.js");

const LIST_HEADERS = [
  "Content-Type: text/plain; charset=utf-8",
  "List-Unsubscribe: <mailto:leave@list.example?subject=stop>,",
  " <https://list.example/u/abc>",
  "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
  "",
].join("\r\n");

function arm(headers: string | undefined) {
  imap.fetch.mockImplementation(async function* () {
    yield {
      uid: 7,
      envelope: {
        from: [{ name: "List", address: "news@list.example" }],
        to: [{ address: "me@example.com" }],
        subject: "weekly",
        date: new Date("2026-11-01T00:00:00Z"),
        messageId: "<m@list.example>",
      },
      flags: new Set<string>(),
      ...(headers === undefined ? {} : { headers: Buffer.from(headers, "latin1") }),
      bodyParts: new Map([["text", Buffer.from("hello")]]),
    };
  });
}

const account = {
  provider: IMAP_PROVIDERS.ICLOUD,
  userId: "u1",
  email: "me@example.com",
  password: "app-pw",
  host: "imap.mail.me.com:993",
};

/** The headers of the FETCH that downloads bodies (the poll lists its window first). */
const fetchedFields = () => imap.fetch.mock.calls.at(-1)?.[1]?.headers;
const persistedEmail = () => persistGmailEmail.mock.calls[0]?.[1] as Record<string, unknown>;
const UNSUB_KEYS = [
  "hasListUnsubscribe",
  "listUnsubscribeMailto",
  "listUnsubscribeUrl",
  "listUnsubscribeOneClick",
];

beforeEach(() => {
  vi.clearAllMocks();
  persistGmailEmail.mockResolvedValue({ emailId: "e1", isNew: true });
  vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("imapHeaderFields", () => {
  it("is the two MIME fields and the RFC 2369 / RFC 8058 pair in one fetch item", () => {
    expect(imapHeaderFields()).toEqual([
      "content-type",
      "content-transfer-encoding",
      "list-unsubscribe",
      "list-unsubscribe-post",
    ]);
  });
});

describe("listUnsubscribeFromImapHeaders", () => {
  it("parses a folded header with both targets and the one-click marker", () => {
    expect(listUnsubscribeFromImapHeaders(Buffer.from(LIST_HEADERS))).toEqual({
      hasListUnsubscribe: true,
      listUnsubscribeMailto: "mailto:leave@list.example?subject=stop",
      listUnsubscribeUrl: "https://list.example/u/abc",
      listUnsubscribeOneClick: true,
    });
  });

  it("is no target (not 'leave as is') when the block came back without the header", () => {
    expect(listUnsubscribeFromImapHeaders(Buffer.from("Content-Type: text/plain\r\n"))).toEqual({
      hasListUnsubscribe: false,
      listUnsubscribeMailto: null,
      listUnsubscribeUrl: null,
      listUnsubscribeOneClick: false,
    });
  });

  it("is null when the fetch lost the header block, so stored columns are kept", () => {
    expect(listUnsubscribeFromImapHeaders(undefined)).toBeNull();
    expect(listUnsubscribeFromImapHeaders(Buffer.alloc(0))).toBeNull();
  });

  it("reads only the first MAX_HEADER_BYTES of the block, like the other IMAP readers", () => {
    const padding = `X-Pad: ${"a".repeat(MAX_HEADER_BYTES)}\r\n`;
    const block = Buffer.from(`${padding}List-Unsubscribe: <https://late.example/u>\r\n`);
    expect(listUnsubscribeFromImapHeaders(block)?.listUnsubscribeUrl).toBeNull();
  });

  it("strips NUL from the sender-controlled targets", () => {
    const block = Buffer.from("List-Unsubscribe: <https://list.example/u\u0000x>\r\n", "latin1");
    expect(listUnsubscribeFromImapHeaders(block)?.listUnsubscribeUrl).toBe(
      "https://list.example/ux",
    );
  });

  it("one-click needs an https target: an http one stays a plain link", () => {
    const block = Buffer.from(
      "List-Unsubscribe: <http://list.example/u>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n",
    );
    expect(listUnsubscribeFromImapHeaders(block)).toMatchObject({
      listUnsubscribeUrl: "http://list.example/u",
      listUnsubscribeOneClick: false,
    });
  });
});

describe("the IMAP poll with LIST_UNSUBSCRIBE_ALL_PROVIDERS", () => {
  it("off: persists that the header was there, and no unsubscribe key", async () => {
    arm(LIST_HEADERS);

    await syncImapInbox(account);

    const email = persistedEmail();
    expect(email).toMatchObject({ hasListHeader: true });
    for (const key of UNSUB_KEYS) expect(email).not.toHaveProperty(key);
  });

  it("off: a mail without the header is stored as having none", async () => {
    arm("Content-Type: text/plain\r\n");

    await syncImapInbox(account);

    expect(persistedEmail()).toMatchObject({ hasListHeader: false });
  });

  it("on: asks for the pair in the same FETCH and persists the parsed targets", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "true");
    arm(LIST_HEADERS);

    await syncImapInbox(account);

    // The listing, then one FETCH with the bodies and every header.
    expect(imap.fetch).toHaveBeenCalledTimes(2);
    expect(fetchedFields()).toEqual(imapHeaderFields());
    expect(persistedEmail()).toMatchObject({
      hasListUnsubscribe: true,
      listUnsubscribeMailto: "mailto:leave@list.example?subject=stop",
      listUnsubscribeUrl: "https://list.example/u/abc",
      listUnsubscribeOneClick: true,
    });
  });

  it("on: a mail without the header persists explicit nulls", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "on");
    arm("Content-Type: text/plain\r\n");

    await syncImapInbox(account);

    expect(persistedEmail()).toMatchObject({
      hasListUnsubscribe: false,
      listUnsubscribeMailto: null,
      listUnsubscribeUrl: null,
      listUnsubscribeOneClick: false,
    });
  });

  it("on: a message whose header block is missing leaves the stored columns alone", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "on");
    arm(undefined);

    await syncImapInbox(account);

    for (const key of [...UNSUB_KEYS, "hasListHeader"])
      expect(persistedEmail()).not.toHaveProperty(key);
  });

  it("cohort: only a user in ROLLOUT_COHORT_USER_IDS gets the targets stored", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    arm(LIST_HEADERS);
    await syncImapInbox(account);
    for (const key of UNSUB_KEYS) expect(persistedEmail()).not.toHaveProperty(key);

    vi.clearAllMocks();
    persistGmailEmail.mockResolvedValue({ emailId: "e1", isNew: true });
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1");
    arm(LIST_HEADERS);
    await syncImapInbox(account);
    expect(persistedEmail()).toMatchObject({ listUnsubscribeOneClick: true });
  });

  it("the single-UID ingest (undo) fetches and persists them the same way", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "true");
    arm(LIST_HEADERS);

    await syncImapMessage({ ...account, linkedInboxAccountId: "acc-1", uid: 7 });

    expect(fetchedFields()).toEqual(imapHeaderFields());
    expect(persistedEmail()).toMatchObject({ listUnsubscribeOneClick: true });
  });

  it("the MIME decode still finds Content-Type in the larger header block", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "true");
    arm(LIST_HEADERS);

    await syncImapInbox(account);

    expect(persistedEmail().body).toBe("hello");
  });
});
