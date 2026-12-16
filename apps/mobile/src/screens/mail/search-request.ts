/**
 * A mail search asked for from outside Mail (unified search's "See all in
 * Mail", a person row). Mail takes it once when it shows, so the query never
 * sits in a URL or the history.
 */
let pending: string | null = null;
const listeners = new Set<() => void>();

export function requestMailSearch(query: string): void {
  pending = query.trim();
  for (const l of listeners) l();
}

/** The pending query, once: a second call returns null. */
export function takeMailSearch(): string | null {
  const q = pending;
  pending = null;
  return q;
}

export function onMailSearchRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
