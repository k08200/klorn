/**
 * The MCP OAuth consent screen (step A7, docs/mcp/oauth-authorization-
 * server.md): who is asking (the allowlisted label and its operator, never the
 * client's self-asserted name), which Klorn account, what it may do, where the
 * data goes (Google Limited Use: email content leaves Klorn for the operator),
 * a warning against forwarded links, and where the browser returns.
 *
 * Any change to the wording here or in the mcpConsent.* strings must bump
 * CONSENT_VERSION in packages/api/src/routes/mcp-oauth.ts: every approval
 * records which wording the user saw.
 */

import { useId, useState } from "react";
import { useT } from "../lib/i18n";
import type { ConsentDetails, ConsentPermission } from "../lib/mcp-oauth-consent";

interface Props {
  readonly details: ConsentDetails;
  readonly busy: boolean;
  readonly onDecide: (approve: boolean, permission: ConsentPermission) => void;
}

const PRIMARY =
  "focus-ring inline-flex min-h-11 items-center justify-center rounded-control bg-accent-solid px-5 text-role-label font-medium text-accent-solid-ink transition hover:bg-accent-solid-hover disabled:cursor-not-allowed disabled:opacity-60";
const SECONDARY =
  "focus-ring inline-flex min-h-11 items-center justify-center rounded-control border border-line px-5 text-role-label font-medium text-ink transition hover:border-line-strong hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60";
const OPTION = "flex min-h-11 cursor-pointer items-center gap-2 text-role-body text-ink";
const RADIO = "size-4 shrink-0 accent-accent-solid focus-ring";

function PermissionChoice(props: {
  readonly value: ConsentPermission;
  readonly onChange: (next: ConsentPermission) => void;
}) {
  const { t } = useT();
  const name = useId();
  const options: readonly ConsentPermission[] = ["read", "read_write"];
  return (
    <fieldset className="min-w-0">
      <legend className="text-role-caption font-medium text-ink-mid">
        {t("mcpConsent.permission.legend")}
      </legend>
      {options.map((option) => (
        <label key={option} className={OPTION}>
          <input
            type="radio"
            name={name}
            value={option}
            checked={props.value === option}
            onChange={() => props.onChange(option)}
            className={RADIO}
          />
          {t(option === "read" ? "mcpConsent.permission.read" : "mcpConsent.permission.readWrite")}
        </label>
      ))}
    </fieldset>
  );
}

export function McpConsentScreen({ details, busy, onDecide }: Props) {
  const { t } = useT();
  const titleId = useId();
  const [permission, setPermission] = useState<ConsentPermission>("read");
  const { label: client, operator, redirectHost } = details.client;

  return (
    <main
      id="main"
      className="flex min-h-dvh items-center justify-center bg-surface-panel px-4 py-10 text-ink"
    >
      <section aria-labelledby={titleId} className="w-full max-w-md space-y-5">
        <img src="/brand/mark.svg?v=matte2" alt="" className="h-9 w-9" />
        <h1 id={titleId} className="text-role-title font-semibold">
          {t("mcpConsent.title", { client })}
        </h1>
        <p className="text-role-body text-ink-mid">
          {t("mcpConsent.account", { email: details.account.email })}
        </p>
        <p className="text-role-body">{t("mcpConsent.access.read", { client })}</p>
        {details.permissionRequested === "read_write" ? (
          <PermissionChoice value={permission} onChange={setPermission} />
        ) : null}
        <p className="text-role-body">{t("mcpConsent.disclosure", { client, operator })}</p>
        <p className="rounded-control border border-line bg-surface-raised px-4 py-3 text-role-body">
          {t("mcpConsent.warning", { client })}
        </p>
        <p className="text-role-caption text-ink-mid">
          {t("mcpConsent.returnTo", { host: redirectHost })}
        </p>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className={PRIMARY}
            disabled={busy}
            onClick={() => onDecide(true, permission)}
          >
            {t("mcpConsent.allow")}
          </button>
          <button
            type="button"
            className={SECONDARY}
            disabled={busy}
            onClick={() => onDecide(false, "read")}
          >
            {t("mcpConsent.cancel")}
          </button>
        </div>
      </section>
    </main>
  );
}
