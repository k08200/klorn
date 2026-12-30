/**
 * The photos of the senders of mails the asking user has (a page of mails in
 * one request, a fixed number of queries whatever its length).
 *
 * A photo is answered only when ALL of this holds:
 *   - the mail is the asking user's own, and not in spam;
 *   - the receiving server's stored verdict says DMARC passed for the From
 *     domain (EmailMessage.dmarcPass). No verdict (Outlook, IMAP, older mail)
 *     is not a pass;
 *   - exactly one person has proven to own that address (proven-addresses.ts),
 *     and it is not the asking user;
 *   - that person's choice, under their company's limit, includes this user;
 *   - the mail carries no caution (mail/mail-caution.ts).
 *
 * Anything else is absent from the answer without a reason, so the answer never
 * says that an address uses Klorn. No log line names an address either.
 */

import type { SenderPhotosResponse } from "@klorn/contract";
import { profilePhotosOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { extractEmailAddress } from "../mail/email-address.js";
import { cautionedAmong } from "../mail/mail-caution.js";
import { readPhotos } from "./photo-store.js";
import { provenOwnersOf } from "./proven-addresses.js";
import { mayViewPhoto } from "./sharing.js";

/** Mails one request may name: a page of the mail list. */
export const MAX_SENDER_PHOTO_MAILS = 50;

interface ProvenMail {
  id: string;
  sender: string;
  receivedAt: Date;
}

async function provenMails(userId: string, emailIds: readonly string[]): Promise<ProvenMail[]> {
  const rows = await prisma.emailMessage.findMany({
    where: {
      id: { in: [...emailIds] },
      userId,
      dmarcPass: true,
      NOT: { labels: { has: "SPAM" } },
    },
    select: { id: true, from: true, receivedAt: true },
  });
  return rows
    .map((row) => ({
      id: row.id,
      sender: extractEmailAddress(row.from).toLowerCase(),
      receivedAt: row.receivedAt,
    }))
    .filter((mail) => mail.sender.includes("@"));
}

interface VisiblePhoto {
  userId: string;
  storageKey: string;
  contentType: string;
  version: string;
}

/** The photos among these people's that this user may see, by person. */
async function visiblePhotos(
  viewerId: string,
  ownerIds: readonly string[],
): Promise<Map<string, VisiblePhoto>> {
  const visible = new Map<string, VisiblePhoto>();
  const open = ownerIds.filter((id) => profilePhotosOpenTo(id));
  if (open.length === 0) return visible;
  const [rows, memberships] = await Promise.all([
    prisma.profilePhoto.findMany({
      where: { userId: { in: open }, storageKey: { not: null } },
      select: {
        userId: true,
        storageKey: true,
        contentType: true,
        version: true,
        sharing: true,
        sharingOrgId: true,
      },
    }),
    prisma.orgMembership.findMany({
      where: { userId: { in: [...open, viewerId] } },
      select: { userId: true, orgId: true, org: { select: { photoSharing: true } } },
    }),
  ]);
  const companies = new Map(
    memberships.map((m) => [m.userId, { orgId: m.orgId, limit: m.org.photoSharing }]),
  );
  const viewer = { userId: viewerId, orgId: companies.get(viewerId)?.orgId ?? null };
  for (const row of rows) {
    const { userId, storageKey, contentType, version } = row;
    if (!storageKey || !contentType || !version) continue;
    const owner = { userId, choice: row, company: companies.get(userId) ?? null };
    if (mayViewPhoto(viewer, owner)) {
      visible.set(userId, { userId, storageKey, contentType, version });
    }
  }
  return visible;
}

/**
 * `known`: image ids the client still holds; those are named again without
 * their bytes.
 */
export async function senderPhotosFor(
  viewerId: string,
  emailIds: readonly string[],
  known: readonly string[] = [],
): Promise<SenderPhotosResponse> {
  const answer: SenderPhotosResponse = { photos: {}, images: {} };
  const mails = await provenMails(viewerId, emailIds);
  if (mails.length === 0) return answer;
  const owners = await provenOwnersOf([...new Set(mails.map((mail) => mail.sender))]);
  const ownerOf = new Map<string, string>();
  for (const [address, held] of owners) {
    const [only] = held;
    // An address two accounts hold (a shared mailbox) is no single person's face.
    // The user's own address is left out: a website's contact form often sends
    // from it under the visitor's name, and theirs is not this face.
    if (only && held.size === 1 && only !== viewerId) ownerOf.set(address, only);
  }
  if (ownerOf.size === 0) return answer;
  const photos = await visiblePhotos(viewerId, [...new Set(ownerOf.values())]);
  const shown = mails.flatMap((mail) => {
    const photo = photos.get(ownerOf.get(mail.sender) ?? "");
    return photo ? [{ mail, photo }] : [];
  });
  if (shown.length === 0) return answer;
  const cautioned = await cautionedAmong(
    viewerId,
    shown.map(({ mail }) => mail),
  );
  const safe = shown.filter(({ mail }) => !cautioned.has(mail.id));
  const held = new Set(known);
  const wanted = new Map(
    safe
      .filter(({ photo }) => !held.has(photo.version))
      .map(({ photo }) => [photo.storageKey, photo] as const),
  );
  const urls = await readPhotos([...wanted.values()]);
  for (const { mail, photo } of safe) {
    const url = urls.get(photo.storageKey);
    if (!url && !held.has(photo.version)) continue;
    answer.photos[mail.id] = photo.version;
    if (url) answer.images[photo.version] = url;
  }
  return answer;
}
