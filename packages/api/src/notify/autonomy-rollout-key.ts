/**
 * Notification.dedupeKey of the once-per-user "choose who Klorn may reply to"
 * notice (autonomy-notices.ts, epic #1844). The row is the memory of having
 * asked, so "Clear all" hides it and never deletes it (background.ts). In its
 * own module so background.ts does not load the suggestions behind the notice.
 */
export const CONSENT_ROLLOUT_DEDUPE_KEY = "autonomy-consent-rollout";
