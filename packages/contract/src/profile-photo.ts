/**
 * Wire contract for `/api/profile-photo` (docs/design/profile-photos.md). Every
 * route answers Fastify's default 404 while PROFILE_PHOTOS_ENABLED is off (or
 * the user is outside its cohort); clients read `user.profilePhotos` on
 * GET /api/auth/me, true for people of a company on the team plan (and for
 * anyone who still has a photo to remove). Refusals answer `{ error, code }`.
 */

/**
 * Nobody (`NONE`), people of the same company (`COMPANY`), or also people of
 * other companies on the team plan (`KLORN`). Nobody without such a company ever
 * sees a photo.
 */
export type PhotoSharingWire = "NONE" | "COMPANY" | "KLORN";

/** `GET`, `PUT` and `DELETE /api/profile-photo`, `PATCH /api/profile-photo/sharing`. */
export interface ProfilePhotoResponse {
  hasPhoto: boolean;
  /** A `data:` URL; null without a photo, or when it could not be read just now. */
  image: string | null;
  sharing: {
    /** Who sees the photo now, the company's limit applied. */
    current: PhotoSharingWire;
    /** What the person can choose now, narrowest first; empty without a company. */
    options: PhotoSharingWire[];
    /**
     * The person's company on the team plan and the widest choice its owner
     * allows. Null: nobody sees the photo, and all that is left is to remove it.
     */
    company: { name: string; limit: PhotoSharingWire } | null;
  };
  /** The addresses the person has proven to own: mail from these shows the photo. */
  addresses: string[];
}

/**
 * `POST /api/profile-photo/senders` with `{ emailIds, known? }`. A mail without
 * a photo to show is absent, and nothing says why.
 */
export interface SenderPhotosResponse {
  /** Mail id → image id. */
  photos: Record<string, string>;
  /** Image id → `data:` URL; an id the request listed in `known` is left out. */
  images: Record<string, string>;
}
