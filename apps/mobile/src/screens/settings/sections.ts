/** Which settings sections are open: a hidden row's address must not open its screen either. */
import type { MeUser } from "../../api/wire";

/** Blocked senders: the build has it (VITE_SPAM_BLOCK) and the server does (SENDER_BLOCK_ENABLED). */
export function blockedSendersOpen(
  inBuild: boolean,
  user: Pick<MeUser, "senderBlock"> | undefined,
): boolean {
  return inBuild && user?.senderBlock === true;
}
