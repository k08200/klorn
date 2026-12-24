/**
 * Which folder may receive a message Klorn trashes or archives (step B2 of
 * docs/providers/unified-platform-plan.md). Same trust model as the Sent and
 * Drafts folders of step B3 (imap-send.ts): mail in the wrong folder is worse
 * than no move.
 *
 * A destination is trusted in two tiers, read from the mailbox's own live LIST:
 *   1. a SPECIAL-USE flag the server reported (`specialUseSource` "extension"), or
 *      the caller's own "user" hint, whatever the folder is called;
 *   2. only when NO folder carries the flag: a folder whose exact name is on the
 *      fixed list for the role, at the top level or directly under INBOX. A mail
 *      service that flags nothing still names these folders itself, and without
 *      this tier delete and archive were unsupported there. A nested folder
 *      ("Clients/Archive") is the user's own and never counts.
 * imapflow 1.7.0 also reports looser name guesses as source "name" (for example
 * "Archive Mail"), so that source alone still proves nothing.
 *
 * The names are candidates, not a claim about any provider: one is used only when
 * the mailbox really lists it. No recorded listing says whether Naver has an
 * archive folder; without one, archive stays unsupported there.
 *
 * When there is no trustworthy folder the action is unsupported on that account,
 * and when two folders claim the same role nothing is guessed. INBOX is never a
 * destination.
 *
 * The same rules pick the folders a stored message is looked for in after it left
 * INBOX (LookupRole, attachment-bytes.ts): read-only, but a folder whose role is a
 * guess is no more trusted there. \All has no exact names.
 */

import type { ImapFlow, ListResponse } from "imapflow";

/** Move destinations. \Junk is "report spam" (mail cleanup PR2). */
export type MoveRole = "\\Trash" | "\\Archive" | "\\Junk";

/** Every role a folder is trusted for: the move destinations plus the read-only lookup roles. */
export type LookupRole = MoveRole | "\\All" | "\\Sent";

/** The part of imapflow's LIST entry the trust rules read. */
export type FolderEntry = Pick<
  ListResponse,
  "path" | "name" | "delimiter" | "flags" | "specialUse" | "specialUseSource"
>;

const UNSELECTABLE_FLAGS = ["\\Noselect", "\\NonExistent"] as const;
const INBOX_PATH = "INBOX";

/** Exact folder names (lowercase, NFKC) that stand for a role when nothing is flagged. */
const TRUSTED_NAMES: Readonly<Record<LookupRole, readonly string[]>> = {
  "\\Trash": ["trash", "deleted messages", "deleted items", "휴지통"],
  "\\Archive": ["archive"],
  "\\All": [],
  "\\Sent": ["sent", "sent messages", "보낸메일함"],
  "\\Junk": ["junk", "spam", "스팸메일함"],
};

function canReceive(folder: FolderEntry): boolean {
  if (folder.path.toUpperCase() === INBOX_PATH) return false;
  return !UNSELECTABLE_FLAGS.some((flag) => folder.flags?.has(flag));
}

/** The server (or the caller's own hint) gives this folder the role. */
function isFlagged(folder: FolderEntry, role: LookupRole): boolean {
  if (folder.specialUse !== role) return false;
  return folder.specialUseSource === "extension" || folder.specialUseSource === "user";
}

/** An exact, top-level name for the role on a folder nothing else claims. */
function isNamed(folder: FolderEntry, role: LookupRole): boolean {
  if (folder.specialUse && folder.specialUse !== role) return false;
  const levels = folder.path.split(folder.delimiter || "/");
  if (levels.length === 2 && levels[0].toUpperCase() === INBOX_PATH) levels.shift();
  if (levels.length !== 1) return false;
  return TRUSTED_NAMES[role].includes(levels[0].trim().normalize("NFKC").toLowerCase());
}

/** The path of the one trusted folder with this role, or null when there is none or it is ambiguous. */
export function findTrustedFolder(
  folders: readonly FolderEntry[],
  role: LookupRole,
): string | null {
  const usable = folders.filter(canReceive);
  const flagged = folders.filter((folder) => isFlagged(folder, role));
  // A flag, even on a folder that cannot be used, is the server's answer: no name overrides it.
  const trusted =
    flagged.length > 0
      ? flagged.filter(canReceive)
      : usable.filter((folder) => isNamed(folder, role));
  return trusted.length === 1 ? trusted[0].path : null;
}

/** Resolves roles against one LIST of the mailbox, asked for at most once per session. */
export interface FolderFinder {
  find(role: MoveRole): Promise<string | null>;
}

export function createFolderFinder(client: ImapFlow): FolderFinder {
  let listing: Promise<FolderEntry[]> | undefined;
  return {
    find: async (role) => {
      listing ??= client.list();
      return findTrustedFolder(await listing, role);
    },
  };
}
