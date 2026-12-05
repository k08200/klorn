/**
 * Outlook List-Unsubscribe headers, read lazily (docs/design/mail-cleanup-actions.md,
 * PR5): one Graph GET /me/messages/{id}?$select=internetMessageHeaders for an
 * Outlook mail whose headers were never read, only while
 * LIST_UNSUBSCRIBE_ALL_PROVIDERS is open to the user. Targets found are cached in
 * the row's columns (scoped to its owner); "none" and failures are remembered in
 * the process, so a cache hit never calls Graph again.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
  bearer: vi.fn(),
}));

vi.mock("../db.js", () => {
  const prisma = { emailMessage: { updateMany: m.updateMany } };
  return { prisma, db: prisma };
});
vi.mock("../mail/outlook-token.js", () => ({ resolveOutlookBearer: m.bearer }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const {
  listUnsubscribeFromGraphHeaders,
  looksLikeListMail,
  needsOutlookHeaders,
  resetOutlookListUnsubscribeCacheForTests,
  withLazyListUnsubscribe,
} = await import("../mail/outlook-list-unsubscribe.js");

const MAILBOX = "me@outlook.example";
const GRAPH_ID = "AAMk+abc/def=";

function outlookRow(init: Partial<Parameters<typeof needsOutlookHeaders>[0]> = {}) {
  return {
    id: "email-1",
    gmailId: `outlook:${MAILBOX}:${GRAPH_ID}`,
    linkedInboxAccountId: "acct-ol",
    listUnsubscribeMailto: null as string | null,
    listUnsubscribeUrl: null as string | null,
    listUnsubscribeOneClick: false,
    subject: "kept as is",
    ...init,
  };
}

const graphBody = (headers: Array<{ name: string; value: string }>) =>
  new Response(JSON.stringify({ id: GRAPH_ID, internetMessageHeaders: headers }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const LIST_HEADERS = [
  { name: "Received", value: "from mx" },
  { name: "List-Unsubscribe", value: "<mailto:leave@list.example>, <https://list.example/u/1>" },
  { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
];

const fetchMock = vi.fn();

beforeEach(() => {
  resetOutlookListUnsubscribeCacheForTests();
  fetchMock.mockReset();
  m.updateMany.mockClear();
  m.bearer.mockReset();
  m.bearer.mockResolvedValue({ accessToken: "tok", email: MAILBOX });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "true");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("withLazyListUnsubscribe", () => {
  it("reads the headers once with $select=internetMessageHeaders and caches the targets", async () => {
    fetchMock.mockResolvedValueOnce(graphBody(LIST_HEADERS));

    const row = await withLazyListUnsubscribe("user-1", outlookRow());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(GRAPH_ID)}?$select=internetMessageHeaders`,
    );
    expect((init.headers as Record<string, string>).Prefer).toBe('IdType="ImmutableId"');
    expect(m.bearer).toHaveBeenCalledWith("user-1", "acct-ol");
    expect(row).toMatchObject({
      listUnsubscribeMailto: "mailto:leave@list.example",
      listUnsubscribeUrl: "https://list.example/u/1",
      listUnsubscribeOneClick: true,
      subject: "kept as is",
    });
    // Cached in the existing columns, scoped to the owner.
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { id: "email-1", userId: "user-1" },
      data: {
        listUnsubscribeMailto: "mailto:leave@list.example",
        listUnsubscribeUrl: "https://list.example/u/1",
        listUnsubscribeOneClick: true,
      },
    });
  });

  it("cache hit: a row whose targets are stored is never read again", async () => {
    const stored = outlookRow({ listUnsubscribeUrl: "https://list.example/u/1" });

    const row = await withLazyListUnsubscribe("user-1", stored);

    expect(row).toBe(stored);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(m.bearer).not.toHaveBeenCalled();
  });

  it("cache hit: a mail read with no header is remembered and not read again", async () => {
    fetchMock.mockResolvedValueOnce(graphBody([{ name: "Subject", value: "hi" }]));

    const first = await withLazyListUnsubscribe("user-1", outlookRow());
    const second = await withLazyListUnsubscribe("user-1", outlookRow());

    expect(first.listUnsubscribeUrl).toBeNull();
    expect(second.listUnsubscribeUrl).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it("concurrent opens of one mail share one Graph call", async () => {
    let release: (res: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (release = resolve)));

    const both = Promise.all([
      withLazyListUnsubscribe("user-1", outlookRow()),
      withLazyListUnsubscribe("user-1", outlookRow()),
    ]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    release(graphBody(LIST_HEADERS));
    const [a, b] = await both;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a.listUnsubscribeOneClick).toBe(true);
    expect(b.listUnsubscribeOneClick).toBe(true);
  });

  it("a failed read leaves the row as it was, logs a code only, and is not retried at once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 503 }));

    const row = await withLazyListUnsubscribe("user-1", outlookRow());
    await withLazyListUnsubscribe("user-1", outlookRow());

    expect(row.listUnsubscribeUrl).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[outlook-unsubscribe] header read failed: http-503");
    warn.mockRestore();
  });

  it("a transport error never throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockRejectedValueOnce(new Error("socket hang up https://graph.microsoft.com/x"));

    const row = await withLazyListUnsubscribe("user-1", outlookRow());

    expect(row.listUnsubscribeUrl).toBeNull();
    expect(warn).toHaveBeenCalledWith("[outlook-unsubscribe] header read failed: request-error");
    warn.mockRestore();
  });

  it("never reads with the flag off (identity)", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "");
    const row = outlookRow();

    expect(await withLazyListUnsubscribe("user-1", row)).toBe(row);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(m.bearer).not.toHaveBeenCalled();
  });

  it("cohort: reads only for a user in ROLLOUT_COHORT_USER_IDS", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user-2");
    await withLazyListUnsubscribe("user-1", outlookRow());
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(graphBody(LIST_HEADERS));
    const row = await withLazyListUnsubscribe("user-2", outlookRow());
    expect(row.listUnsubscribeOneClick).toBe(true);
  });

  it.each([
    ["a Gmail row", { gmailId: "18c0ffee", linkedInboxAccountId: null }],
    ["an IMAP row", { gmailId: "icloud-imap:me@icloud.example:7" }],
    ["an Outlook row with no linked account", { linkedInboxAccountId: null }],
  ])("never reads for %s", async (_label, init) => {
    const row = outlookRow(init);
    expect(await withLazyListUnsubscribe("user-1", row)).toBe(row);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an id that is not of the bearer's mailbox (no call)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const row = outlookRow({ gmailId: `outlook:other@outlook.example:${GRAPH_ID}` });

    expect((await withLazyListUnsubscribe("user-1", row)).listUnsubscribeUrl).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("refuses a dot-only id that would address another Graph path", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await withLazyListUnsubscribe("user-1", outlookRow({ gmailId: `outlook:${MAILBOX}:..` }));
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does nothing for a disconnected account", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    m.bearer.mockResolvedValueOnce(null);
    expect((await withLazyListUnsubscribe("user-1", outlookRow())).listUnsubscribeUrl).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("failures never throw or block a longer read", () => {
  it("a bearer lookup that throws leaves the row as it was", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    m.bearer.mockRejectedValueOnce(new Error("token refresh failed"));

    const row = await withLazyListUnsubscribe("user-1", outlookRow());

    expect(row.listUnsubscribeUrl).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("[outlook-unsubscribe] header read failed: bearer-error");
    warn.mockRestore();
  });

  it("a short (reader) read that failed does not stop a longer (unsubscribe) read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    fetchMock.mockResolvedValueOnce(graphBody(LIST_HEADERS));

    const reader = await withLazyListUnsubscribe("user-1", outlookRow(), 3_000);
    const again = await withLazyListUnsubscribe("user-1", outlookRow(), 3_000);
    const unsubscribe = await withLazyListUnsubscribe("user-1", outlookRow(), 15_000);

    expect(reader.listUnsubscribeUrl).toBeNull();
    expect(again.listUnsubscribeUrl).toBeNull();
    expect(unsubscribe.listUnsubscribeOneClick).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe("looksLikeListMail", () => {
  it.each([
    ["…footer… Unsubscribe from this list", true],
    ["수신거부를 원하시면 여기를 누르세요", true],
    ["点击此处退订", true],
    ["Let's meet at 3pm tomorrow.", false],
    [null, false],
  ])("%s → %s", (text, expected) => {
    expect(looksLikeListMail(text)).toBe(expected);
  });
});

describe("listUnsubscribeFromGraphHeaders", () => {
  it("is case-insensitive on the header name and takes the first", () => {
    expect(
      listUnsubscribeFromGraphHeaders({
        internetMessageHeaders: [
          { name: "list-unsubscribe", value: "<https://first.example/u>" },
          { name: "LIST-UNSUBSCRIBE", value: "<https://second.example/u>" },
        ],
      }),
    ).toMatchObject({ kind: "found", url: "https://first.example/u", oneClick: false });
  });

  it("drops a header value over the 8 KB budget", () => {
    expect(
      listUnsubscribeFromGraphHeaders({
        internetMessageHeaders: [
          { name: "List-Unsubscribe", value: `<https://x.example/${"a".repeat(9000)}>` },
        ],
      }),
    ).toEqual({ kind: "none" });
  });

  it("is none for a malformed answer", () => {
    expect(listUnsubscribeFromGraphHeaders(null)).toEqual({ kind: "none" });
    expect(listUnsubscribeFromGraphHeaders({ internetMessageHeaders: "x" })).toEqual({
      kind: "none",
    });
    expect(
      listUnsubscribeFromGraphHeaders({ internetMessageHeaders: [{ name: 1, value: 2 }] }),
    ).toEqual({ kind: "none" });
  });

  it("strips NUL from the targets", () => {
    expect(
      listUnsubscribeFromGraphHeaders({
        internetMessageHeaders: [
          { name: "List-Unsubscribe", value: "<https://x.example/u\u0000v>" },
        ],
      }),
    ).toMatchObject({ url: "https://x.example/uv" });
  });
});
