/**
 * `GET /api/email/:id/notes`: what Klorn itself has to say about one open mail.
 * No model call. A closed part answers as if it had nothing to say.
 */
export interface MailNotesResponse {
  emailId: string;
  /** A sign-in code's mail, and the 10-minute delete is open to the user but was never on. */
  offerCodeTidy: boolean;
}
