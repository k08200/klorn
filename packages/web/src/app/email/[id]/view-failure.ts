/** Why a picture could not be shown, from the answer of …/attachments/:id/view. */
export type ViewFailure = "tooLarge" | "notViewable" | "busy" | "failed";

export function viewFailureOf(status: number): ViewFailure {
  if (status === 413) return "tooLarge";
  if (status === 415) return "notViewable";
  // 503: other files have their turn. 429: too many pictures in a minute.
  if (status === 503 || status === 429) return "busy";
  return "failed";
}

export function viewFailureKey(why: ViewFailure): string {
  return `emailDetail.attachment.view.error.${why}`;
}
