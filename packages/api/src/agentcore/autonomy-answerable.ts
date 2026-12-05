/**
 * Who an approval can never do anything for (epic #1844): the unattended
 * guards always refuse the user's own addresses and machine senders
 * (unattended-reply-guards.ts). One rule for the suggestions and for a typed
 * address, so nobody is listed as allowed whom Klorn will never answer. The
 * guards stay the gate; this only keeps the approvals honest. Read-only.
 */

import { loadOwnAddresses } from "../pim/coattendance/coattendance-store.js";
import { isMachineOrListMail } from "./unattended-reply-guards.js";

/** A check for normalized addresses, with the user's own addresses loaded once. */
export async function loadNeverAnswered(userId: string): Promise<(address: string) => boolean> {
  const own = await loadOwnAddresses(userId);
  return (address) => own.has(address) || isMachineOrListMail({ from: address });
}
