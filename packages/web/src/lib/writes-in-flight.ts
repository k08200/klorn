/** Requests that change something and have not been answered yet: a refresh must wait for them. */
let count = 0;

export const writesInFlight = (): boolean => count > 0;

export async function trackWrite<T>(write: Promise<T>): Promise<T> {
  count += 1;
  try {
    return await write;
  } finally {
    count -= 1;
  }
}
