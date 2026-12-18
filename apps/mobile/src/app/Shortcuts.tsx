/**
 * Hardware-keyboard shortcuts (platform/shortcuts.ts) → the app: ⌘1–⌘5 the
 * tabs, ⌘N a new email, ⌘F search, ⌘/ this list; the mail keys go to Mail
 * (app/requests.ts mailShortcuts) while it shows. Ctrl instead of ⌘ off
 * Apple devices. Nothing fires while a sheet or the lock screen is up — the
 * sheet has the keyboard then. Mounted once while signed in, under the app
 * lock.
 */
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../i18n/I18nProvider";
import { platformName } from "../platform/native";
import {
  appleKeyboard,
  SHORTCUT_GROUPS,
  type Shortcut,
  type ShortcutRow,
  shortcutOf,
} from "../platform/shortcuts";
import { useRouter } from "../router/Router";
import { Sheet } from "../ui/Sheet";
import {
  composeRequest,
  type MailKey,
  mailShortcuts,
  searchRequest,
  shortcutsHelpRequest,
} from "./requests";
import "./shortcuts.css";

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = (target as HTMLInputElement).type;
  return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(
    type,
  );
}

const modalOpen = () => document.querySelector('[role="dialog"][aria-modal="true"]') !== null;

export function Shortcuts() {
  const { route, navigate, selectTab } = useRouter();
  const [helpOpen, setHelpOpen] = useState(false);
  const apple = useMemo(
    () => appleKeyboard(platformName(), typeof navigator === "undefined" ? undefined : navigator),
    [],
  );
  const onMail = route.name === "mail";

  useEffect(() => {
    const act = (s: Shortcut): boolean => {
      switch (s) {
        case "tab:today":
        case "tab:mail":
        case "tab:calendar":
        case "tab:files":
        case "tab:assistant":
          selectTab(s.slice(4) as "today");
          return true;
        case "compose":
          navigate({ name: "mail" });
          composeRequest.request();
          return true;
        case "search":
          searchRequest.request();
          return true;
        case "help":
          setHelpOpen(true);
          return true;
        default:
          return onMail && mailShortcuts.emit(s.slice(5) as MailKey);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || modalOpen()) return;
      const s = shortcutOf(
        {
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          isComposing: e.isComposing,
          editable: isEditable(e.target),
        },
        apple,
      );
      if (s && act(s)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [apple, navigate, selectTab, onMail]);

  useEffect(() => {
    const take = () => {
      if (shortcutsHelpRequest.take()) setHelpOpen(true);
    };
    take();
    return shortcutsHelpRequest.on(take);
  }, []);

  return <ShortcutsSheet open={helpOpen} onClose={() => setHelpOpen(false)} apple={apple} />;
}

export function ShortcutsSheet({
  open,
  onClose,
  apple,
}: {
  open: boolean;
  onClose: () => void;
  apple: boolean;
}) {
  const { t } = useI18n();
  const mod = apple ? "⌘" : "Ctrl";
  const label = (row: ShortcutRow) =>
    row.id.startsWith("tab:")
      ? t(`tab.${row.id.slice(4) as "today"}`)
      : t(`keys.${row.id as "help"}`);
  return (
    <Sheet open={open} onClose={onClose} title={t("keys.title")}>
      {SHORTCUT_GROUPS.map((group) => (
        <section key={group.title} className="keys-group" aria-labelledby={`keys-${group.title}`}>
          <h3 id={`keys-${group.title}`} className="keys-group__title">
            {t(`keys.group.${group.title}`)}
          </h3>
          <dl className="keys-list">
            {group.rows.map((row) => (
              <div key={row.id} className="keys-row">
                <dt className="keys-row__label">{label(row)}</dt>
                <dd className="keys-row__keys">
                  {row.mod ? <kbd>{mod}</kbd> : null}
                  <kbd>{row.keys}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Sheet>
  );
}
