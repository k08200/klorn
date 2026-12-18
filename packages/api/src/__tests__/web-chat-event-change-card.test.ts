// S6 (R7): the chat edit / delete card's pure logic
// (packages/web/src/components/event-change-card.tsx). The web package has no
// unit-test runner, so the card is compiled here, its imports dropped, and its
// pure helpers loaded — as web-chat-event-draft-card.test.ts does for S1's card.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

type Snapshot = {
  title: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string | null;
  description: string | null;
};
type Draft = {
  kind: "update" | "delete";
  eventId: string;
  before: Snapshot;
  changes?: Partial<Snapshot>;
};
type Card = {
  snapshotAfter: (draft: Draft) => Snapshot;
  snapshotMatches: (before: Snapshot, event: Record<string, unknown>) => boolean;
  changedFields: (draft: Draft) => string[];
  stateForResponse: (status: number, code: string | undefined) => string;
};
const source = readFileSync(
  resolve(__dirname, "../../../web/src/components/event-change-card.tsx"),
  "utf8",
);
const compiled = ts
  .transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })
  .outputText.split("\n")
  .filter((line) => !/^import\s/.test(line))
  .join("\n");
const { snapshotAfter, snapshotMatches, changedFields, stateForResponse } = (await import(
  /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`
)) as Card;

const BEFORE: Snapshot = {
  title: "Team sync",
  startTime: "2027-01-12T18:00:00.000Z",
  endTime: "2027-01-12T19:00:00.000Z",
  allDay: false,
  location: null,
  description: null,
};

describe("changedFields", () => {
  it("lists only what changes, with start and end as one When row", () => {
    expect(
      changedFields({
        kind: "update",
        eventId: "ev-1",
        before: BEFORE,
        changes: { startTime: "2027-01-12T15:00:00-08:00", endTime: "2027-01-12T16:00:00-08:00" },
      }),
    ).toEqual(["when"]);
    expect(
      changedFields({
        kind: "update",
        eventId: "ev-1",
        before: BEFORE,
        changes: { title: "Weekly sync", location: null },
      }),
    ).toEqual(["title", "location"]);
  });
});

describe("snapshotAfter", () => {
  it("is the event with the changes laid over it", () => {
    expect(
      snapshotAfter({
        kind: "update",
        eventId: "ev-1",
        before: BEFORE,
        changes: { title: "Weekly sync" },
      }),
    ).toEqual({ ...BEFORE, title: "Weekly sync" });
  });
});

describe("snapshotMatches (the card's own stale check)", () => {
  const live = {
    title: "Team sync",
    startTime: "2027-01-12T18:00:00.000Z",
    endTime: "2027-01-12T19:00:00.000Z",
    allDay: false,
    location: null,
    description: null,
  };

  it("matches the event it was made from, any ISO spelling of the same instant", () => {
    expect(snapshotMatches(BEFORE, live)).toBe(true);
    expect(snapshotMatches({ ...BEFORE, startTime: "2027-01-12T10:00:00-08:00" }, live)).toBe(true);
  });

  it("is stale once the title, time or place changed", () => {
    expect(snapshotMatches(BEFORE, { ...live, title: "Team sync (moved)" })).toBe(false);
    expect(snapshotMatches(BEFORE, { ...live, startTime: "2027-01-12T20:00:00.000Z" })).toBe(false);
    expect(snapshotMatches(BEFORE, { ...live, location: "Room 2" })).toBe(false);
  });

  it("matches an all-day row (UTC midnight instants) against its dates", () => {
    const rent: Snapshot = {
      title: "Rent",
      startTime: "2027-06-01",
      endTime: "2027-06-02",
      allDay: true,
      location: null,
      description: null,
    };
    expect(
      snapshotMatches(rent, {
        title: "Rent",
        startTime: "2027-06-01T00:00:00.000Z",
        endTime: "2027-06-02T00:00:00.000Z",
        allDay: true,
        location: null,
        description: null,
      }),
    ).toBe(true);
  });
});

describe("stateForResponse", () => {
  it("maps the routes' answers to what the card says", () => {
    expect(stateForResponse(200, undefined)).toBe("done");
    expect(stateForResponse(204, undefined)).toBe("done");
    expect(stateForResponse(409, "DRAFT_STALE")).toBe("stale");
    expect(stateForResponse(409, undefined)).toBe("readOnly");
    expect(stateForResponse(404, "EVENT_GONE")).toBe("gone");
    expect(stateForResponse(402, undefined)).toBe("paywalled");
    expect(stateForResponse(500, undefined)).toBe("error");
  });
});
