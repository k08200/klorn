"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { FULL_BRIEF_HREF } from "../../app/today/needs-you-model";
import { useAuth } from "../../lib/auth";
import { CHECKLIST_HREF } from "../../lib/checklist";
import { FILES_HOME, filesEnabled } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { PLAN_USAGE_HREF } from "../../lib/shell-v3";
import { useConnectedAccounts } from "../../lib/use-connected-accounts";
import { userInitials } from "../bottom-tabs";
import { TEAM_SETTINGS_HREF } from "../shell-v3/sidebar-team";
import { useOrg } from "../shell-v3/use-org";
import { ProviderMark } from "../ui/provider-mark";
import { UpdateItem } from "../update-item";

/** One mark per service, at most this many. */
const MARKS_MAX = 4;

/**
 * The end of the top bar: the connected accounts' marks and who is signed in.
 * It opens the menu the sidebar's foot used to hold — accounts with their
 * state, the team, the brief, Settings, Plan & usage, Admin, Help, Sign out.
 */
export function AccountMenu() {
  const { t } = useT();
  const { user, logout } = useAuth();
  const connected = useConnectedAccounts(user !== null);
  const org = useOrg(user?.teams === true);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!user) return null;
  const accounts = connected.accounts;
  const marks = accounts
    .filter((a, i) => accounts.findIndex((b) => b.provider === a.provider) === i)
    .slice(0, MARKS_MAX);
  const broken = accounts.some((account) => account.health === "reconnect");
  const close = () => setOpen(false);

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${user.name || user.email}. ${t("shellV3.sidebar.profile.menu")}`}
        data-testid="people-account-menu"
        onClick={() => setOpen((value) => !value)}
        className="ph-account focus-ring"
      >
        <span className="ph-marks">
          {marks.map((account) => (
            <ProviderMark key={account.provider} provider={account.provider} />
          ))}
        </span>
        <span aria-hidden="true" className="ph-me" data-broken={broken || undefined}>
          {userInitials(user) || "?"}
        </span>
      </button>
      {open && (
        <div id={menuId} className="ph-menu">
          <p className="ph-menu-note">{user.email}</p>
          <ul>
            {accounts.map((account) => (
              <li key={account.scope}>
                <Link href="/settings/accounts" onClick={close} className="ph-menu-item focus-ring">
                  <ProviderMark provider={account.provider} />
                  <span className="min-w-0 flex-1 truncate">
                    {account.email ?? account.provider}
                  </span>
                  {account.health !== "synced" && (
                    <span className={account.health === "reconnect" ? "ph-red" : "text-ink-3"}>
                      {t(`shellV3.sidebar.accounts.${account.health}`)}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          {org.view && (
            <Link href={TEAM_SETTINGS_HREF} onClick={close} className="ph-menu-item focus-ring">
              <span className="min-w-0 flex-1 truncate">{org.view.org.name}</span>
              {org.members && (
                <span className="text-ink-3">
                  {t(`peopleHome.menu.members.${org.members.length === 1 ? "one" : "many"}`, {
                    count: String(org.members.length),
                  })}
                </span>
              )}
            </Link>
          )}
          <hr className="ph-menu-line" />
          <Link href={FULL_BRIEF_HREF} onClick={close} className="ph-menu-item focus-ring">
            {t("today.v3.brief.full")}
          </Link>
          {user.checklist && (
            <Link href={CHECKLIST_HREF} onClick={close} className="ph-menu-item focus-ring">
              {t("checklist.name")}
            </Link>
          )}
          {filesEnabled(user) && (
            <Link href={FILES_HOME} onClick={close} className="ph-menu-item focus-ring">
              {t("nav.files")}
            </Link>
          )}
          <Link href="/settings" onClick={close} className="ph-menu-item focus-ring">
            {t("settings.title")}
          </Link>
          <Link href={PLAN_USAGE_HREF} onClick={close} className="ph-menu-item focus-ring">
            {t("shellV3.menu.planUsage")}
          </Link>
          {user.role === "ADMIN" && (
            <Link href="/admin" onClick={close} className="ph-menu-item focus-ring">
              {t("nav.admin")}
            </Link>
          )}
          <a
            href="https://klorn.ai/blog/"
            target="_blank"
            rel="noopener noreferrer"
            onClick={close}
            className="ph-menu-item focus-ring"
          >
            {t("shellV3.menu.help")}
          </a>
          <UpdateItem onClose={close} />
          <hr className="ph-menu-line" />
          <button
            type="button"
            onClick={() => {
              close();
              logout();
            }}
            className="ph-menu-item ph-red focus-ring"
          >
            {t("nav.logout")}
          </button>
        </div>
      )}
    </div>
  );
}
