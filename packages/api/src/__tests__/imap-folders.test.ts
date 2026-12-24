/**
 * Which folder may receive a message Klorn trashes or archives (step B2 of
 * docs/providers/unified-platform-plan.md).
 *
 * Mail in the wrong folder is worse than no move, so a destination is used only
 * when its role is trustworthy: a SPECIAL-USE flag the server reported
 * (`specialUseSource` "extension", or the caller's own "user" hint), or, when
 * nothing is flagged, one exact top-level name that the mailbox really lists.
 * imapflow 1.7.0 also reports its looser name guesses as source "name", which
 * proves nothing. No trustworthy folder means the action is unsupported there.
 */

import { describe, expect, it } from "vitest";
import { type FolderEntry, findTrustedFolder } from "../mail/providers/imap-folders.js";

const folder = (over: Partial<FolderEntry> & { path: string }): FolderEntry => ({
  name: over.path.split("/").pop() ?? over.path,
  delimiter: "/",
  flags: new Set<string>(),
  ...over,
});

const INBOX = folder({ path: "INBOX" });

describe("findTrustedFolder", () => {
  it("trusts a folder the server flagged with the role (SPECIAL-USE)", () => {
    const trash = folder({
      path: "Deleted Messages",
      specialUse: "\\Trash",
      specialUseSource: "extension",
    });
    expect(findTrustedFolder([INBOX, trash], "\\Trash")).toBe("Deleted Messages");
  });

  it("finds the archive role the same way", () => {
    const archive = folder({
      path: "Archive",
      specialUse: "\\Archive",
      specialUseSource: "extension",
    });
    expect(findTrustedFolder([INBOX, archive], "\\Archive")).toBe("Archive");
  });

  it("trusts the caller's own hint", () => {
    const trash = folder({ path: "Bin", specialUse: "\\Trash", specialUseSource: "user" });
    expect(findTrustedFolder([trash], "\\Trash")).toBe("Bin");
  });

  it("uses an exact folder name when the server flags nothing", () => {
    const unflagged = [
      INBOX,
      folder({ path: "Sent Messages", specialUse: "\\Sent", specialUseSource: "name" }),
      folder({ path: "Deleted Messages", specialUse: "\\Trash", specialUseSource: "name" }),
      folder({ path: "INBOX/Archive", specialUse: "\\Archive", specialUseSource: "name" }),
      folder({ path: "스팸메일함" }),
    ];
    expect(findTrustedFolder(unflagged, "\\Trash")).toBe("Deleted Messages");
    expect(findTrustedFolder(unflagged, "\\Archive")).toBe("INBOX/Archive");
    expect(findTrustedFolder(unflagged, "\\Junk")).toBe("스팸메일함");
    expect(findTrustedFolder(unflagged, "\\Sent")).toBe("Sent Messages");
  });

  it("never lets a name override a flag, or a folder the user nested", () => {
    const flagged = folder({
      path: "Bin",
      specialUse: "\\Trash",
      specialUseSource: "extension",
    });
    const named = folder({ path: "Trash" });
    expect(findTrustedFolder([named, flagged], "\\Trash")).toBe("Bin");
    const gone = { ...flagged, flags: new Set(["\\NonExistent"]) };
    expect(findTrustedFolder([named, gone], "\\Trash")).toBeNull();
    expect(findTrustedFolder([folder({ path: "Clients/Archive" })], "\\Archive")).toBeNull();
  });

  it("does not use a loose name guess, two matching names, or a name with another role", () => {
    const loose = folder({ path: "Trash Mail", specialUse: "\\Trash", specialUseSource: "name" });
    expect(findTrustedFolder([loose], "\\Trash")).toBeNull();
    const two = [folder({ path: "Trash" }), folder({ path: "Deleted Messages" })];
    expect(findTrustedFolder(two, "\\Trash")).toBeNull();
    const other = folder({ path: "Archive", specialUse: "\\All", specialUseSource: "extension" });
    expect(findTrustedFolder([other], "\\Archive")).toBeNull();
  });

  it("does not use a folder that cannot be selected", () => {
    const noselect = folder({
      path: "Trash",
      specialUse: "\\Trash",
      specialUseSource: "extension",
      flags: new Set(["\\Noselect"]),
    });
    const nonexistent = folder({
      path: "Trash2",
      specialUse: "\\Trash",
      specialUseSource: "extension",
      flags: new Set(["\\NonExistent"]),
    });
    expect(findTrustedFolder([noselect], "\\Trash")).toBeNull();
    expect(findTrustedFolder([nonexistent], "\\Trash")).toBeNull();
  });

  it("does not mix the two roles", () => {
    const trash = folder({ path: "Trash", specialUse: "\\Trash", specialUseSource: "extension" });
    expect(findTrustedFolder([trash], "\\Archive")).toBeNull();
  });

  it("is null when the mailbox has no such folder", () => {
    expect(findTrustedFolder([INBOX], "\\Trash")).toBeNull();
    expect(findTrustedFolder([], "\\Archive")).toBeNull();
  });

  it("refuses to guess when two trusted folders claim the same role", () => {
    const a = folder({ path: "Trash", specialUse: "\\Trash", specialUseSource: "extension" });
    const b = folder({ path: "Bin", specialUse: "\\Trash", specialUseSource: "extension" });
    expect(findTrustedFolder([a, b], "\\Trash")).toBeNull();
  });

  it("never offers INBOX as a destination", () => {
    const odd = folder({ path: "INBOX", specialUse: "\\Archive", specialUseSource: "extension" });
    expect(findTrustedFolder([odd], "\\Archive")).toBeNull();
  });

  it("keeps a nested path whole", () => {
    const nested = folder({
      path: "INBOX/Archive",
      name: "Archive",
      specialUse: "\\Archive",
      specialUseSource: "extension",
    });
    expect(findTrustedFolder([nested], "\\Archive")).toBe("INBOX/Archive");
  });

  it("applies the same rules to the read-only lookup roles (\\All, \\Sent, \\Junk)", () => {
    for (const role of ["\\All", "\\Sent", "\\Junk"] as const) {
      const flagged = folder({ path: `x${role}`, specialUse: role, specialUseSource: "extension" });
      const guessed = folder({ path: `y${role}`, specialUse: role, specialUseSource: "name" });
      const inbox = folder({ path: "INBOX", specialUse: role, specialUseSource: "extension" });
      expect(findTrustedFolder([inbox, guessed, flagged], role)).toBe(`x${role}`);
      expect(findTrustedFolder([inbox, guessed], role)).toBeNull();
    }
  });
});
