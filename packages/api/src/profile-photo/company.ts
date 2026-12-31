/**
 * The company a person's photo belongs to: the organization they are in, while
 * its team subscription is active. Profile photos exist only inside companies on
 * the team plan, so an organization without one is no company here, and neither
 * is any while TEAMS_ENABLED (the plan's kill switch) is closed to the person.
 * Everyone in the organization counts, seat or not: the company is the customer.
 */

import type { PhotoSharing } from "@prisma/client";
import { profilePhotosOpenTo, teamsOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { seatsActive } from "../org/effective-tier.js";
import { logDbFailure } from "../report-db-failure.js";

export interface PhotoCompany {
  orgId: string;
  name: string;
  /** The owner's ceiling for the members' photos. */
  limit: PhotoSharing;
}

/** The companies of these people, by person; absent without one on the plan. One query. */
export async function photoCompaniesOf(
  userIds: readonly string[],
): Promise<Map<string, PhotoCompany>> {
  const open = userIds.filter((id) => teamsOpenTo(id));
  if (open.length === 0) return new Map();
  const memberships = await prisma.orgMembership.findMany({
    where: { userId: { in: open } },
    select: {
      userId: true,
      orgId: true,
      org: { select: { name: true, photoSharing: true, subscriptionStatus: true } },
    },
  });
  return new Map(
    memberships
      .filter(({ org }) => seatsActive(org.subscriptionStatus))
      .map(({ userId, orgId, org }) => [
        userId,
        { orgId, name: org.name, limit: org.photoSharing },
      ]),
  );
}

export async function photoCompanyOf(userId: string): Promise<PhotoCompany | null> {
  return (await photoCompaniesOf([userId])).get(userId) ?? null;
}

/**
 * `user.profilePhotos` on GET /api/auth/me: a company on the plan, or a photo
 * left from before (the company's plan ended, or the person left it), which its
 * owner must still be able to remove. A failed look-up hides the feature; it
 * never fails the sign-in.
 */
export async function profilePhotosShownTo(userId: string): Promise<boolean> {
  if (!profilePhotosOpenTo(userId)) return false;
  try {
    if (await photoCompanyOf(userId)) return true;
    const row = await prisma.profilePhoto.findUnique({
      where: { userId },
      select: { version: true },
    });
    return Boolean(row?.version);
  } catch (err) {
    logDbFailure("[PROFILE-PHOTO] could not tell whether photos are open", err, {
      level: "error",
      ids: { userId },
    });
    return false;
  }
}
