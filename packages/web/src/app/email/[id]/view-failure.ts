/** Why a file could not be shown: the answer of …/attachments/:id/view, or the PDF itself. */
export type ViewFailure = "tooLarge" | "notViewable" | "busy" | "failed" | "locked" | "damaged";

export function viewFailureOf(status: number): ViewFailure {
  if (status === 413) return "tooLarge";
  if (status === 415) return "notViewable";
  // 503: other files have their turn. 429: too many pictures in a minute.
  if (status === 503 || status === 429) return "busy";
  return "failed";
}

/** Whether the same file may open the next time. */
export function canRetryView(why: ViewFailure): boolean {
  return why === "busy" || why === "failed";
}

export function viewFailureKey(why: ViewFailure): string {
  return `emailDetail.attachment.view.error.${why}`;
}
