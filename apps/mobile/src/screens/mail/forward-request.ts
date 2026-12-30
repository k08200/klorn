/**
 * The id each mail's next forward is sent under (ForwardEmailRequest.requestId).
 * It stays the same until the server has said what became of the send, so sending
 * the same forward again after a lost answer makes one mail, not two. In memory
 * only: it names a try, not a mail.
 */
const requestIds = new Map<string, string>();

export function forwardRequestId(emailId: string): string {
  const known = requestIds.get(emailId);
  if (known) return known;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  requestIds.set(emailId, id);
  return id;
}

/** The server answered: the next forward of this mail is a new one. */
export function renewForwardRequest(emailId: string): void {
  requestIds.delete(emailId);
}
