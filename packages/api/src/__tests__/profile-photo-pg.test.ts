import { randomUUID } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of profile photos through the real routes and sessions
// (routes/profile-photo.ts). Made-up people and mails only. Skipped unless KLORN_TEST_PG_URL points at a migrated database.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { registerDevice, signToken } from "../auth.js";
import { prisma } from "../db.js";
import { handleError } from "../error-handler.js";
import { clearCautions } from "../mail/mail-caution.js";
import { profilePhotosShownTo } from "../profile-photo/company.js";
import { clearPhotoCache, readPhotos } from "../profile-photo/photo-store.js";
import { registerApiRoutes } from "../register-api-routes.js";
import { SENDER_PHOTOS_RATE_LIMIT } from "../routes/profile-photo.js";
import { deleteUserAndAllData, purgeAllUserData } from "../user-deletion.js";
import { jpeg, PLACE_DATA, webp } from "./helpers/tiny-photos.js";

const describePg = url ? describe : describe.skip;
const createdUsers: string[] = [];
const createdOrgs: string[] = [];
let app: FastifyInstance;

interface Session {
  userId: string;
  email: string;
  token: string;
}

/** Someone outside any company. */
async function outsider(label: string, verified = true): Promise<Session> {
  const email = `${label}-${randomUUID()}@${label}.test`;
  const user = await prisma.user.create({ data: { email, name: label, emailVerified: verified } });
  createdUsers.push(user.id);
  const token = signToken({ userId: user.id, email });
  await registerDevice(user.id, token, { deviceType: "web" });
  return { userId: user.id, email, token };
}

/** Someone in a company of their own on the team plan, which allows every choice. */
async function person(label: string, verified = true): Promise<Session> {
  const who = await outsider(label, verified);
  await company("KLORN", who, []);
  return who;
}

