/**
 * Who may see a profile photo. Pure, and decided on every read from the rows as
 * they are, so a changed choice, a lowered company limit, a leave or a removal
 * counts at once and nothing has to be rewritten when it happens.
 *
 *   - The company's owner sets the widest choice (Organization.photoSharing).
 *   - The person may choose something narrower, never wider.
 *   - Never chosen: people of the company; without a company, nobody.
 *   - A choice counts only in the company it was made in (or without one). A
 *     person who shared with every Klorn user under one company does not go on
 *     doing so after leaving it. "Nobody" counts everywhere.
 *
 * Membership counts whatever TEAMS_ENABLED says: the flag closes the
 * organization pages, and closing them must not lift an owner's limit.
 */

import type { PhotoSharing } from "@prisma/client";

export const PHOTO_SHARING = ["NONE", "COMPANY", "KLORN"] as const satisfies PhotoSharing[];

const WIDTH: Record<PhotoSharing, number> = { NONE: 0, COMPANY: 1, KLORN: 2 };

export function normalizePhotoSharing(value: unknown): PhotoSharing | null {
  return PHOTO_SHARING.includes(value as PhotoSharing) ? (value as PhotoSharing) : null;
}

export interface SharingChoice {
  sharing: PhotoSharing | null;
  sharingOrgId: string | null;
}

export interface CompanyLimit {
  orgId: string;
  limit: PhotoSharing;
}

const narrower = (a: PhotoSharing, b: PhotoSharing) => (WIDTH[a] <= WIDTH[b] ? a : b);

/** Who sees the photo in fact. */
export function effectiveSharing(
  choice: SharingChoice | null,
  company: CompanyLimit | null,
): PhotoSharing {
  if (choice?.sharing === "NONE") return "NONE";
  const madeHere = choice?.sharing && choice.sharingOrgId === (company?.orgId ?? null);
  if (!company) return madeHere && choice.sharing === "KLORN" ? "KLORN" : "NONE";
  return narrower(madeHere && choice.sharing ? choice.sharing : "COMPANY", company.limit);
}

/** What the person can choose now, narrowest first. */
export function sharingOptions(company: CompanyLimit | null): PhotoSharing[] {
  if (!company) return ["NONE", "KLORN"];
  return PHOTO_SHARING.filter((option) => WIDTH[option] <= WIDTH[company.limit]);
}

export interface PhotoOwner {
  userId: string;
  choice: SharingChoice;
  company: CompanyLimit | null;
}

/** Whether this viewer sees the owner's photo. The owner always does. */
export function mayViewPhoto(
  viewer: { userId: string; orgId: string | null },
  owner: PhotoOwner,
): boolean {
  if (viewer.userId === owner.userId) return true;
  const sharing = effectiveSharing(owner.choice, owner.company);
  if (sharing === "KLORN") return true;
  return sharing === "COMPANY" && viewer.orgId !== null && viewer.orgId === owner.company?.orgId;
}
