import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  id: string;
  userId: string;
  body: string | null;
  htmlBody: string | null;
  updatedAt: Date;
}
const store = vi.hoisted(() => ({ rows: [] as unknown[], reads: [] as string[][] }));

vi.mock("../db.js", () => ({
  prisma: {
    emailMessage: {
      findMany: async ({
        where,
        select,
      }: {
        where: { userId: string; id: { in: string[] } };
        select: Record<string, boolean>;
      }) => {
        store.reads.push(where.id.in);
        return (store.rows as Row[])
          .filter((row) => row.userId === where.userId && where.id.in.includes(row.id))
          .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => select[key])));
      },
    },
  },
}));

import { clearMailTexts, mailTexts, withBodies } from "../mail/mail-text-cache.js";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 31, 0, 0, seconds));
const mail = (id: string, fields: Partial<Row> = {}): Row => ({
  id,
  userId: "u1",
  body: `text of ${id}`,
  htmlBody: `<p>${id}</p>`,
  updatedAt: at(1),
  ...fields,
});

beforeEach(() => {
  vi.useRealTimers();
  clearMailTexts();
  store.rows = [];
  store.reads = [];
});

describe("the text of mails read again and again", () => {
  it("is read once while the mail is unchanged", async () => {
    const mails = [mail("a"), mail("b")];
    store.rows = mails;
    const first = await mailTexts("u1", mails, { html: true });
    const second = await mailTexts("u1", mails, { html: true });
    expect(second).toEqual(first);
    expect(second.get("a")).toEqual({ body: "text of a", htmlBody: "<p>a</p>" });
    expect(store.reads).toEqual([["a", "b"]]);
  });

  it("reads only the mail that changed", async () => {
    store.rows = [mail("a"), mail("b")];
    await mailTexts("u1", store.rows as Row[], { html: true });
    store.rows = [mail("a"), mail("b", { body: "new", htmlBody: null, updatedAt: at(2) })];
    const texts = await mailTexts("u1", store.rows as Row[], { html: true });
    expect(texts.get("b")).toEqual({ body: "new", htmlBody: null });
    expect(store.reads.at(-1)).toEqual(["b"]);
  });

  it("keeps the version it read, not the older one it was asked for", async () => {
    store.rows = [mail("a", { body: "new", updatedAt: at(2) })];
    await mailTexts("u1", [mail("a")], { html: false });
    expect((await mailTexts("u1", store.rows as Row[], { html: false })).get("a")?.body).toBe(
      "new",
    );
    expect(store.reads).toHaveLength(1);
  });

  it("reads the HTML only when asked, then serves both", async () => {
    store.rows = [mail("a")];
    const rows = store.rows as Row[];
    expect((await mailTexts("u1", rows, { html: false })).get("a")?.htmlBody).toBeNull();
    expect((await mailTexts("u1", rows, { html: true })).get("a")?.htmlBody).toBe("<p>a</p>");
    await mailTexts("u1", rows, { html: false });
    await mailTexts("u1", rows, { html: true });
    expect(store.reads).toHaveLength(2);
  });

  it("never gives one user's mail to another", async () => {
    store.rows = [mail("a")];
    await mailTexts("u1", store.rows as Row[], { html: true });
    expect((await mailTexts("u2", store.rows as Row[], { html: true })).size).toBe(0);
  });

  it("puts the text beside each mail in its order, without one deleted meanwhile", async () => {
    store.rows = [mail("a"), mail("c")];
    const listed = ["c", "b", "a"].map((id) => ({ id, updatedAt: at(1), subject: id }));
    expect(await withBodies("u1", listed)).toEqual([
      { id: "c", subject: "c", body: "text of c" },
      { id: "a", subject: "a", body: "text of a" },
    ]);
  });

  it("stays within its size: the least recently used go first, a huge one is not kept", async () => {
    const big = "x".repeat(900_000);
    const many = Array.from({ length: 20 }, (_, i) => mail(`m${i}`, { body: big, htmlBody: null }));
    store.rows = [...many, mail("huge", { body: "x".repeat(1_000_001) })];
    for (const one of many) await mailTexts("u1", [one], { html: false });
    store.reads = [];
    await mailTexts("u1", [many[19]], { html: false });
    expect(store.reads).toEqual([]);
    await mailTexts("u1", [many[0]], { html: false });
    expect(store.reads).toEqual([["m0"]]);
    const huge = (store.rows as Row[]).at(-1) as Row;
    await mailTexts("u1", [huge], { html: false });
    await mailTexts("u1", [huge], { html: false });
    expect(store.reads).toEqual([["m0"], ["huge"], ["huge"]]);
  });

  it("forgets what nobody asked for in an hour", async () => {
    vi.useFakeTimers();
    store.rows = [mail("a"), mail("b")];
    const [a, b] = store.rows as Row[];
    await mailTexts("u1", [a, b], { html: false });
    vi.advanceTimersByTime(50 * 60 * 1000);
    await mailTexts("u1", [b], { html: false });
    vi.advanceTimersByTime(20 * 60 * 1000);
    await mailTexts("u1", [a, b], { html: false });
    expect(store.reads).toEqual([["a", "b"], ["a"]]);
  });
});
