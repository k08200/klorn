"use client";

import AppearanceSection from "../../../components/appearance-section";
import { GlassEffectSetting } from "../../../components/glass-effect-setting";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { ProfilePanel } from "./profile-panel";
import { PANEL, SECTION_TITLE } from "./shared";

export function AppearanceLanguageSection() {
  const { t } = useT();
  const { user } = useAuth();
  return (
    <>
      <section className="mb-8">
        <h2 className={SECTION_TITLE}>{t("settings.section.appearance")}</h2>
        <div className={`${PANEL} p-5`}>
          <AppearanceSection />
          {user?.liquidGlass === true && <GlassEffectSetting />}
        </div>
      </section>
      <ProfilePanel fields="locale" />
    </>
  );
}
