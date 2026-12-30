/**
 * Profile photos (PROFILE_PHOTOS_ENABLED, docs/design/profile-photos.md): the
 * pure rules of the Settings panel. No React and no canvas, so they are tested
 * from packages/api (web-profile-photo.test.ts) like the other web models.
 */

import type { PhotoSharingWire } from "@klorn/contract";

/** The server's limits (api profile-photo/image-check.ts). */
export const PHOTO_SIDE = 256;
export const PHOTO_MIN_SIDE = 32;
export const PHOTO_MAX_BYTES = 64 * 1024;
/** Tried in turn until the picture fits. */
export const PHOTO_QUALITIES = [0.88, 0.8, 0.7, 0.55, 0.4] as const;
export const PHOTO_MAX_ZOOM = 4;

/** On only when the server says so; an older API sends no field. */
export function profilePhotosOn(user: { profilePhotos?: boolean } | null | undefined): boolean {
  return user?.profilePhotos === true;
}

/** Where the square sits in the picture: zoom from 1, positions from 0 to 1. */
export interface PhotoCrop {
  zoom: number;
  across: number;
  down: number;
}

/** The whole short side, in the middle, a little above it for a portrait (faces sit high). */
export function startCrop(width: number, height: number): PhotoCrop {
  return { zoom: 1, across: 0.5, down: height > width ? 0.35 : 0.5 };
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The square to cut out, in the picture's own pixels; always inside it. */
export function cropSquare(
  width: number,
  height: number,
  crop: PhotoCrop,
): { x: number; y: number; side: number } {
  const side = Math.min(width, height) / clamp(crop.zoom, 1, PHOTO_MAX_ZOOM);
  return {
    x: (width - side) * clamp(crop.across, 0, 1),
    y: (height - side) * clamp(crop.down, 0, 1),
    side,
  };
}

/** The crop after the picture was dragged by `dx`, `dy` pixels of a `box` wide preview. */
export function dragCrop(
  width: number,
  height: number,
  crop: PhotoCrop,
  drag: { dx: number; dy: number; box: number },
): PhotoCrop {
  const { side } = cropSquare(width, height, crop);
  const scale = side / drag.box;
  const move = (at: number, room: number, by: number) =>
    room <= 0 ? at : clamp(at - (by * scale) / room, 0, 1);
  return {
    zoom: crop.zoom,
    across: move(crop.across, width - side, drag.dx),
    down: move(crop.down, height - side, drag.dy),
  };
}

/** The side to draw: never larger than the pixels there are, whole, within the server's limits. */
export function outputSide(side: number): number {
  return clamp(Math.floor(side), PHOTO_MIN_SIDE, PHOTO_SIDE);
}

/** The choices with their message keys; the company's name goes into COMPANY. */
export const SHARING_KEYS: Record<PhotoSharingWire, { label: string; hint: string }> = {
  NONE: { label: "settings.photo.sharing.none", hint: "settings.photo.sharing.noneHint" },
  COMPANY: { label: "settings.photo.sharing.company", hint: "settings.photo.sharing.companyHint" },
  KLORN: { label: "settings.photo.sharing.klorn", hint: "settings.photo.sharing.klornHint" },
};

/** The owner's choices for the company, widest first, as the agent mode cap lists them. */
export const COMPANY_LIMIT_OPTIONS: ReadonlyArray<{ value: PhotoSharingWire; key: string }> = [
  { value: "KLORN", key: "settings.org.photo.klorn" },
  { value: "COMPANY", key: "settings.org.photo.company" },
  { value: "NONE", key: "settings.org.photo.none" },
];

const ERROR_KEYS: Record<string, string> = {
  PHOTO_INVALID: "settings.photo.error.unreadable",
  PHOTO_TOO_LARGE: "settings.photo.error.unreadable",
  PHOTO_UNAVAILABLE: "settings.photo.error.unavailable",
  SHARING_ABOVE_COMPANY_LIMIT: "settings.photo.error.limit",
  SHARING_NEEDS_COMPANY: "settings.photo.error.limit",
  "rate-limited": "settings.photo.error.tooMany",
};

/** The message for a refusal's code; a general one for anything else. */
export function photoErrorKey(code: string | null): string {
  return (code !== null && ERROR_KEYS[code]) || "settings.photo.error.generic";
}
