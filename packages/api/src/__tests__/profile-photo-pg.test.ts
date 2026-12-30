import { randomUUID } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of profile photos through the real routes and sessions
// (routes/profile-photo.ts), with the in-memory object store. Made-up people and
// mails only. Skipped unless KLORN_TEST_PG_URL points at a migrated database.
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
import { clearPhotoCache, sweepRetiredPhotos } from "../profile-photo/photo-store.js";
import { registerApiRoutes } from "../register-api-routes.js";
import { SENDER_PHOTOS_RATE_LIMIT } from "../routes/profile-photo.js";
import { MemoryObjectStore } from "../storage/memory-store.js";
import { setObjectStoreForTests } from "../storage/runtime.js";
import { deleteUserAndAllData, purgeAllUserData } from "../user-deletion.js";
import { jpeg, PLACE_DATA, webp } from "./helpers/tiny-photos.js";

const describePg = url ? describe : describe.skip;
const createdUsers: string[] = [];
const createdOrgs: string[] = [];
let app: FastifyInstance;
let store: MemoryObjectStore;

interface Session {
  userId: string;
  email: string;
  token: string;
}

async function person(label: string, verified = true): Promise<Session> {
  const email = `${label}-${randomUUID()}@${label}.test`;
  const user = await prisma.user.create({ data: { email, name: label, emailVerified: verified } });
  createdUsers.push(user.id);
  const token = signToken({ userId: user.id, email });
  await registerDevice(user.id, token, { deviceType: "web" });
  return { userId: user.id, email, token };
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

async function share(who: Session, sharing: string) {
  const res = await call(who, "PATCH", "/sharing", { sharing });
  expect(res.statusCode, res.body).toBe(200);
}

async function company(limit: "NONE" | "COMPANY" | "KLORN", owner: Session, members: Session[]) {
  const org = await prisma.organization.create({
    data: {
      name: "Acme",
      slug: `acme-${randomUUID()}`.slice(0, 48),
      photoSharing: limit,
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

/** A person with a photo every Klorn user may see. */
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
  process.env.OBJECT_STORAGE_ENABLED = "true";
  process.env.TEAMS_ENABLED = "true";
  delete process.env.ROLLOUT_COHORT_USER_IDS;
  store = new MemoryObjectStore();
  setObjectStoreForTests(store);
  clearPhotoCache();
  clearCautions();
});

afterAll(async () => {
  if (!url) return;
  for (const name of ["PROFILE_PHOTOS_ENABLED", "OBJECT_STORAGE_ENABLED", "TEAMS_ENABLED"]) {
    delete process.env[name];
  }
  setObjectStoreForTests(null);
  await app.close();
  await prisma.organization.deleteMany({ where: { id: { in: createdOrgs } } });
  await prisma.storagePurge.deleteMany({ where: { userId: { in: createdUsers } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
  await prisma.$disconnect();
});

describePg("the switch", () => {
  it("answers the default 404 while the flag or object storage is off", async () => {
    const who = await person("dark");
    for (const [name, value] of [
      ["PROFILE_PHOTOS_ENABLED", "false"],
      ["OBJECT_STORAGE_ENABLED", "false"],
    ] as const) {
      process.env.PROFILE_PHOTOS_ENABLED = "true";
      process.env.OBJECT_STORAGE_ENABLED = "true";
      process.env[name] = value;
      for (const session of [who, null]) {
        const res = await call(session, "GET", "");
        expect(res.statusCode).toBe(404);
        expect(res.json().message).toBe("Route GET:/api/profile-photo not found");
      }
    }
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
      sharing: { current: "NONE", options: ["NONE", "KLORN"], company: null },
      addresses: [who.email],
    });
    const res = await call(who, "PUT", "", webp(), "image/webp");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const view = res.json();
    expect(view.hasPhoto).toBe(true);
    // A new photo is shared with nobody until the person says so.
    expect(view.sharing.current).toBe("NONE");
    const [type, data] = view.image.split(";base64,");
    expect(type).toBe("data:image/webp");
    expect(Buffer.from(data, "base64").includes(PLACE_DATA)).toBe(false);
    expect(store.keys()).toHaveLength(1);
    expect(store.keys()[0]).toContain(`u/${who.userId}/avatar/`);
    expect(res.body).not.toContain("/avatar/");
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

  it("keeps one object: replacing and removing delete the old one, the choice stays", async () => {
    const who = await publicSender("replace");
    const first = store.keys();
    await upload(who, jpeg({ seed: 9 }));
    expect(store.keys()).toHaveLength(1);
    expect(store.keys()).not.toEqual(first);
    const removed = (await call(who, "DELETE", "")).json();
    expect(removed).toMatchObject({ hasPhoto: false, image: null, sharing: { current: "KLORN" } });
    expect(store.keys()).toEqual([]);
    expect((await call(who, "DELETE", "")).statusCode).toBe(200);
  });

  it("two uploads at once leave exactly the object the row names", async () => {
    const who = await person("race");
    await Promise.all([1, 2, 3, 4].map((seed) => upload(who, jpeg({ seed }))));
    const row = await prisma.profilePhoto.findUniqueOrThrow({ where: { userId: who.userId } });
    expect(store.keys()).toEqual([row.storageKey]);
    expect(row.retiredKeys).toEqual([]);
  });

  it("hides a removed photo even when the bucket refuses, and the sweep deletes it later", async () => {
    const reader = await person("reader");
    const who = await publicSender("stuck");
    const id = await mail(reader, who.email);
    const refuse = vi.spyOn(store, "deleteObject").mockRejectedValue(new Error("bucket down"));
    expect((await call(who, "DELETE", "")).json().hasPhoto).toBe(false);
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
    expect(store.keys()).toHaveLength(1);
    refuse.mockRestore();
    expect(await sweepRetiredPhotos()).toBeGreaterThan(0);
    expect(store.keys()).toEqual([]);
  });

  it("refuses an upload while the account's objects are being deleted", async () => {
    const who = await person("purging");
    const now = new Date();
    await prisma.storagePurge.create({
      data: { userId: who.userId, requestedAt: now, nextAttemptAt: now },
    });
    const res = await call(who, "PUT", "", jpeg(), "image/jpeg");
    expect([res.statusCode, res.json().code]).toEqual([503, "PHOTO_UNAVAILABLE"]);
    expect(store.keys()).toEqual([]);
  });
});

describePg("the two levels", () => {
  it("offers a person without a company no company choice", async () => {
    const who = await person("solo");
    const res = await call(who, "PATCH", "/sharing", { sharing: "COMPANY" });
    expect([res.statusCode, res.json().code]).toEqual([409, "SHARING_NEEDS_COMPANY"]);
    expect((await call(who, "PATCH", "/sharing", { sharing: "ALL" })).statusCode).toBe(400);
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
    for (const secret of [a.userId, a.email, "avatar/"]) expect(text).not.toContain(secret);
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

  it("gives initials, not an error, while the bucket is down", async () => {
    const reader = await person("outage");
    const sender = await publicSender("away");
    const id = await mail(reader, sender.email);
    clearPhotoCache();
    vi.spyOn(store, "getObject").mockRejectedValueOnce(new Error("bucket down"));
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
    expect(Object.keys((await photosOf(reader, [id])).photos)).toEqual([id]);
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
  it("the account takes the photo and its object along", async () => {
    const reader = await person("left-behind");
    const who = await publicSender("gone");
    const id = await mail(reader, who.email);
    await deleteUserAndAllData(who.userId);
    expect(store.keys()).toEqual([]);
    expect(await prisma.profilePhoto.findUnique({ where: { userId: who.userId } })).toBeNull();
    expect(await photosOf(reader, [id])).toEqual(NOTHING);
  });

  it("a data wipe takes the photo, its object and the choice", async () => {
    const who = await publicSender("wiped");
    expect(await purgeAllUserData(who.userId)).toBe("purged");
    expect(store.keys()).toEqual([]);
    expect(await prisma.profilePhoto.findUnique({ where: { userId: who.userId } })).toBeNull();
  });

  it("the export holds the picture and the choice, and no storage key", async () => {
    const who = await publicSender("export");
    const res = await app.inject({
      method: "GET",
      url: "/api/user/me/export",
      headers: { authorization: `Bearer ${who.token}` },
    });
    const { profilePhoto } = res.json();
    expect(profilePhoto).toMatchObject({ hasPhoto: true, sharing: "KLORN", sidePx: 128 });
    expect(profilePhoto.image).toContain("data:image/jpeg;base64,");
    expect(JSON.stringify(profilePhoto)).not.toContain("/avatar/");
  });
});
