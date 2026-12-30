/**
 * The live WebSockets by session, so a session that ends takes its socket with
 * it: the handshake checks the session once, and an open socket would go on
 * receiving the user's alerts (Mac app, Windows shell, open tabs) until it
 * dropped by itself. No imports: auth.ts and websocket.ts both use it.
 */

/** Session over: the client keeps its sign-in screen to the next HTTP 401. */
export const WS_CLOSE_SESSION_ENDED = 4001;

interface OpenSocket {
  userId: string;
  /** Device.tokenHash of the session; null for the tokenless demo socket. */
  tokenHash: string | null;
  close: (code: number, reason: string) => void;
}

const open = new Set<OpenSocket>();

/** Returns the untrack call for the socket's own close. */
export function trackSocket(socket: OpenSocket): () => void {
  open.add(socket);
  return () => void open.delete(socket);
}

/** Close one session's sockets, or all of the user's when no hash is given. */
export function closeSessionSockets(userId: string, tokenHash?: string): void {
  for (const socket of [...open]) {
    if (socket.userId !== userId) continue;
    if (tokenHash !== undefined && socket.tokenHash !== tokenHash) continue;
    open.delete(socket);
    socket.close(WS_CLOSE_SESSION_ENDED, "Session expired. Please log in again.");
  }
}
