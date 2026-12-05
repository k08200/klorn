/**
 * docs/design/mail-cleanup-actions.md (PR2): IMAP "report spam" is a UID MOVE
 * into the account's flagged \Junk folder, recorded (role JUNK) and undone
 * exactly like trash and archive; with no trusted \Junk folder it is unsupported.
 * Never a permanent delete.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeDb } from "./helpers/fake-db.js";
import { fakeServer } from "./helpers/fake-imap-server.js";
import { deliver, idOf, localIds, NAVER, newDb, USER } from "./helpers/imap-move-harness.js";

let db: FakeDb;

vi.mock("imapflow", async () => ({
  ImapFlow: (await import("./helpers/fake-imap-server.js")).FakeImapFlow,
}));
vi.mock("../db.js", async () => {
  const { fakePrismaClient } = await import("./helpers/fake-db.js");
  const prisma = fakePrismaClient(() => db);
  return { prisma, db: prisma };
});
vi.mock("../crypto-tokens.js", () => ({ decryptToken: () => "app-pw" }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { imapMoveActions } = await import("../mail/providers/imap-moves.js");
const { resetImapSessionState } = await import("../mail/providers/imap-session.js");

const naver = imapMoveActions("NAVER");
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const moveCommands = () => fakeServer.commands.filter((c) => c.includes("MOVE"));

beforeEach(() => {
  fakeServer.reset();
  db = newDb();
  resetImapSessionState();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await flush();
  expect(fakeServer.destructiveCommands).toEqual([]);
  expect(fakeServer.openLocks).toBe(0);
  vi.restoreAllMocks();
});

describe("IMAP report spam", () => {
  it("moves the message to the flagged Junk folder, records it and removes the local row", async () => {
    fakeServer.addFolder("Junk", 4000n, { specialUse: "\\Junk", specialUseSource: "extension" });
    const id = deliver(db, NAVER, 101);

    expect(await naver.markSpam(USER, id, NAVER.rowId)).toEqual({ success: true });
    expect(moveCommands()).toEqual(["UID MOVE 101 Junk"]);
    expect(fakeServer.uidsIn("Junk")).toEqual([1]);
    expect(db.tables.imapMovedMessage?.[0]).toMatchObject({ role: "JUNK", folderPath: "Junk" });
    expect(localIds(db)).toEqual([]);
  });

  it("not spam moves it back to INBOX under its NEW id", async () => {
    fakeServer.addFolder("Junk", 4000n, { specialUse: "\\Junk", specialUseSource: "extension" });
    const id = deliver(db, NAVER, 101);
    await naver.markSpam(USER, id, NAVER.rowId);
    fakeServer.commands = [];

    expect(await naver.unmarkSpam(USER, id, NAVER.rowId)).toEqual({
      success: true,
      restoredMessageId: idOf(NAVER, 102),
    });
    expect(moveCommands()).toEqual(["UID MOVE 1 INBOX"]);
    expect(fakeServer.uidsIn("Junk")).toEqual([]);
  });

  it("is unsupported without a trusted Junk folder, and moves nothing", async () => {
    const id = deliver(db, NAVER, 101);
    const result = await naver.markSpam(USER, id, NAVER.rowId);
    expect("unsupported" in result).toBe(true);
    expect(moveCommands()).toEqual([]);
    expect(localIds(db)).toEqual([id]);
  });
});
