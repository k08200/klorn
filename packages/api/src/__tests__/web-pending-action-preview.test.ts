import { describe, expect, it } from "vitest";
import { buildEmailPreview, buildPreview } from "../../../web/src/lib/pending-action-preview";

const ARGS = { to: "alice@example.com", subject: "Hello", body: "Body text" };

describe("buildEmailPreview", () => {
  it("reads an already-parsed object (JSONB from the API)", () => {
    expect(buildEmailPreview(ARGS)).toEqual({
      to: "alice@example.com",
      subject: "Hello",
      body: "Body text",
    });
  });

  it("still reads a JSON string (older rows)", () => {
    expect(buildEmailPreview(JSON.stringify(ARGS))?.to).toBe("alice@example.com");
  });

  it("returns null for garbage", () => {
    for (const bad of ["not json", "", null, undefined, 5, [], "[1,2]", "42"]) {
      expect(buildEmailPreview(bad)).toBeNull();
    }
  });

  it("falls back to placeholders for missing fields", () => {
    expect(buildEmailPreview({})).toEqual({ to: "?", subject: "No subject", body: null });
  });
});

describe("buildPreview", () => {
  it("renders send_email from an object and from a string", () => {
    expect(buildPreview("send_email", ARGS, null)).toBe("To: alice@example.com · Hello");
    expect(buildPreview("send_email", JSON.stringify(ARGS), null)).toBe(
      "To: alice@example.com · Hello",
    );
  });

  it("shows a create_event time in the display zone it is given (D4)", () => {
    const args = { title: "Team sync", startTime: "2027-03-01T17:00:00Z" };
    expect(buildPreview("create_event", args, null, "America/Los_Angeles")).toBe(
      "Team sync · Mar 1, 09:00 AM",
    );
    expect(buildPreview("create_event", args, null, "Asia/Seoul")).toBe(
      "Team sync · Mar 2, 02:00 AM",
    );
  });

  it("prefers the resolved target for delete", () => {
    expect(buildPreview("delete_note", { note_id: "n1" }, "Meeting notes")).toBe(
      "Delete: Meeting notes",
    );
  });

  it("returns null for garbage args", () => {
    expect(buildPreview("send_email", "nope", null)).toBeNull();
  });
});
