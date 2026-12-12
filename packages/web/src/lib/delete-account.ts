/**
 * Settings -> Data -> Delete account. The API keeps the account and answers
 * 502 with this code when it could not cancel the user's subscription first
 * (api billing/cancel-on-account-deletion.ts), so the toast says why in the
 * user's language.
 */

export const SUBSCRIPTION_CANCEL_FAILED = "SUBSCRIPTION_CANCEL_FAILED";

/** The toast for a refused deletion: the subscription case, else the server's text, else the generic one. */
export function deleteAccountFailureMessage(body: unknown, t: (key: string) => string): string {
  const { error, code } = (typeof body === "object" && body !== null ? body : {}) as {
    error?: unknown;
    code?: unknown;
  };
  if (code === SUBSCRIPTION_CANCEL_FAILED)
    return t("settings.toast.deleteAccountSubscriptionFailed");
  return typeof error === "string" && error !== ""
    ? error
    : t("settings.toast.deleteAccountFailed");
}
