/**
 * GET /api/mobile/update: must this copy of the phone app be updated?
 *
 * Asked before sign-in, so there is no user in it. The app names itself in the
 * `X-Klorn-App` header, "ios/1.0.0" or "android/1.0.0". The server decides, so
 * the rule can change for copies already installed.
 */
export interface MobileUpdateResponse {
  /** True only below the minimum version set for that platform. */
  required: boolean;
  /** The app's store page; null when it is not known. */
  storeUrl: string | null;
}
