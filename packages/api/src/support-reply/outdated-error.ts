/**
 * A reply that lay ready is out of date: the desk wrote again, or the owner answered. Thrown before
 * any provider is asked, so nothing left. Its own file, free of imports: tool-failure.ts reads it.
 */
export class SupportReplyOutdatedError extends Error {
  constructor() {
    super("the conversation went on after this reply was written");
    this.name = "SupportReplyOutdatedError";
  }
}
