import type { LiveTier } from "./firewall.js";

/** One of the user's own mails to which policy v3 would have given another lane. No mail text. */
export interface LaneBesideItem {
  emailId: string;
  /** ISO instant. */
  receivedAt: string;
  /** The lane the mail was given. */
  v2: LiveTier;
  /** The lane the policy under trial would have given. */
  v3: LiveTier;
  /** The lane the user moved the mail to, or confirmed; null when they did neither. */
  yours: LiveTier | null;
}

/** GET /api/lane-beside (LANE_BESIDE_V2, cohort only) */
export interface LaneBesideResponse {
  items: LaneBesideItem[];
  /** How many days back the list goes. */
  days: number;
  /** More mails differ than are listed. */
  truncated: boolean;
}
