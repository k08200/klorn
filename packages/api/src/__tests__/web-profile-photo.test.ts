/** The web's profile photo rules and the store that asks for senders' photos. */

import type { SenderPhotosResponse } from "@klorn/contract";
import { describe, expect, it, vi } from "vitest";
import en from "../../../web/src/lib/locales/en.js";
import ko from "../../../web/src/lib/locales/ko.js";
import zh from "../../../web/src/lib/locales/zh.js";
import {
  COMPANY_LIMIT_OPTIONS,
  cropSquare,
  dragCrop,
  outputSide,
  PHOTO_MAX_BYTES,
  PHOTO_MIN_SIDE,
  PHOTO_SIDE,
  photoErrorKey,
  profilePhotosOn,
  SHARING_KEYS,
  startCrop,
} from "../../../web/src/lib/profile-photo.js";
import {
  createSenderPhotoStore,
  SENDER_PHOTO_BATCH,
  SENDER_PHOTO_TTL_MS,
} from "../../../web/src/lib/sender-photos.js";
import { MAX_PHOTO_BYTES, MAX_PHOTO_SIDE, MIN_PHOTO_SIDE } from "../profile-photo/image-check.js";
import { MAX_SENDER_PHOTO_MAILS } from "../profile-photo/sender-photos.js";

describe("the web's limits are the server's", () => {
  it("agrees on size, sides and mails per request", () => {
    expect([PHOTO_MAX_BYTES, PHOTO_SIDE, PHOTO_MIN_SIDE, SENDER_PHOTO_BATCH]).toEqual([
      MAX_PHOTO_BYTES,
      MAX_PHOTO_SIDE,
      MIN_PHOTO_SIDE,
      MAX_SENDER_PHOTO_MAILS,
    ]);
  });

  it("is on only when the server says exactly true", () => {
    expect(profilePhotosOn({ profilePhotos: true })).toBe(true);
    for (const user of [null, undefined, {}, { profilePhotos: false }]) {
      expect(profilePhotosOn(user)).toBe(false);
    }
  });
});

describe("the crop", () => {
  it("stays a square inside the picture whatever the numbers", () => {
    for (const [width, height] of [
      [4000, 3000],
      [300, 900],
      [40, 40],
    ] as const) {
      for (const zoom of [-1, 1, 2.5, 99]) {
        for (const at of [-5, 0, 0.5, 1, 7]) {
          const { x, y, side } = cropSquare(width, height, { zoom, across: at, down: at });
          expect(side).toBeGreaterThan(0);
          expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
          expect(x + side).toBeLessThanOrEqual(width + 1e-6);
          expect(y + side).toBeLessThanOrEqual(height + 1e-6);
          expect(outputSide(side)).toBeGreaterThanOrEqual(PHOTO_MIN_SIDE);
          expect(outputSide(side)).toBeLessThanOrEqual(PHOTO_SIDE);
        }
      }
    }
  });

  it("follows the pointer: dragging right shows more of the left", () => {
    const start = startCrop(2000, 1000);
    const before = cropSquare(2000, 1000, start);
    const after = cropSquare(2000, 1000, dragCrop(2000, 1000, start, { dx: 20, dy: 20, box: 200 }));
    expect(after.x).toBeCloseTo(before.x - 100);
    // No room to move up or down at zoom 1: nothing breaks.
    expect(after.y).toBe(0);
  });
});

describe("the words", () => {
  it("exist in every language, with the company's name where it belongs", () => {
    const keys = [
      ...Object.values(SHARING_KEYS).flatMap(({ label, hint }) => [label, hint]),
      ...COMPANY_LIMIT_OPTIONS.map(({ key }) => key),
      ...["PHOTO_INVALID", "COMPANY_PLAN_REQUIRED", "rate-limited", null].map(photoErrorKey),
      "settings.org.visible.photo",
      "settings.photo.noPlan",
      "settings.photo.planOnly",
    ];
    for (const words of [en, ko, zh] as Record<string, string>[]) {
      for (const key of keys) expect(words[key], key).toBeTruthy();
      expect(words["settings.photo.sharing.company"]).toContain("{company}");
    }
  });
});

const picture = (id: string) => `data:image/webp;base64,${id}`;

function setup(answer: (ids: string[]) => SenderPhotosResponse | Promise<SenderPhotosResponse>) {
  let time = 0;
  const runs: (() => void)[] = [];
  const ask = vi.fn(async (body: { emailIds: string[]; known: string[] }) => answer(body.emailIds));
  const store = createSenderPhotoStore(
    ask,
    () => time,
    (run) => runs.push(run),
  );
  return {
    store,
    ask,
    later: (ms: number) => {
      time += ms;
    },
    settle: async () => {
      for (const run of runs.splice(0)) run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

describe("the senders' photos on screen", () => {
  it("asks once for a whole page, and not again while the answer is fresh", async () => {
    const { store, ask, settle, later } = setup(() => ({
      photos: { a: "p1", b: "p1" },
      images: { p1: picture("one") },
    }));
    for (const id of ["a", "b", "c", "a"]) store.want(id);
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]?.[0].emailIds).toEqual(["a", "b", "c"]);
    expect([store.read("a"), store.read("b"), store.read("c")]).toEqual([
      picture("one"),
      picture("one"),
      null,
    ]);
    store.want("a");
    store.want("c");
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    later(SENDER_PHOTO_TTL_MS);
    store.want("a");
    await settle();
    expect(ask.mock.calls[1]?.[0]).toEqual({ emailIds: ["a"], known: ["p1"] });
  });

  it("drops a photo its owner hid the next time it asks", async () => {
    let shown = true;
    const { store, settle, later } = setup(() =>
      shown ? { photos: { a: "p1" }, images: { p1: picture("one") } } : { photos: {}, images: {} },
    );
    store.want("a");
    await settle();
    shown = false;
    later(SENDER_PHOTO_TTL_MS);
    store.want("a");
    await settle();
    expect(store.read("a")).toBeNull();
  });

  it("splits more than one page's worth", async () => {
    const { store, ask, settle } = setup(() => ({ photos: {}, images: {} }));
    for (let i = 0; i < SENDER_PHOTO_BATCH + 1; i++) store.want(`m${i}`);
    await settle();
    expect(ask.mock.calls.map(([body]) => body.emailIds.length)).toEqual([SENDER_PHOTO_BATCH, 1]);
  });

  it("shows initials after a failure and never another account's answer", async () => {
    let release: (value: SenderPhotosResponse) => void = () => undefined;
    const { store, settle } = setup(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    store.want("a");
    await settle();
    store.clear();
    release({ photos: { a: "p1" }, images: { p1: picture("one") } });
    await settle();
    expect(store.read("a")).toBeNull();

    const failing = setup(() => Promise.reject(new Error("offline")));
    failing.store.want("a");
    await failing.settle();
    expect(failing.store.read("a")).toBeNull();
  });
});
