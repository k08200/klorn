/**
 * "Copy code" on a notification or the in-app banner: ask the server for the
 * mail's sign-in code, signed in, and put it on the clipboard. The code lives
 * only between those two calls — never in the push, a URL, a log, storage or
 * on the screen.
 */
import { ApiError } from "../api/client";

/** gone: the server has no code to give any more (404); failed: no answer, or no clipboard. */
export type CopyCodeResult = "copied" | "gone" | "failed";

const running = new Set<string>();

/** Null when a copy for the same mail is already on its way (a double tap). */
export async function copyCodeOf(
  emailId: string,
  read: (emailId: string) => Promise<{ code: string }>,
  write: (code: string) => Promise<void>,
): Promise<CopyCodeResult | null> {
  if (running.has(emailId)) return null;
  running.add(emailId);
  try {
    const { code } = await read(emailId);
    if (typeof code !== "string" || !code) return "failed";
    await write(code);
    return "copied";
  } catch (err) {
    return err instanceof ApiError && err.status === 404 ? "gone" : "failed";
  } finally {
    running.delete(emailId);
  }
}
