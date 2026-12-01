/**
 * The reader's htmlBody rehydrate stays wired.
 *
 * routes/email.ts reads the stored HTML in two places — the plain-text
 * projection and the sanitized render — and both must see the REHYDRATED
 * value, not `dbEmail.htmlBody`. Reverting either one to the raw column is
 * silent: a pruned mail simply renders as plain text, which is also the
 * correct output for genuinely-plain mail, so nothing looks broken.
 *
 * This is a source guard, not a behavioural test. It cannot prove the fetch
 * works (html-body-prune.test.ts covers that); it proves the detail route
 * still asks for it and still uses the answer.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(new URL("../routes/email.ts", import.meta.url), "utf-8");

/** The GET /:id detail handler: from the row load to the end of its payload. */
function detailHandler(): string {
  const start = SOURCE.indexOf(
    "const dbEmail = await prisma.emailMessage.findFirst({\n      where: { userId: uid, OR: [{ id }, { gmailId: id }] },",
  );
  expect(start, "the detail route's row load moved — update this guard").toBeGreaterThan(-1);
  const end = SOURCE.indexOf("\n  });", start);
  return SOURCE.slice(start, end);
}

describe("email detail route — htmlBody rehydrate wiring", () => {
  it("asks for the rehydrated body", () => {
    expect(detailHandler()).toContain("await rehydrateHtmlBody(uid, dbEmail)");
  });

  it("serves the rehydrated body, not the stored column", () => {
    const handler = detailHandler();
    expect(handler).toContain("serveBody(dbEmail.body, htmlBody,");
    expect(handler).not.toContain("serveBody(dbEmail.body, dbEmail.htmlBody,");
  });

  it("renders the rehydrated body, not the stored column", () => {
    const handler = detailHandler();
    expect(handler).toContain("renderableEmailHtmlFor(dbEmail.body, htmlBody)");
    expect(handler).not.toContain("renderableEmailHtmlFor(dbEmail.body, dbEmail.htmlBody)");
  });

  it("imports the rehydrate from its own module", () => {
    expect(SOURCE).toContain('import { rehydrateHtmlBody } from "../mail/html-body-prune.js";');
  });
});
