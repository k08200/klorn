/**
 * Sign out from this device: drop its push token from the server first (best
 * effort), then end the session. Settings and the sidebar's account menu both
 * sign out through here, so neither leaves a token behind.
 */
import { getServices } from "../app/services";
import { forgetPushToken } from "../platform/push";

export function signOutDevice(signOut: () => Promise<void>): void {
  void forgetPushToken((token) => getServices().ep.push.unregister(token)).finally(
    () => void signOut(),
  );
}
