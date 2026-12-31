/**
 * Who may see a profile photo. Pure, and decided on every read from the rows as
 * they are, so a changed choice, a lowered company limit, a leave, a removal or
 * an ended plan counts at once and nothing has to be rewritten when it happens.
 *
 * Photos exist only between people of companies on the team plan, as in a
 * company's own chat. "Company" below always means one on the plan (company.ts):
 *
 *   - NONE: nobody. COMPANY: people of the same company. KLORN: people of other
 *     companies on the plan too, never someone without a company.
 *   - The company's owner sets the widest choice (Organization.photoSharing).
 *     The person may choose something narrower, never wider.
 *   - Never chosen: people of the company. Without a company: nobody.
 *   - A choice counts only in the company it was made in, so nobody goes on
 *     sharing widely after changing companies. "Nobody" counts everywhere.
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
  if (!company) return "NONE";
  const madeHere = choice?.sharingOrgId === company.orgId ? choice.sharing : null;
  return narrower(madeHere ?? "COMPANY", company.limit);
}

/** What the person can choose now, narrowest first. */
export function sharingOptions(company: CompanyLimit | null): PhotoSharing[] {
  if (!company) return [];
  return PHOTO_SHARING.filter((option) => WIDTH[option] <= WIDTH[company.limit]);
}

export interface PhotoOwner {
  userId: string;
  choice: SharingChoice;
  company: CompanyLimit | null;
}

/** Whether this viewer sees the owner's photo; `orgId` is the viewer's company. The owner always does. */
export function mayViewPhoto(
  viewer: { userId: string; orgId: string | null },
  owner: PhotoOwner,
): boolean {
  if (viewer.userId === owner.userId) return true;
  if (viewer.orgId === null) return false;
  const sharing = effectiveSharing(owner.choice, owner.company);
  if (sharing === "KLORN") return true;
  return sharing === "COMPANY" && viewer.orgId === owner.company?.orgId;
}
