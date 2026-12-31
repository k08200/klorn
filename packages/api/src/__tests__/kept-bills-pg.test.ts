/**
 * A higher bill on Home (mail/kept-bills.ts), from the raw Gmail message through the
 * real intake on a real Postgres; only Google's answer is faked. The bills are HTML
 * only, as most are: what is read must be the text made from the HTML, not the
 * short snippet.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const push = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ status: "sent" })));
vi.mock("../notify/push.js", () => ({ sendPushNotification: push }));
const get = vi.hoisted(() => vi.fn());
vi.mock("googleapis", async (original) => {
  const real = await original<typeof import("googleapis")>();
  const google = Object.create(real.google, {
    gmail: { value: () => ({ users: { messages: { get } } }) },
  });
  return { ...real, google };
});

import { prisma } from "../db.js";
import { persistGmailEmail } from "../judge/email-firewall.js";
import { fetchGmailEmailById } from "../mail/gmail-fetch.js";
import { closeBill, openBills } from "../mail/kept-bills.js";
import { mailNotesFor } from "../mail/mail-notes.js";

const DAY = 86_400_000;
const NOW = new Date();

describe.skipIf(!PG_URL)("a higher bill on Home", () => {
  const [mine, other] = [randomUUID(), randomUUID()];
  let uid = 0;

  /** As Gmail hands it over: one text/html part and its own short snippet. */
  async function arrive(days: number, amount: string) {
    uid += 1;
    const id = `g-${mine}-${uid}`;
    const html = [
      "<html><body><table><tr><td>City Power</td></tr>",
      `<tr><td>Amount paid</td><td>$${amount}</td></tr></table>`,
      "<p>It was paid automatically.</p></body></html>",
    ].join("");
    get.mockResolvedValueOnce({
      data: {
        id,
        threadId: `t-${uid}`,
        labelIds: ["INBOX"],
        snippet: "City Power. View this mail in your browser.",
        payload: {
          mimeType: "text/html",
          headers: [
            { name: "From", value: "City Power <bills@citypower.example>" },
            { name: "To", value: "me@example.test" },
            { name: "Subject", value: "Your bill" },
            { name: "Date", value: new Date(NOW.getTime() - days * DAY).toUTCString() },
          ],
          body: { data: Buffer.from(html).toString("base64url") },
        },
      },
    });
    const mail = await fetchGmailEmailById(mine, id, {} as never);
    if (!mail) throw new Error("not read");
    // The sender check has its own tests (gmail-fetch); here it passed.
    return persistGmailEmail(mine, { ...mail, dmarcPass: true });
  }

  beforeAll(async () => {
    if (!PG_URL) return;
    vi.stubEnv("BILL_COMPARE_ENABLED", "on");
    await prisma.user.createMany({
      data: [mine, other].map((id) => ({ id, email: `${id}@example.test` })),
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (PG_URL) await prisma.user.deleteMany({ where: { id: { in: [mine, other] } } });
    await prisma.$disconnect();
  });

  it("is kept as it arrives, shown to its owner, and leaves with Done or after two weeks", async () => {
    await arrive(91, "195");
    await arrive(61, "188");
    await arrive(31, "201");
    const { emailId } = await arrive(0, "612");
    await vi.waitFor(async () => expect(await openBills(mine)).toHaveLength(1), 5_000);
    const [bill] = await openBills(mine);
    expect(bill).toMatchObject({
      emailId,
      sender: "City Power",
      currency: "USD",
      amount: 612,
      previous: 201,
      lastMonth: true,
    });
    // The open mail says the same.
    const mail = await prisma.emailMessage.findUniqueOrThrow({ where: { id: emailId } });
    expect(mail.snippet).not.toContain("612");
    expect((await mailNotesFor(mine, mail)).bill).toMatchObject({ amount: 612, more: 411 });
    // No notification of its own.
    expect(JSON.stringify(push.mock.calls)).not.toContain("612");

    expect(await openBills(other)).toEqual([]);
    expect(await closeBill(other, bill.id)).toBe(false);
    expect(await openBills(mine, new Date(NOW.getTime() + 15 * DAY))).toEqual([]);
    expect(await closeBill(mine, bill.id)).toBe(true);
    expect(await openBills(mine)).toEqual([]);
  });
});
