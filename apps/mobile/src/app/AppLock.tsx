/**
 * The app lock over the signed-in app (stage 3): Face ID / Touch ID /
 * fingerprint, or the device passcode. On by default wherever the device can
 * lock; Settings turns it off (which itself asks to unlock first).
 *
 * When it locks: a cold start (not right after signing in), and a return
 * after LOCK_GRACE_MS away. Shorter trips — the share sheet, a permission
 * alert, a quick look at another app — only show the privacy cover while the
 * app is in the background, so the app switcher never shows mail.
 *
 * The app stays mounted under the lock (inert, hidden from assistive tech),
 * so unlocking returns to exactly where the person was. A device that loses
 * its last credential while locked opens: the lock must never strand anyone.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../i18n/I18nProvider";
import {
  type LockMethod,
  type LockSupport,
  lockPreference,
  lockSupport,
  mayLock,
  onForegroundChange,
  setLockPreference,
  type UnlockResult,
  unlock,
} from "../platform/app-lock";
import { Icon } from "../ui/Icon";
import { Cover } from "./Cover";
import { Starting } from "./Starting";
import "../ui/states.css";
import "./app-lock.css";

/** How long the app may sit in the background before it locks again. */
export const LOCK_GRACE_MS = 60_000;

/** Whether a return to the foreground locks, given when the app left it. */
export function locksOnReturn(hiddenAt: number | null, now: number): boolean {
  return hiddenAt !== null && now - hiddenAt >= LOCK_GRACE_MS;
}

type Phase = "checking" | "open" | "covered" | "locked";

export interface AppLockValue {
  /** The app can be seen and used: not locked, covered or still checking. */
  open: boolean;
  /** null until the device has answered. */
  support: LockSupport | null;
  /** The person's choice on this device (on by default). */
  preference: boolean;
  /** Turning it off asks to unlock first; false when that was refused. */
  setPreference: (on: boolean) => Promise<boolean>;
}

const AppLockContext = createContext<AppLockValue | null>(null);

/** null outside the signed-in app (no gate mounted). */
export function useAppLock(): AppLockValue | null {
  return useContext(AppLockContext);
}

export function AppLockGate({
  children,
  lockOnStart,
}: {
  children: ReactNode;
  /** False right after signing in — the person just proved who they are. */
  lockOnStart: boolean;
}) {
  const { t } = useI18n();
  const [support, setSupport] = useState<LockSupport | null>(null);
  const [preference, setPreferenceState] = useState(true);
  const [phase, setPhase] = useState<Phase>(() => (mayLock() ? "checking" : "open"));
  const [failed, setFailed] = useState(false);
  // A lock attempt's id: each new lock prompts once, by itself.
  const [lockId, setLockId] = useState(0);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const activeRef = useRef(false); // the lock is on and the device can lock
  const promptingRef = useRef(false); // the system prompt is up (it backgrounds the app)
  const hiddenAtRef = useRef<number | null>(null);
  const unlockButton = useRef<HTMLButtonElement>(null);

  const copy = useMemo(
    () => ({ reason: t("lock.reason"), title: t("lock.promptTitle"), cancel: t("lock.cancel") }),
    [t],
  );

  const ask = useCallback(async (): Promise<UnlockResult> => {
    promptingRef.current = true;
    try {
      return await unlock(copy);
    } finally {
      promptingRef.current = false;
      hiddenAtRef.current = null;
    }
  }, [copy]);

  const lock = useCallback(() => {
    setPhase("locked");
    setFailed(false);
    setLockId((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!mayLock()) return;
    let live = true;
    void Promise.all([lockSupport(), lockPreference()]).then(([s, on]) => {
      if (!live) return;
      setSupport(s);
      setPreferenceState(on);
      activeRef.current = s.available && on;
      if (activeRef.current && lockOnStart) lock();
      else setPhase("open");
    });
    return () => {
      live = false;
    };
  }, [lockOnStart, lock]);

  useEffect(
    () =>
      onForegroundChange((active) => {
        if (promptingRef.current || !activeRef.current) return;
        if (!active) {
          hiddenAtRef.current ??= Date.now();
          if (phaseRef.current === "open") setPhase("covered");
          return;
        }
        const relock = locksOnReturn(hiddenAtRef.current, Date.now());
        hiddenAtRef.current = null;
        // Already locked (the prompt was dismissed, then the app left): ask again.
        if (relock || phaseRef.current === "locked") lock();
        else if (phaseRef.current === "covered") setPhase("open");
      }),
    [lock],
  );

  const tryUnlock = useCallback(async () => {
    if (promptingRef.current) return;
    setFailed(false);
    const r = await ask();
    if (r === "ok" || r === "unavailable") setPhase("open");
    else if (r === "failed") setFailed(true);
    unlockButton.current?.focus();
  }, [ask]);

  // Each lock prompts once by itself; after a cancel the button asks again.
  useEffect(() => {
    if (lockId > 0) void tryUnlock();
  }, [lockId, tryUnlock]);

  const setPreference = useCallback(
    async (on: boolean) => {
      if (!on && activeRef.current) {
        if (promptingRef.current) return false;
        const r = await ask();
        if (r !== "ok" && r !== "unavailable") return false;
      }
      await setLockPreference(on);
      setPreferenceState(on);
      activeRef.current = on && Boolean(support?.available);
      return true;
    },
    [ask, support],
  );

  const open = phase === "open";
  const value = useMemo<AppLockValue>(
    () => ({ open, support, preference, setPreference }),
    [open, support, preference, setPreference],
  );

  return (
    <AppLockContext.Provider value={value}>
      <div className="app-lock-content" inert={!open} aria-hidden={open ? undefined : true}>
        {children}
      </div>
      {phase === "locked" ? (
        <LockScreen
          method={support?.method ?? "passcode"}
          failed={failed}
          onUnlock={() => void tryUnlock()}
          buttonRef={unlockButton}
        />
      ) : open ? null : phase === "checking" ? (
        // No answer about the lock never opens the app; it says so.
        <Starting>
          <PrivacyCover />
        </Starting>
      ) : (
        <PrivacyCover />
      )}
    </AppLockContext.Provider>
  );
}

function PrivacyCover() {
  return (
    <div className="app-lock app-lock--cover" aria-hidden="true" data-testid="app-lock-cover">
      <span className="app-lock__mark">
        <Icon name="lock" size={28} />
      </span>
    </div>
  );
}

function LockScreen({
  method,
  failed,
  onUnlock,
  buttonRef,
}: {
  method: LockMethod;
  failed: boolean;
  onUnlock: () => void;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useI18n();
  return (
    <Cover kind="lock" titleId="app-lock-title">
      <span className="app-lock__mark">
        <Icon name="lock" size={28} />
      </span>
      <h1 id="app-lock-title" className="app-lock__title">
        {t("lock.title")}
      </h1>
      <p className="app-lock__body">{t("lock.body")}</p>
      <button
        ref={buttonRef}
        type="button"
        className="button button--primary app-lock__unlock"
        onClick={onUnlock}
      >
        {t("lock.unlock", { method: t(`lock.method.${method}`) })}
      </button>
      <p className="app-lock__note" role="status">
        {failed ? t("lock.failed") : ""}
      </p>
    </Cover>
  );
}
