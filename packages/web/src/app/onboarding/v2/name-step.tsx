"use client";

/**
 * First run, SHELL_V3 (shell-ia.md §11 S6, README §2.1): "Name your accounts"
 * once, right after connecting, with a short note on the five lanes. Skipping
 * leaves every account under its default name (the Gmail local part or the
 * provider's name), which each field shows as its placeholder; names can be
 * changed later in Settings → Accounts.
 */

import { StateMeanings } from "../../../components/mail-state/state-meanings";
import { LaneChip } from "../../../components/ui/lane-chip";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { fourStatesOn } from "../../../lib/mail-state";
import { CORE_TIERS } from "../../../lib/tiers";
import { AccountLabelsForm } from "../../settings/_sections/v3/account-labels-form";

interface NameStepProps {
  onContinue: () => void;
}

export function NameStep({ onContinue }: NameStepProps) {
  const { t } = useT();
  const states = fourStatesOn(useAuth().user);
  return (
    <section aria-labelledby="onboarding-name-title">
      <h1 id="onboarding-name-title" tabIndex={-1} className="text-role-page text-ink outline-none">
        {t("firstRun.name.title")}
      </h1>
      <p className="mt-2 max-w-xl text-role-body text-ink-2">{t("firstRun.name.body")}</p>

      <div className="mt-6">
        <AccountLabelsForm
          onDone={onContinue}
          submitLabel={t("firstRun.name.continue")}
          secondary={{ label: t("firstRun.name.skip"), onClick: onContinue }}
          footer={states ? <StatesNote /> : <LanesNote />}
        />
      </div>
    </section>
  );
}

/** The four states, one line each (FOUR_STATES_ENABLED). */
function StatesNote() {
  const { t } = useT();
  return (
    <section
      aria-labelledby="onboarding-states-title"
      className="rounded-card border border-hairline-control bg-surface-panel p-4"
    >
      <h2 id="onboarding-states-title" className="text-role-head text-ink">
        {t("state.first.title")}
      </h2>
      <StateMeanings className="mt-3" />
    </section>
  );
}

/** The five lanes, one line each (CLAUDE.md: exactly five, never more). */
function LanesNote() {
  const { t } = useT();
  return (
    <section
      aria-labelledby="onboarding-lanes-title"
      className="rounded-card border border-hairline-control bg-surface-panel p-4"
    >
      <h2 id="onboarding-lanes-title" className="text-role-head text-ink">
        {t("firstRun.lanes.title")}
      </h2>
      <p className="mt-1 text-role-body text-ink-2">{t("firstRun.lanes.body")}</p>
      <dl className="mt-3 space-y-2">
        {CORE_TIERS.map((lane) => (
          <div key={lane} className="flex items-baseline gap-3">
            <dt className="w-24 shrink-0">
              <LaneChip tier={lane} />
            </dt>
            <dd className="text-role-body text-ink">{t(`firstRun.lanes.${lane}`)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
