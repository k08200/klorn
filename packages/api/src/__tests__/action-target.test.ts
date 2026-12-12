import { describe, expect, it } from "vitest";
import { proposalDetailLine, resolveActionTarget } from "../agentcore/action-target.js";

describe("resolveActionTarget", () => {
  it("send_email: recipient and subject, never the body", async () => {
    const label = await resolveActionTarget("send_email", {
      to: "alice@example.com",
      subject: "Q3 contract",
      body: "SECRET BODY TEXT",
    });
    expect(label).toBe("alice@example.com · Q3 contract");
    expect(label).not.toContain("SECRET");
  });

  it("send_email: recipient only when the subject is missing", async () => {
    expect(await resolveActionTarget("send_email", { to: "alice@example.com" })).toBe(
      "alice@example.com",
    );
  });

  it("send_email: accepts a recipient array and caps the shown addresses", async () => {
    const label = await resolveActionTarget("send_email", {
      to: ["a@x.com", "b@x.com", "c@x.com", "d@x.com"],
      subject: "Hi",
    });
    expect(label).toBe("a@x.com, b@x.com, c@x.com +1 · Hi");
  });

  it("send_email: collapses newlines and truncates a long subject", async () => {
    const label = await resolveActionTarget("send_email", {
      to: "a@x.com",
      subject: `line1\nline2 ${"x".repeat(200)}`,
    });
    expect(label).not.toContain("\n");
    expect((label ?? "").length).toBeLessThanOrEqual(120);
    expect(label).toContain("…");
  });

  it("send_email: null when there is no usable recipient", async () => {
    expect(await resolveActionTarget("send_email", { subject: "Hi" })).toBeNull();
    expect(await resolveActionTarget("send_email", { to: 42, subject: "Hi" })).toBeNull();
    expect(await resolveActionTarget("send_email", { to: "   " })).toBeNull();
  });

  it("create_contact: name with email when present", async () => {
    expect(
      await resolveActionTarget("create_contact", { name: "Bob Kim", email: "bob@x.com" }),
    ).toBe("Bob Kim (bob@x.com)");
    expect(await resolveActionTarget("create_contact", { name: "Bob Kim" })).toBe("Bob Kim");
  });

  it("create_event: the event title", async () => {
    expect(await resolveActionTarget("create_event", { summary: "Standup" })).toBe("Standup");
  });

  it("returns null for tools with no target and for unknown tools", async () => {
    expect(await resolveActionTarget("mark_read", { email_id: "e1" })).toBeNull();
    expect(await resolveActionTarget("totally_unknown", { to: "a@x.com" })).toBeNull();
  });

  it("does not throw on malformed args", async () => {
    for (const bad of [null, undefined, "str", 5, [], { to: { nested: true } }]) {
      await expect(
        resolveActionTarget("send_email", bad as unknown as Record<string, unknown>),
      ).resolves.toBeNull();
    }
  });
});

describe("resolveActionTarget: text that can disguise a label", () => {
  it("drops bidi controls and invisible characters from a subject or name", async () => {
    const label = await resolveActionTarget("send_email", {
      to: "alice@example.com",
      subject: "Invoice \u202Efdp.exe\u202C\u200B paid",
    });
    expect(label).toBe("alice@example.com · Invoice fdp.exe paid");
    expect(
      await resolveActionTarget("create_contact", { name: "Bob\u2066\u200F", email: "b@x.com" }),
    ).toBe("Bob (b@x.com)");
  });

  it("turns other control characters into spaces", async () => {
    expect(
      await resolveActionTarget("send_email", { to: "a@x.com", subject: "One\u0007Two\u0000" }),
    ).toBe("a@x.com · One Two");
  });
});

describe("proposalDetailLine", () => {
  const args = { to: "alice@example.com", subject: "Q3", body: "Can we meet Tuesday?" };

  it("keeps the request itself next to the label for a tool that creates something", () => {
    const line = proposalDetailLine("send_email", args, "alice@example.com · Q3");
    expect(line).toContain("대상: alice@example.com · Q3");
    expect(line).toContain("요청 내용:");
    expect(line).toContain("Can we meet Tuesday?");
  });

  it("shows the request alone when there is no label", () => {
    const line = proposalDetailLine("create_event", { summary: "Sync" }, null);
    expect(line).not.toContain("대상:");
    expect(line).toContain('"summary":"Sync"');
  });

  it("shows only the target for delete and update tools", () => {
    expect(proposalDetailLine("delete_task", { id: "uuid-1" }, "Buy milk")).toBe(
      "\n대상: Buy milk",
    );
    expect(proposalDetailLine("update_contact", { id: "uuid-1" }, null)).toContain("⚠️");
  });

  it("keeps the request to 200 characters and drops bidi controls from it", () => {
    const line = proposalDetailLine(
      "send_email",
      { to: "a@x.com", body: `\u202E${"x".repeat(500)}` },
      "a@x.com",
    );
    expect(line).not.toContain("\u202E");
    const request = line.split("요청 내용: ")[1] ?? "";
    expect(request.length).toBeLessThanOrEqual(200);
  });
});
