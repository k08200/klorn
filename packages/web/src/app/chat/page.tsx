"use client";

import { AssistantPanel } from "../../components/assistant";
import AuthGuard from "../../components/auth-guard";
import LoadingState from "../../components/ui/loading-state";
import { useChatFeatures } from "../../lib/chat-features";
import { useT } from "../../lib/i18n";
import { ChatView } from "./chat-view";

/**
 * /chat. With CHAT_PANEL_V2 on, the new Assistant panel full-width (until the
 * app shell mounts it in its right-side slot); off, the legacy chat, unchanged.
 */
function ChatRoute() {
  const { t } = useT();
  const { features, loading } = useChatFeatures();
  if (loading) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 pt-6">
        <LoadingState rows={3} rowHeight="h-12" label={t("chat.loadingConversation")} />
      </div>
    );
  }
  if (!features.panelV2) return <ChatView />;
  return (
    <AssistantPanel
      open
      onClose={() => {}}
      variant="page"
      features={features}
      className="mx-auto h-[calc(100dvh-4rem)] w-full max-w-3xl md:h-dvh"
    />
  );
}

export default function ChatPage() {
  return (
    <AuthGuard>
      <ChatRoute />
    </AuthGuard>
  );
}
