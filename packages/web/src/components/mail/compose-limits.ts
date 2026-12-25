/** What one mail may carry, and what the server's answers about its files mean. */

export const MAX_MAIL_FILES = 10;
/** The server's own limit (packages/api/src/mail/attachment-turn.ts). */
export const MAX_MAIL_FILES_BYTES = 20 * 1024 * 1024;

const FILE_REFUSALS: Readonly<Record<string, string>> = {
  ATTACHMENTS_BUSY: "compose.error.filesBusy",
  ATTACHMENTS_TOO_SLOW: "compose.error.filesSlow",
};

/** The text for a refusal about the files, or null when it is about something else. */
export function fileRefusalKey(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(FILE_REFUSALS, code)
    ? FILE_REFUSALS[code]
    : null;
}
