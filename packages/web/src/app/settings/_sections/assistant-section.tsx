"use client";

import { ByokKeysSection } from "../../../components/byok-keys-section";
import { useScrollToFragment } from "../../../lib/use-scroll-to-fragment";
import { AgentPanel } from "./agent-panel";
import { RepliesPanel } from "./replies-panel";
import { useAutomationConfig } from "./use-automation-config";

export function AssistantSection() {
  const config = useAutomationConfig();
  useScrollToFragment();
  return (
    <>
      {/* The user's own AI key; the anchor is OWN_KEY_HREF in lib/usage-person.ts. The
          model is chosen beside the use it makes, in Plan & usage. */}
      <section id="own-ai-key" className="mb-8 scroll-mt-6">
        <ByokKeysSection />
      </section>
      <AgentPanel config={config} />
      <RepliesPanel config={config} />
    </>
  );
}
