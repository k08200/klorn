import { describe, expect, it } from "vitest";
import { createDraftOf } from "./wire";

describe("createDraftOf — which chat eventDraft this app offers to save", () => {
  const create = {
    title: "Team sync",
    startTime: "2027-06-01T09:00:00+09:00",
    endTime: "2027-06-01T10:00:00+09:00",
    draftId: "d1",
  };

  it("keeps a create draft as is", () => {
    expect(createDraftOf(create)).toBe(create);
    const allDay = { title: "Rent", startTime: "2027-06-01", endTime: "2027-06-02", allDay: true };
    expect(createDraftOf(allDay)).toBe(allDay);
  });

  it("skips edit and delete cards, which only the web applies", () => {
    const before = { title: "Rent", startTime: "2027-06-01", endTime: "2027-06-02", allDay: true };
    expect(createDraftOf({ kind: "update", eventId: "e1", before, changes: {} })).toBeNull();
    expect(createDraftOf({ kind: "delete", eventId: "e1", before })).toBeNull();
    // A future kind is not a create either.
    expect(createDraftOf({ ...create, kind: "move" })).toBeNull();
  });

  it("skips anything without a title and both times", () => {
    expect(createDraftOf(null)).toBeNull();
    expect(createDraftOf("draft")).toBeNull();
    expect(createDraftOf({ title: "x", startTime: "2027-06-01" })).toBeNull();
  });
});
