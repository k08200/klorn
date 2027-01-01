/**
 * When the background schedulers start after boot.
 *
 * A Render deploy runs the old and the new instance side by side for a few
 * seconds. If every scheduler of the new one fires its first tick the moment
 * the server listens, their queries meet the old instance's pool on Supabase's
 * session pooler (15 clients) and are refused with EMAXCONNSESSION — surfacing
 * as PrismaClientUnknownRequestError in REMINDER, PROACTIVE, GITHUB-PURGE and
 * skipped user cycles. supavisor_logs show it at every deploy on 2026-12-18
 * (11:11, 11:19, 11:25, 11:37, 11:47 UTC), 2–10 refusals each.
 *
 * Render stops the old instance about 5 s after the new one listens, so the
 * schedulers start BOOT_DELAY_MIN_MS–BOOT_DELAY_MAX_MS after listen, with
 * jitter. Only the start moves: each scheduler keeps its own interval. The
 * reminder scheduler checks once at start, so its first check stays within
 * 60 s of boot and no reminder due at boot slips past its window.
 */
export const BOOT_DELAY_MIN_MS = 30_000;
export const BOOT_DELAY_MAX_MS = 45_000;

/** The delay for this boot: a whole number of ms in [MIN, MAX]. */
export function bootSchedulerDelayMs(random: () => number = Math.random): number {
  const raw = random();
  const r = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1) : 0.5;
  return BOOT_DELAY_MIN_MS + Math.round(r * (BOOT_DELAY_MAX_MS - BOOT_DELAY_MIN_MS));
}
