/**
 * "Please update": covers the app when the API says that this installed version
 * is too old for it (GET /api/mobile/update). It asks at start and on a return
 * to the app, at most once an hour. No answer (offline, an older server) never
 * blocks anyone. The app stays mounted underneath, so what was being written is
 * still there if the server takes the demand back.
 */
import type { MobileUpdateResponse } from "@klorn/contract";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useSession } from "../auth/session";
import { signOutDevice } from "../auth/sign-out";
import { useI18n } from "../i18n/I18nProvider";
import { onForegroundChange } from "../platform/app-lock";
import { openExternal } from "../platform/external";
import { Icon } from "../ui/Icon";
import { Cover } from "./Cover";
import { getServices } from "./services";
import "./app-lock.css";

const WEB_APP_URL = "https://app.klorn.ai";
const ASK_AGAIN_MS = 60 * 60_000;

export function UpdateGate({ children }: { children: ReactNode }) {
  const [needed, setNeeded] = useState<MobileUpdateResponse | null>(null);
  const askedAt = useRef<number | null>(null);
  const blocked = useRef(false);

  useEffect(() => {
    let live = true;
    const ask = async () => {
      const { api, ep } = getServices();
      if (!api.appName) return;
      const now = Date.now();
      // While it blocks, every return asks: the demand may be gone.
      if (!blocked.current && askedAt.current !== null && now - askedAt.current < ASK_AGAIN_MS) {
        return;
      }
      askedAt.current = now;
      try {
        const answer = await ep.auth.mobileUpdate();
        if (!live) return;
        blocked.current = answer.required === true;
        setNeeded(blocked.current ? answer : null);
      } catch {
        // Not known is not "too old". Ask again on the next return.
        askedAt.current = null;
      }
    };
    void ask();
    const stop = onForegroundChange((active) => {
      if (active) void ask();
    });
    return () => {
      live = false;
      stop();
    };
  }, []);

  return (
    <>
      <div
        className="update-content"
        inert={needed !== null}
        aria-hidden={needed !== null || undefined}
      >
        {children}
      </div>
      {needed ? <UpdateScreen storeUrl={needed.storeUrl} /> : null}
    </>
  );
}

/** Only the two stores: the address comes from the network and leaves the app. */
export function safeStoreUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const { protocol, host } = new URL(url);
    const store = host === "apps.apple.com" || host === "play.google.com";
    return protocol === "https:" && store ? url : null;
  } catch {
    return null;
  }
}

function UpdateScreen({ storeUrl }: { storeUrl: string | null }) {
  const { t } = useI18n();
  const { status, signOut } = useSession();
  const [leaving, setLeaving] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const href = safeStoreUrl(storeUrl);
  useEffect(() => {
    title.current?.focus();
  }, []);
  return (
    <Cover kind="update" titleId="update-title">
      <span className="app-lock__mark">
        <Icon name="refresh" size={28} />
      </span>
      <h1 ref={title} id="update-title" className="app-lock__title" tabIndex={-1}>
        {t("update.title")}
      </h1>
      <p className="app-lock__body">{t("update.body")}</p>
      {href ? (
        // A plain link: both shells hand an outside address to the system,
        // which opens the store's own app.
        <a className="button button--primary app-lock__unlock" href={href}>
          {t("update.action")}
        </a>
      ) : (
        <p className="app-lock__body">{t("update.byHand")}</p>
      )}
      <p className="app-lock__body app-lock__web">{t("update.web")}</p>
      <button
        type="button"
        className="button button--plain"
        onClick={() => void openExternal(WEB_APP_URL)}
      >
        {t("update.webOpen")}
      </button>
      {status === "signedIn" ? (
        <button
          type="button"
          className="button app-lock__signout"
          disabled={leaving}
          onClick={() => {
            setLeaving(true);
            signOutDevice(signOut);
          }}
        >
          {t("sidebar.menu.logout")}
        </button>
      ) : null}
    </Cover>
  );
}
