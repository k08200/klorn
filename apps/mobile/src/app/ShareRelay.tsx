/**
 * "Send with Klorn" (platform/share-intake.ts) → Mail's composer with the
 * shared text and link. Mounted once while signed in, under the app lock, so a
 * share made while locked opens once the app is unlocked. Renders nothing.
 */
import { useEffect } from "react";
import { installShareIntake } from "../platform/share-intake";
import { useRouter } from "../router/Router";
import { shareRequest } from "./requests";

export function ShareRelay() {
  const { navigate } = useRouter();
  useEffect(
    () =>
      installShareIntake((content) => {
        navigate({ name: "mail" });
        shareRequest.request(content);
      }),
    [navigate],
  );
  return null;
}
