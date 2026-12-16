/**
 * Long-press app-icon actions and Siri phrases (platform/quick-actions.ts) →
 * the app: New mail opens Mail's composer, Approvals the approval list,
 * Search the search sheet, "What's urgent" Mail on the PUSH lane. Mounted once while signed in, under the app lock, so an action taken
 * on a locked app lands once it is unlocked. Renders nothing.
 */
import { useEffect } from "react";
import { installQuickActions } from "../platform/quick-actions";
import { useRouter } from "../router/Router";
import { composeRequest, searchRequest } from "./requests";

export function QuickActionRelay() {
  const { navigate } = useRouter();
  useEffect(
    () =>
      installQuickActions((action) => {
        switch (action) {
          case "compose":
            navigate({ name: "mail" });
            composeRequest.request();
            return;
          case "approvals":
            navigate({ name: "assistant", section: "approvals" });
            return;
          case "search":
            searchRequest.request();
            return;
          case "urgent":
            navigate({ name: "mail", lane: "PUSH" });
            return;
          case "calendar":
            navigate({ name: "calendar" });
            return;
        }
      }),
    [navigate],
  );
  return null;
}
