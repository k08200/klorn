/** Refusals of the profile photo routes: `{ error, code }` with this status. */

export type ProfilePhotoErrorCode =
  | "PHOTO_INVALID"
  | "PHOTO_TOO_LARGE"
  | "PHOTO_UNAVAILABLE"
  | "SHARING_INVALID"
  | "SHARING_NEEDS_COMPANY"
  | "SHARING_ABOVE_COMPANY_LIMIT";

export class ProfilePhotoError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ProfilePhotoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProfilePhotoError";
  }
}
