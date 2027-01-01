"use client";

import { useState } from "react";
import { RulesSection } from "../../../components/rules-section";
import { useT } from "../../../lib/i18n";
import { BlockedSendersPanel } from "./blocked-senders-panel";
import { LearnedPanel } from "./learned-panel";
import { MailTidyPanel } from "./mail-tidy-panel";
import { RulesDslPanel } from "./rules-dsl-panel";
import { PANEL, SECTION_TITLE } from "./shared";

export function LanesSection() {
  const { t } = useT();
  // Bumped when the rules text is applied or a sender unblocked, so the pin list reloads.
  const [rulesVersion, setRulesVersion] = useState(0);
  return (
    // Rules — tier pins in the user's own words
    <section className="mb-8">
      <h2 className={SECTION_TITLE}>{t("settings.section.rules")}</h2>
      <div className={`${PANEL} p-5`}>
        <RulesSection key={rulesVersion} />
      </div>
      {/* What the four states learned (FOUR_STATES_ENABLED): renders nothing unless /me opens it. */}
      <LearnedPanel />
      {/* Auto-delete (MAIL_AUTO_TIDY_ENABLED): renders nothing unless /me opens it. */}
      <MailTidyPanel />
      {/* Rules as text (RULES_DSL_ENABLED): renders nothing unless /me opens it. */}
      <RulesDslPanel onApplied={() => setRulesVersion((v) => v + 1)} />
      {/* Blocked senders (SENDER_BLOCK_ENABLED): renders nothing unless /me opens it. */}
      <BlockedSendersPanel onUnblocked={() => setRulesVersion((v) => v + 1)} />
    </section>
  );
}
