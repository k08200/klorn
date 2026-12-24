import { describe, expect, it } from "vitest";
import { createMockTransport, MOCK_TOKEN } from "./transport";

const HANGUL = /\p{Script=Hangul}/u;

/** What the store screenshots read (store-pack/capture/store-shots.spec.ts). */
const STORE_READS = [
  "/api/auth/me",
  "/api/inbox/firewall",
  "/api/today/needs-you",
  "/api/email/inboxes",
  "/api/email",
  "/api/email/email-att-push-1",
  "/api/email/email-att-push-1/reader-context",
  "/api/email/email-att-push-1/thread-brief",
  "/api/email/email-att-push-1/sender-dossier",
  "/api/calendar",
  "/api/chat/pending-actions",
  "/api/orgs/current",
  "/api/orgs/current/members",
  "/api/teams",
];

function read(path: string, content?: "ko" | "en"): Promise<string> {
  const mock = createMockTransport({
    scenario: () => "default",
    now: () => Date.parse("2026-10-16T01:28:00Z"),
    content,
  });
  return mock(`https://mock.klorn.invalid${path}`, {
    headers: { Authorization: `Bearer ${MOCK_TOKEN}` },
  }).then((res) => {
    expect(res.status).toBe(200);
    return res.text();
  });
}

describe("mock content in English", () => {
  it.each(STORE_READS)("%s has no Korean", async (path) => {
    expect(await read(path, "en")).not.toMatch(HANGUL);
  });

  it("changes text only: ids, lanes, times and addresses stay", async () => {
    const pick = (body: string) =>
      (JSON.parse(body).emails as Array<Record<string, unknown>>).map((e) => [
        e.id,
        e.tier,
        e.date,
        e.senderEmail,
        e.isRead,
      ]);
    expect(pick(await read("/api/email", "en"))).toEqual(pick(await read("/api/email")));
  });

  it("is Korean unless asked", async () => {
    expect(await read("/api/email")).toContain("박서연 · 한빛파트너스");
  });
});
