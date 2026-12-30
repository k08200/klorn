/** What one mail may carry, and what the server's answers about its files mean. */

export const MAX_MAIL_FILES = 10;
/** The server's own limit (packages/api/src/mail/attachment-turn.ts). */
export const MAX_MAIL_FILES_BYTES = 20 * 1024 * 1024;

/** `added` joined to `files`: the same file once, and at most one past the limit (the list says so). */
export function addMailFiles(files: readonly File[], added: readonly File[]): File[] {
  const merged = [...files];
  for (const file of added) {
    if (!merged.some((m) => m.name === file.name && m.size === file.size)) merged.push(file);
  }
  return merged.slice(0, MAX_MAIL_FILES + 1);
}

/** Why these files cannot go in one mail. */
export function mailFilesProblem(files: readonly Pick<File, "size">[]) {
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  return {
    bytes,
    tooMany: files.length > MAX_MAIL_FILES,
    overSize: bytes > MAX_MAIL_FILES_BYTES,
  };
}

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