function call(who: Session | null, method: string, path: string, payload?: unknown, type?: string) {
  return app.inject({
    method: method as "GET",
    url: `/api/profile-photo${path}`,
    headers: {
      ...(who ? { authorization: `Bearer ${who.token}` } : {}),
      ...(type ? { "content-type": type } : {}),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

async function upload(who: Session, picture = jpeg()) {
  const res = await call(who, "PUT", "", picture, "image/jpeg");
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

const row = (who: Session) => prisma.profilePhoto.findUnique({ where: { userId: who.userId } });

async function share(who: Session, sharing: string) {
  const res = await call(who, "PATCH", "/sharing", { sharing });
  expect(res.statusCode, res.body).toBe(200);
}

/** Puts these people into one company on the team plan, out of the one they were in. */
async function company(limit: "NONE" | "COMPANY" | "KLORN", owner: Session, members: Session[]) {
  await prisma.orgMembership.deleteMany({
    where: { userId: { in: [owner, ...members].map((who) => who.userId) } },
  });
  const org = await prisma.organization.create({
    data: {
      name: "Acme",
      slug: `acme-${randomUUID()}`.slice(0, 48),
      photoSharing: limit,
      subscriptionStatus: "active",
      seatsPurchased: 2,
      memberships: {
        create: [
          { userId: owner.userId, role: "OWNER" },
          ...members.map((m) => ({ userId: m.userId })),
        ],
      },
    },
  });
  createdOrgs.push(org.id);
  return org.id;
}

interface MailOptions {
  dmarcPass?: boolean | null;
  body?: string;
  labels?: string[];
  receivedAt?: Date;
}

/** A mail from `from` in the reader's own mailbox. */
async function mail(reader: Session, from: string, options: MailOptions = {}): Promise<string> {
  const { dmarcPass = true, body = "Hello", labels = ["INBOX"] } = options;
  const row = await prisma.emailMessage.create({
    data: {
      userId: reader.userId,
      gmailId: randomUUID(),
      from: `"Made Up" <${from}>`,
      fromAddress: from,
      to: reader.email,
      subject: "Hi",
      body,
      labels,
      dmarcPass,
      receivedAt: options.receivedAt ?? new Date(),
    },
  });
  return row.id;
}

async function photosOf(reader: Session, emailIds: string[], known?: string[]) {
  const res = await call(reader, "POST", "/senders", { emailIds, ...(known ? { known } : {}) });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { photos: Record<string, string>; images: Record<string, string> };
}

const NOTHING = { photos: {}, images: {} };

/** A person with a photo people of other companies may see too. */
async function publicSender(label = "sender") {
  const sender = await person(label);
  await upload(sender);
  await share(sender, "KLORN");
  return sender;
}

beforeAll(async () => {
  if (!url) return;
  app = Fastify();
  app.setErrorHandler(handleError);
  await app.register(rateLimit, { global: false });
  await registerApiRoutes(app);
  await app.ready();
});

beforeEach(() => {
  process.env.PROFILE_PHOTOS_ENABLED = "true";
  process.env.TEAMS_ENABLED = "true";
  delete process.env.ROLLOUT_COHORT_USER_IDS;
  clearPhotoCache();
  clearCautions();
});

afterAll(async () => {
  if (!url) return;
  for (const name of ["PROFILE_PHOTOS_ENABLED", "TEAMS_ENABLED"]) {
    delete process.env[name];
  }
  await app.close();
  await prisma.organization.deleteMany({ where: { id: { in: createdOrgs } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
  await prisma.$disconnect();
});

describePg("the switch", () => {
  it("answers the default 404 while the flag is off, and needs no object storage", async () => {
    const who = await person("dark");
    process.env.PROFILE_PHOTOS_ENABLED = "false";
    for (const session of [who, null]) {
      const res = await call(session, "GET", "");
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe("Route GET:/api/profile-photo not found");
    }
    process.env.PROFILE_PHOTOS_ENABLED = "true";
    delete process.env.OBJECT_STORAGE_ENABLED;
    expect((await call(who, "GET", "")).statusCode).toBe(200);
  });

  it("in cohort mode neither opens to nor shows anyone outside the cohort", async () => {
    const inside = await person("inside");
    const outside = await publicSender("outside");
    const id = await mail(inside, outside.email);
    process.env.PROFILE_PHOTOS_ENABLED = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = inside.userId;
    expect((await call(outside, "GET", "")).statusCode).toBe(404);
    expect(await photosOf(inside, [id])).toEqual(NOTHING);
  });

  it("needs a session", async () => {
    expect((await call(null, "GET", "")).statusCode).toBe(401);
    expect((await call(null, "POST", "/senders", { emailIds: ["x"] })).statusCode).toBe(401);
  });
});

describePg("the person's own photo", () => {
  it("is stored clean and private, and shown back to its owner", async () => {
    const who = await person("own");
    expect((await call(who, "GET", "")).json()).toEqual({
      hasPhoto: false,
      image: null,
      sharing: {
        current: "COMPANY",
        options: ["NONE", "COMPANY", "KLORN"],
        company: { name: "Acme", limit: "KLORN" },
      },
      addresses: [who.email],
    });
    const res = await call(who, "PUT", "", webp(), "image/webp");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const view = res.json();
    expect(view.hasPhoto).toBe(true);
    // Until the person says otherwise, the company sees it and nobody else.
    expect(view.sharing.current).toBe("COMPANY");
    const [type, data] = view.image.split(";base64,");
    expect(type).toBe("data:image/webp");
    expect(Buffer.from(data, "base64").includes(PLACE_DATA)).toBe(false);
  });

  it("goes by content, not by the declared type, and refuses anything else", async () => {
    const who = await person("content");
    const swapped = await call(who, "PUT", "", webp(), "image/jpeg");
    expect(swapped.json().image).toContain("data:image/webp");
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    const refused = await call(who, "PUT", "", html, "image/jpeg");
    expect([refused.statusCode, refused.json().code]).toEqual([400, "PHOTO_INVALID"]);
    const large = await call(who, "PUT", "", Buffer.alloc(70_000, 1), "image/jpeg");
    expect([large.statusCode, large.json().code]).toEqual([413, "PHOTO_TOO_LARGE"]);
    const typed = await call(who, "PUT", "", jpeg(), "image/svg+xml");
    expect(typed.statusCode).toBe(415);
    const json = await call(who, "PUT", "", { a: 1 });
    expect(json.statusCode).toBe(400);
  });

  it("replaces and removes the picture in the row; the choice stays", async () => {
    const who = await publicSender("replace");
    const first = await row(who);
    await upload(who, jpeg({ seed: 9 }));
    const second = await row(who);
    expect(second?.version).not.toBe(first?.version);
    expect(Buffer.from(second?.bytes ?? []).equals(Buffer.from(first?.bytes ?? []))).toBe(false);
    const removed = (await call(who, "DELETE", "")).json();
    expect(removed).toMatchObject({ hasPhoto: false, image: null, sharing: { current: "KLORN" } });
    expect(await row(who)).toMatchObject({ bytes: null, version: null, contentType: null });
    expect((await call(who, "DELETE", "")).statusCode).toBe(200);
  });

  it("takes first uploads at once, and shows the one the row holds", async () => {
    const who = await person("race");
    await Promise.all([1, 2, 3, 4].map((seed) => upload(who, jpeg({ seed }))));
    const held = Buffer.from((await row(who))?.bytes ?? []).toString("base64");
    expect((await call(who, "GET", "")).json().image).toBe(`data:image/jpeg;base64,${held}`);
  });

  it("the database itself refuses a picture over 64 KB", async () => {
    const who = await person("huge");
    await expect(
      prisma.profilePhoto.create({ data: { userId: who.userId, bytes: new Uint8Array(65_537) } }),
    ).rejects.toThrow(/ProfilePhoto_bytes_size/);
  });

  it("a kept picture is never served again once it was replaced or removed", async () => {
    const reader = await person("cache-reader");
    const who = await publicSender("cached");
    const id = await mail(reader, who.email);
    const before = await photosOf(reader, [id]);
    await upload(who, jpeg({ seed: 7 }));
    const after = await photosOf(reader, [id]);
    expect(Object.values(after.images)).not.toEqual(Object.values(before.images));
    await call(who, "DELETE", "");
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
  });
});

describePg("the two levels", () => {
  it("gives someone outside a company nothing to set, to show or to see", async () => {
    const solo = await outsider("solo");
    const shown = await publicSender("shown-to-companies");
    const view = (await call(solo, "GET", "")).json();
    expect(view.sharing).toEqual({ current: "NONE", options: [], company: null });
    const upload = await call(solo, "PUT", "", jpeg(), "image/jpeg");
    expect([upload.statusCode, upload.json().code]).toEqual([403, "COMPANY_PLAN_REQUIRED"]);
    for (const sharing of ["NONE", "COMPANY", "KLORN"]) {
      const res = await call(solo, "PATCH", "/sharing", { sharing });
      expect([res.statusCode, res.json().code]).toEqual([403, "COMPANY_PLAN_REQUIRED"]);
    }
    expect(await prisma.profilePhoto.count({ where: { userId: solo.userId } })).toBe(0);
    expect(await photosOf(solo, [await mail(solo, shown.email)])).toEqual(NOTHING);
    const colleague = await person("in-a-company");
    expect((await call(colleague, "PATCH", "/sharing", { sharing: "ALL" })).statusCode).toBe(400);
  });

  it("hides a photo set before photos were for companies, and lets its owner remove it", async () => {
    const reader = await person("later-reader");
    const early = await outsider("early");
    await prisma.profilePhoto.create({
      data: {
        userId: early.userId,
        bytes: new Uint8Array(jpeg()),
        version: randomUUID(),
        contentType: "image/jpeg",
        sidePx: 128,
        sharing: "KLORN",
      },
    });
    const id = await mail(reader, early.email);
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
    expect(await profilePhotosShownTo(early.userId)).toBe(true);
    expect((await call(early, "GET", "")).json()).toMatchObject({
      hasPhoto: true,
      sharing: { current: "NONE", company: null },
    });
    expect((await call(early, "DELETE", "")).json().hasPhoto).toBe(false);
    expect(await profilePhotosShownTo(early.userId)).toBe(false);
  });

  it("follows the company's subscription, on both sides, without touching the photo", async () => {
    const [owner, colleague, other] = [
      await person("pays"),
      await person("works-there"),
      await person("elsewhere"),
    ];
    const orgId = await company("KLORN", owner, [colleague]);
    await upload(owner);
    await share(owner, "KLORN");
    const inside = await mail(colleague, owner.email);
    const outside = await mail(other, owner.email);
    const plan = (subscriptionStatus: string | null, id = orgId) =>
      prisma.organization.update({ where: { id }, data: { subscriptionStatus } });
    const seen = async () => [
      Object.keys((await photosOf(colleague, [inside])).photos).length,
      Object.keys((await photosOf(other, [outside])).photos).length,
    ];
    expect(await seen()).toEqual([1, 1]);
    for (const status of [null, "canceled", "past_due", "paused"]) {
      await plan(status);
      expect(await seen(), String(status)).toEqual([0, 0]);
      expect(await profilePhotosShownTo(colleague.userId)).toBe(false);
    }
    await plan("trialing");
    expect(await seen()).toEqual([1, 1]);
    // The reader's own company has to be on the plan too.
    const theirs = await prisma.orgMembership.findUniqueOrThrow({
      where: { userId: other.userId },
    });
    await plan("canceled", theirs.orgId);
    expect(await seen()).toEqual([1, 0]);
    // The plan's kill switch closes photos with it.
    process.env.TEAMS_ENABLED = "false";
    expect(await seen()).toEqual([0, 0]);
  });

  it("does not depend on holding a seat: the company is the customer", async () => {
    const [owner, a, b] = [await person("boss-x"), await person("seat-a"), await person("seat-b")];
    const orgId = await company("COMPANY", owner, [a, b]);
    await prisma.organization.update({ where: { id: orgId }, data: { seatsPurchased: 1 } });
    await upload(a);
    const id = await mail(b, a.email);
    expect(Object.keys((await photosOf(b, [id])).photos)).toEqual([id]);
  });

  it("shows a colleague the photo by default and nobody outside", async () => {
    const [owner, colleague, stranger] = [
      await person("owner"),
      await person("colleague"),
      await person("stranger"),
    ];
    await company("COMPANY", owner, [colleague]);
    await upload(owner);
    const inside = await mail(colleague, owner.email);
    const outside = await mail(stranger, owner.email);
    expect(Object.keys((await photosOf(colleague, [inside])).photos)).toEqual([inside]);
    expect(await photosOf(stranger, [outside])).toEqual(NOTHING);
    const wider = await call(owner, "PATCH", "/sharing", { sharing: "KLORN" });
    expect([wider.statusCode, wider.json().code]).toEqual([409, "SHARING_ABOVE_COMPANY_LIMIT"]);
    await share(owner, "NONE");
    expect(await photosOf(colleague, [inside])).toEqual(NOTHING);
  });

  it("lets only the company's owner set the limit, and it counts at once", async () => {
    const [owner, member, stranger] = [
      await person("boss"),
      await person("member"),
      await person("other"),
    ];
    const orgId = await company("COMPANY", owner, [member]);
    await upload(member);
    const id = await mail(stranger, member.email);
    const limit = (who: Session, photoSharing: string) =>
      app.inject({
        method: "PATCH",
        url: "/api/orgs/current",
        headers: { authorization: `Bearer ${who.token}` },
        payload: { photoSharing },
      });
    expect((await limit(member, "KLORN")).statusCode).toBe(403);
    expect((await limit(owner, "EVERYONE")).statusCode).toBe(400);
    const raised = await limit(owner, "KLORN");
    expect(raised.json().org.photoSharing).toBe("KLORN");
    // Raising the limit widens nobody by itself.
    expect(await photosOf(stranger, [id])).toEqual(NOTHING);
    await share(member, "KLORN");
    expect(Object.keys((await photosOf(stranger, [id])).photos)).toEqual([id]);
    await limit(owner, "NONE");
    expect(await photosOf(stranger, [id])).toEqual(NOTHING);
    const events = await prisma.orgAuditEvent.findMany({
      where: { orgId, action: "settings.changed" },
      orderBy: { createdAt: "asc" },
    });
    expect(events.map((event) => event.detail)).toEqual([
      { photoSharing: "KLORN" },
      { photoSharing: "NONE" },
    ]);
  });

  it("stops at once for colleagues and strangers when the person leaves", async () => {
    const [owner, member, stranger] = [
      await person("stays"),
      await person("leaves"),
      await person("outsider"),
    ];
    await company("KLORN", owner, [member]);
    await upload(member);
    await share(member, "KLORN");
    const inside = await mail(owner, member.email);
    const outside = await mail(stranger, member.email);
    expect(Object.keys((await photosOf(stranger, [outside])).photos)).toEqual([outside]);
    const left = await app.inject({
      method: "POST",
      url: "/api/orgs/current/leave",
      headers: { authorization: `Bearer ${member.token}` },
    });
    expect(left.statusCode).toBe(200);
    expect(await photosOf(owner, [inside])).toEqual(NOTHING);
    expect(await photosOf(stranger, [outside])).toEqual(NOTHING);
    expect((await call(member, "GET", "")).json().sharing.current).toBe("NONE");
  });

  it("states the photo on the member's transparency page only while photos are open", async () => {
    const [owner, member] = [await person("t-owner"), await person("t-member")];
    await company("COMPANY", owner, [member]);
    const line = async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/orgs/current/transparency",
        headers: { authorization: `Bearer ${member.token}` },
      });
      return res.json().visibleToOrg.find((entry: { key: string }) => entry.key === "photo");
    };
    expect(await line()).toEqual({ key: "photo", needsGrant: true, active: false });
    await upload(member);
    expect(await line()).toMatchObject({ active: true });
    process.env.PROFILE_PHOTOS_ENABLED = "false";
    expect(await line()).toBeUndefined();
  });
});

describePg("a sender's photo", () => {
  it("comes for a page of mails in one answer, each picture once", async () => {
    const reader = await person("page");
    const [a, b] = [await publicSender("aa"), await publicSender("bb")];
    const ids = [
      await mail(reader, a.email),
      await mail(reader, a.email),
      await mail(reader, b.email),
    ];
    const answer = await photosOf(reader, ids);
    expect(Object.keys(answer.photos).sort()).toEqual([...ids].sort());
    expect(answer.photos[ids[0] ?? ""]).toBe(answer.photos[ids[1] ?? ""]);
    expect(Object.keys(answer.images)).toHaveLength(2);
    // The answer names no person, address or storage key.
    const text = JSON.stringify(answer);
    for (const secret of [a.userId, a.email]) expect(text).not.toContain(secret);
    const again = await photosOf(reader, ids, Object.keys(answer.images));
    expect(again).toEqual({ photos: answer.photos, images: {} });
  });

  it("asks the database the same number of questions for one mail and for many", async () => {
    const reader = await person("count");
    const senders = await Promise.all(["s1", "s2", "s3", "s4", "s5"].map((s) => publicSender(s)));
    const ids: string[] = [];
    for (const sender of senders) ids.push(await mail(reader, sender.email));
    const { senderPhotosFor } = await import("../profile-photo/sender-photos.js");
    const count = async (emailIds: string[]) => {
      clearCautions();
      const spies = [
        vi.spyOn(prisma.emailMessage, "findMany"),
        vi.spyOn(prisma.emailMessage, "groupBy"),
        vi.spyOn(prisma.user, "findMany"),
        vi.spyOn(prisma.linkedInboxAccount, "findMany"),
        vi.spyOn(prisma.profilePhoto, "findMany"),
        vi.spyOn(prisma.orgMembership, "findMany"),
        vi.spyOn(prisma.sentMessage, "findMany"),
        vi.spyOn(prisma.emailMessage, "findFirst"),
        vi.spyOn(prisma.profilePhoto, "findUnique"),
      ];
      const answer = await senderPhotosFor(reader.userId, emailIds);
      const total = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      for (const spy of spies) spy.mockRestore();
      return { total, shown: Object.keys(answer.photos).length };
    };
    const one = await count(ids.slice(0, 1));
    const many = await count(ids);
    expect([one.shown, many.shown]).toEqual([1, 5]);
    expect(many.total).toBe(one.total);
  });

  it("is never shown on a sender that is not proven", async () => {
    const reader = await person("forged");
    const sender = await publicSender("real");
    const ids = [
      await mail(reader, sender.email, { dmarcPass: false }),
      await mail(reader, sender.email, { dmarcPass: null }),
      await mail(reader, sender.email, { labels: ["SPAM"] }),
      await mail(reader, `x${sender.email}`),
    ];
    expect(await photosOf(reader, ids)).toEqual(NOTHING);
    // The forged header names the real address in the display name only.
    const row = await prisma.emailMessage.create({
      data: {
        userId: reader.userId,
        gmailId: randomUUID(),
        from: `"<${sender.email}>" <thief@evil.test>`,
        fromAddress: "thief@evil.test",
        to: reader.email,
        subject: "Hi",
        labels: [],
        dmarcPass: true,
        receivedAt: new Date(),
      },
    });
    expect(await photosOf(reader, [row.id])).toEqual(NOTHING);
  });

  it("is never shown beside a fraud warning, until there is a history", async () => {
    const reader = await person("careful");
    const sender = await publicSender("payer");
    const body = "Please note our new bank account for the invoice.";
    const id = await mail(reader, sender.email, { body });
    const fine = await mail(reader, sender.email);
    expect(Object.keys((await photosOf(reader, [id, fine])).photos)).toEqual([fine]);
    await mail(reader, sender.email, { receivedAt: new Date(Date.now() - 30 * 86_400_000) });
    expect(Object.keys((await photosOf(reader, [id])).photos)).toEqual([id]);
  });

  it("is never shown on a domain that imitates one the user writes to", async () => {
    const reader = await person("imitated");
    const sender = await person("hanbitt");
    await upload(sender);
    await share(sender, "KLORN");
    await prisma.sentMessage.create({
      data: {
        userId: reader.userId,
        gmailId: randomUUID(),
        to: "kim@hanbit.test",
        subject: "Hi",
        sentAt: new Date(),
        inbox: "primary",
      },
    });
    const id = await mail(reader, sender.email);
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
  });

  it("does not say whether an address uses Klorn", async () => {
    const reader = await person("curious");
    const other = await person("other-reader");
    const shown = await publicSender("shown");
    const hidden = await person("hidden");
    await upload(hidden);
    const bare = await person("bare");
    const answers = await Promise.all(
      [
        await mail(other, shown.email), // someone else's mail
        randomUUID(), // no such mail
        await mail(reader, hidden.email), // uses Klorn, shares with nobody
        await mail(reader, bare.email), // uses Klorn, has no photo
        await mail(reader, "nobody@nowhere.test"), // does not use Klorn
      ].map((id) => call(reader, "POST", "/senders", { emailIds: [id] })),
    );
    expect(new Set(answers.map((res) => `${res.statusCode}${res.body}`)).size).toBe(1);
    expect(answers[0]?.json()).toEqual(NOTHING);
  });

  it("counts only addresses their owner has proven", async () => {
    const reader = await person("prover");
    const unverified = await person("unverified", false);
    const claimed = `ceo-${randomUUID()}@claimed.test`;
    const linked = `side-${randomUUID()}@linked.test`;
    const lost = `lost-${randomUUID()}@linked.test`;
    const owner = await publicSender("links");
    await upload(unverified);
    await share(unverified, "KLORN");
    await prisma.linkedInboxAccount.createMany({
      data: [
        { userId: owner.userId, provider: "IMAP", email: claimed },
        { userId: owner.userId, provider: "OUTLOOK", email: `o-${claimed}` },
        { userId: owner.userId, provider: "GOOGLE", email: linked },
        { userId: owner.userId, provider: "GOOGLE", email: lost, needsReconnect: true },
      ],
    });
    const ids = {
      unverified: await mail(reader, unverified.email),
      imap: await mail(reader, claimed),
      outlook: await mail(reader, `o-${claimed}`),
      lost: await mail(reader, lost),
      google: await mail(reader, linked),
    };
    expect(Object.keys((await photosOf(reader, Object.values(ids))).photos)).toEqual([ids.google]);
    expect((await call(owner, "GET", "")).json().addresses).toEqual([owner.email, linked]);
  });

  it("shows no face for an address two people hold", async () => {
    const reader = await person("shared-reader");
    const one = await publicSender("one");
    const two = await person("two");
    const shared = `info-${randomUUID()}@shared.test`;
    await prisma.linkedInboxAccount.create({
      data: { userId: one.userId, provider: "GOOGLE", email: shared },
    });
    const id = await mail(reader, shared);
    expect(Object.keys((await photosOf(reader, [id])).photos)).toEqual([id]);
    await prisma.linkedInboxAccount.create({
      data: { userId: two.userId, provider: "GOOGLE", email: shared },
    });
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
  });

  it("never puts the reader's own face on mail from their own address (contact forms)", async () => {
    const reader = await publicSender("site-owner");
    const colleague = await person("site-colleague");
    const id = await mail(reader, reader.email);
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
    const sent = await mail(colleague, reader.email);
    expect(Object.keys((await photosOf(colleague, [sent])).photos)).toEqual([sent]);
  });

  it("reads the bytes only of photos it will show and the client does not hold", async () => {
    const reader = await person("frugal");
    const shown = await publicSender("shown-once");
    const hidden = await person("kept-back");
    await upload(hidden);
    const forged = await publicSender("not-proven");
    const ids = [
      await mail(reader, shown.email),
      await mail(reader, hidden.email),
      await mail(reader, forged.email, { dmarcPass: false }),
    ];
    clearPhotoCache();
    const find = vi.spyOn(prisma.profilePhoto, "findMany");
    const answer = await photosOf(reader, ids);
    const byteReads = () => find.mock.calls.filter(([args]) => args?.select?.bytes);
    expect(byteReads()).toHaveLength(1);
    expect(byteReads()[0]?.[0]?.where?.userId).toEqual({ in: [shown.userId] });
    for (const [args] of find.mock.calls) expect(args?.select).toBeDefined();
    find.mockClear();
    clearPhotoCache();
    await photosOf(reader, ids, Object.values(answer.photos));
    expect(byteReads()).toHaveLength(0);
    find.mockRestore();
  });

  it("answers nothing for a picture replaced between the decision and the read", async () => {
    const who = await publicSender("moved-on");
    const stale = { userId: who.userId, version: randomUUID(), contentType: "image/jpeg" };
    expect((await readPhotos([stale])).size).toBe(0);
  });

  it("refuses long lists and too many requests", async () => {
    const reader = await person("busy");
    const long = { emailIds: Array.from({ length: 51 }, () => randomUUID()) };
    expect((await call(reader, "POST", "/senders", long)).statusCode).toBe(400);
    expect((await call(reader, "POST", "/senders", { emailIds: [] })).statusCode).toBe(400);
    let last = 200;
    for (let i = 0; i <= SENDER_PHOTOS_RATE_LIMIT.max; i++) {
      last = (await call(reader, "POST", "/senders", { emailIds: ["x"] })).statusCode;
    }
    expect(last).toBe(429);
  });
});

describePg("deleting", () => {
  it("the account takes the photo along", async () => {
    const reader = await person("left-behind");
    const who = await publicSender("gone");
    const id = await mail(reader, who.email);
    await deleteUserAndAllData(who.userId);
    expect(await prisma.profilePhoto.findUnique({ where: { userId: who.userId } })).toBeNull();
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
  });

  it("a data wipe takes the photo and the choice", async () => {
    const who = await publicSender("wiped");
    expect(await purgeAllUserData(who.userId)).toBe("purged");
    expect(await prisma.profilePhoto.findUnique({ where: { userId: who.userId } })).toBeNull();
  });

  it("the export holds the picture and the choice", async () => {
    const who = await publicSender("export");
    const res = await app.inject({
      method: "GET",
      url: "/api/user/me/export",
      headers: { authorization: `Bearer ${who.token}` },
    });
    const { profilePhoto } = res.json();
    expect(profilePhoto).toMatchObject({ hasPhoto: true, sharing: "KLORN", sidePx: 128 });
    expect(profilePhoto.image).toContain("data:image/jpeg;base64,");
  });
});
