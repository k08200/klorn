/** Requests that change something and have not been answered yet: a refresh must wait for them. */
let count = 0;

export const writesInFlight = (): boolean => count > 0;

/** Calls `done` once nothing is under way any more; the result stops the watch. */
export function afterWrites(done: () => void): () => void {
  const timer = setInterval(() => {
    if (!writesInFlight()) done();
  }, 500);
  return () => clearInterval(timer);
}

export async function trackWrite<T>(write: Promise<T>): Promise<T> {
  count += 1;
  try {
    return await write;
  } finally {
    count -= 1;
  }
}
