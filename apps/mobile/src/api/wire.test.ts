import { describe, expect, it } from "vitest";
import { createDraftOf, saveBodyOf } from "./wire";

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

describe("saveBodyOf — the POST /api/calendar body for a draft", () => {
  it("drops the stored card's timeZone and saved state, so a CALENDAR_V2 user stays on the save-once path", () => {
    const stored = createDraftOf({
      title: "Rent",
      startTime: "2027-06-01",
      endTime: "2027-06-02",
      allDay: true,
      reminderMinutes: 900,
      description: "Pay by noon",
      draftId: "0b6e7d8a-1111-4c3b-9a55-2f1e0c9d7a10",
      timeZone: "America/Los_Angeles",
      savedEventId: "ev-1",
      savedAt: "2027-05-20T10:00:00.000Z",
    });
    expect(stored).not.toBeNull();
    expect(saveBodyOf(stored!)).toEqual({
      title: "Rent",
      startTime: "2027-06-01",
      endTime: "2027-06-02",
      allDay: true,
      reminderMinutes: 900,
      description: "Pay by noon",
      draftId: "0b6e7d8a-1111-4c3b-9a55-2f1e0c9d7a10",
    });
  });

  it("keeps a timed draft's location and string invitees, and a 0-minute reminder", () => {
    const body = saveBodyOf({
      title: "Team sync",
      startTime: "2027-03-01T17:00:00.000Z",
      endTime: "2027-03-01T17:30:00.000Z",
      location: "Room 2",
      attendees: ["a@example.com", { email: "b@example.com" } as unknown as string],
      reminderMinutes: 0,
    });
    expect(body).toEqual({
      title: "Team sync",
      startTime: "2027-03-01T17:00:00.000Z",
      endTime: "2027-03-01T17:30:00.000Z",
      location: "Room 2",
      attendees: ["a@example.com"],
      reminderMinutes: 0,
    });
  });
});
