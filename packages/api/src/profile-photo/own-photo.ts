/** A person's own photo and sharing choice (Settings), and what others read of them. */

import type { ProfilePhotoResponse } from "@klorn/contract";
import { profilePhotosOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { ProfilePhotoError } from "./errors.js";
import { checkPhoto } from "./image-check.js";
import { readPhotos, removePhoto, savePhoto } from "./photo-store.js";
import { provenAddressesFor } from "./proven-addresses.js";
import {
  type CompanyLimit,
  effectiveSharing,
  normalizePhotoSharing,
  sharingOptions,
} from "./sharing.js";

async function companyOf(userId: string): Promise<(CompanyLimit & { name: string }) | null> {
  const membership = await prisma.orgMembership.findUnique({
    where: { userId },
    select: { orgId: true, org: { select: { name: true, photoSharing: true } } },
  });
  return membership
    ? {
        orgId: membership.orgId,
        name: membership.org.name,
        limit: membership.org.photoSharing,
      }
    : null;
}

async function imageOf(
  userId: string,
  row: { version: string | null; contentType: string | null } | null,
): Promise<string | null> {
  if (!row?.version || !row.contentType) return null;
  const { version, contentType } = row;
  return (await readPhotos([{ userId, version, contentType }])).get(version) ?? null;
}

export async function ownPhotoView(userId: string): Promise<ProfilePhotoResponse> {
  const [row, company, addresses] = await Promise.all([
    prisma.profilePhoto.findUnique({
      where: { userId },
      select: { version: true, contentType: true, sharing: true, sharingOrgId: true },
    }),
    companyOf(userId),
    provenAddressesFor(userId),
  ]);
  return {
    hasPhoto: Boolean(row?.version),
    image: await imageOf(userId, row),
    sharing: {
      current: effectiveSharing(row, company),
      options: sharingOptions(company),
      company: company ? { name: company.name, limit: company.limit } : null,
    },
    addresses,
  };
}

export async function putOwnPhoto(userId: string, body: unknown): Promise<ProfilePhotoResponse> {
  await savePhoto(userId, checkPhoto(body));
  return ownPhotoView(userId);
}

export async function deleteOwnPhoto(userId: string): Promise<ProfilePhotoResponse> {
  await removePhoto(userId);
  return ownPhotoView(userId);
}

export async function setOwnSharing(userId: string, value: unknown): Promise<ProfilePhotoResponse> {
  const sharing = normalizePhotoSharing(value);
  if (!sharing) throw new ProfilePhotoError(400, "SHARING_INVALID", "Pick who sees your photo.");
  const company = await companyOf(userId);
  if (!sharingOptions(company).includes(sharing)) {
    throw company
      ? new ProfilePhotoError(
          409,
          "SHARING_ABOVE_COMPANY_LIMIT",
          "Your company does not allow sharing this widely.",
        )
      : new ProfilePhotoError(409, "SHARING_NEEDS_COMPANY", "You are not in a company.");
  }
  const choice = { sharing, sharingOrgId: company?.orgId ?? null };
  await prisma.profilePhoto.createMany({ data: [{ userId, ...choice }], skipDuplicates: true });
  await prisma.profilePhoto.updateMany({ where: { userId }, data: choice });
  return ownPhotoView(userId);
}

/**
 * For the member's transparency page: whether people of the organization see
 * this member's photo. Null while photos are closed to the member.
 */
export async function photoSharedWithCompany(userId: string): Promise<boolean | null> {
  if (!profilePhotosOpenTo(userId)) return null;
  const [row, company] = await Promise.all([
    prisma.profilePhoto.findUnique({
      where: { userId },
      select: { version: true, sharing: true, sharingOrgId: true },
    }),
    companyOf(userId),
  ]);
  return Boolean(row?.version) && effectiveSharing(row, company) !== "NONE";
}

/** The person's own export (GET /api/user/me/export): the choice and the picture. */
export async function exportProfilePhoto(userId: string) {
  const row = await prisma.profilePhoto.findUnique({
    where: { userId },
    select: {
      version: true,
      contentType: true,
      sidePx: true,
      sharing: true,
      updatedAt: true,
    },
  });
  if (!row) return null;
  const { version, contentType, ...rest } = row;
  return {
    ...rest,
    hasPhoto: version !== null,
    image: await imageOf(userId, { version, contentType }),
  };
}
