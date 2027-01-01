/**
 * A new person is led from Home to connecting their mail. Who said "later" there is not sent
 * back at once; Home then offers it. For this browser tab only.
 */

const KEY = "klorn.connect.skipped";

export function markConnectSkipped(): void {
  try {
    sessionStorage.setItem(KEY, "1");
  } catch {
    // No storage: Home leads to connecting again, which is where they need to go anyway.
  }
}

export function connectSkipped(): boolean {
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
