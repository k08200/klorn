"use client";

import { useRouter } from "next/navigation";
import { type ComponentType, useEffect } from "react";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import {
  type SettingsSectionId,
  sectionLabelKey,
  sectionRedirect,
  settingsSectionHref,
  withQueryAndFragment,
} from "../sections";
import { shellV3Enabled } from "../shell-v3";
import { AccountBillingSection } from "./account-billing-section";
import { AccountsSection } from "./accounts-section";
import { AppearanceLanguageSection } from "./appearance-language-section";
import { AssistantSection } from "./assistant-section";
import { DataSection } from "./data-section";
import { IntegrationsSection } from "./integrations-section";
import { LanesSection } from "./lanes-section";
import { NotificationsSection } from "./notifications-section";
import { PlanSection } from "./plan/plan-section";
import { SectionHeader } from "./section-header";
import { TeamSection } from "./team-section";
import {
  AccountsV3Section,
  AppearanceV3Section,
  KeyboardAppSection,
  NotificationsV3Section,
  ProfileSection,
} from "./v3/v3-sections";

/**
 * One component per section id. The three SHELL_V3-only ids (profile, app,
 * plan) are reached only with the flag on: off, they redirect first.
 */
const SECTION_COMPONENTS: Record<SettingsSectionId, ComponentType> = {
  accounts: AccountsSection,
  lanes: LanesSection,
  assistant: AssistantSection,
  notifications: NotificationsSection,
  team: TeamSection,
  integrations: IntegrationsSection,
  appearance: AppearanceLanguageSection,
  "account-billing": AccountBillingSection,
  data: DataSection,
  profile: ProfileSection,
  app: KeyboardAppSection,
  plan: PlanSection,
};

/** SHELL_V3: the shared sections whose content changed. */
const V3_SECTION_COMPONENTS: Partial<Record<SettingsSectionId, ComponentType>> = {
  accounts: AccountsV3Section,
  appearance: AppearanceV3Section,
  notifications: NotificationsV3Section,
};

/**
 * Each section is its own route, so switching sections unmounts the previous
 * one. Local edits that were not saved (a typed name, a draft guideline, a
 * half-entered password) are dropped on a section switch. Known and accepted:
 * every field either saves on change or has its own Save button.
 *
 * A section that does not exist in the current mode (SHELL_V3 on or off)
 * forwards to the one that holds its content, query and fragment intact.
 */
export function SectionView({ id }: { id: SettingsSectionId }) {
  const { t } = useT();
  const { user } = useAuth();
  const router = useRouter();
  const v3 = shellV3Enabled(user);
  const redirect = sectionRedirect(id, v3);

  useEffect(() => {
    if (!redirect) return;
    router.replace(
      withQueryAndFragment(
        settingsSectionHref(redirect),
        window.location.search,
        window.location.hash,
      ),
    );
  }, [redirect, router]);

  if (redirect) return null;
  const Section = (v3 ? V3_SECTION_COMPONENTS[id] : undefined) ?? SECTION_COMPONENTS[id];

  return (
    <>
      <SectionHeader title={t(sectionLabelKey(id))} />
      <Section />
    </>
  );
}
