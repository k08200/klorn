import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of strictHistoryWhere: mail without a DMARC verdict (null)
// counts as history. In SQL, NOT (dmarcPass = false) is null for such a row and
// drops it, which a mocked client cannot show. Skipped unless KLORN_TEST_PG_URL
// points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { prisma } from "../db.js";
import { strictHistoryWhere } from "../judge/v3/relationship-loader.js";

const describePg = url ? describe : describe.skip;
const created: string[] = [];

describePg("strictHistoryWhere on Postgres", () => {
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: created } } });
    await prisma.$disconnect();
  });

  it("keeps null and passed mail; drops failed, spam and trash", async () => {
    const user = await prisma.user.create({
      data: { email: `strict-history-${randomUUID()}@test.local` },
    });
    created.push(user.id);
    const rows: [string, boolean | null, string[]][] = [
      ["no-verdict", null, []],
      ["passed", true, ["INBOX"]],
      ["failed", false, ["INBOX"]],
      ["spam", null, ["SPAM"]],
      ["trash", true, ["TRASH"]],
    ];
    await prisma.emailMessage.createMany({
      data: rows.map(([subject, dmarcPass, labels]) => ({
        userId: user.id,
        gmailId: randomUUID(),
        from: "dana@northwind.example",
        to: "me@acme.example",
        subject,
        dmarcPass,
        labels,
        receivedAt: new Date(),
      })),
    });
    const kept = await prisma.emailMessage.findMany({
      where: { userId: user.id, ...strictHistoryWhere(null) },
      select: { subject: true },
    });
    expect(kept.map((r) => r.subject).sort()).toEqual(["no-verdict", "passed"]);
  });
});
