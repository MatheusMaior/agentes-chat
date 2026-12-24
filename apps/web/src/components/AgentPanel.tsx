import type { AgentSection, AgentTab, BrainLink } from "@agenteschat/client/lib/agent-edit";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { CloseButton } from "@agenteschat/ui";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingPage } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { SidePanel } from "@/components/SidePanel";
import { useDirectory } from "@/hooks/useDirectory";
import { useEscClose } from "@/hooks/useEscClose";

// Every workspace can open this panel. Its tabs come on the first open, with the frame already in place.
// Keep the module for subsequent opens and show it as soon as it arrives, without Suspense's reveal delay.
let loaded: typeof import("@/pages/AgentPage") | null = null;

function useAgentPage() {
  const [page, setPage] = useState(loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (page || failed) return;
    let active = true;
    void import("@/pages/AgentPage").then(
      (module) => {
        loaded = module;
        if (active) setPage(module);
      },
      () => active && setFailed(true),
    );
    return () => {
      active = false;
    };
  }, [page, failed]);
  return { AgentPage: page?.AgentPage, failed, retry: () => setFailed(false) };
}

/**
 * The agent's page in the side panel (`SidePanel`), wider than a thread. Its ×, the scrim, Esc (`useEscClose`) and its
 * opener again (`closeRequest`, a new number each time) close it, asking first when something is unsaved. Its tab is
 * the URL's (`useAgentPanel`): a tab picked inside goes to `onTab`. `frame`: the page in a column of its own instead
 * (beside a call, whose mute and leave stay in reach), with what asks to close it.
 */
export function AgentPanel({
  agentId,
  tab,
  item,
  closeRequest: asked,
  onTab,
  onClose,
  frame,
}: {
  agentId: string;
  tab?: AgentTab;
  /** The memory or skill to land on in Memória; with `tab` "settings", `brain:<screen>` for "Quem pensa". */
  item?: string;
  closeRequest?: number;
  onTab: (tab: AgentTab) => void;
  onClose: () => void;
  frame?: (page: ReactNode, close: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const name = dir.agentById.get(agentId)?.name ?? "";
  const shown = tab ?? "overview";
  // "brain:<screen>" (the model picker's "Mais opções"): "Quem pensa" opens on that screen.
  const [brainAt] = useState(() =>
    tab === "settings" && item?.startsWith("brain:") ? (item.slice(6) as BrainLink) : undefined,
  );
  // A section belongs to the tab it was picked on: a tab the URL moves to (Back, a card) opens at its top.
  const [picked, setPicked] = useState<{ tab: AgentTab; section?: AgentSection }>(() =>
    brainAt ? { tab: "settings", section: "brain" } : { tab: shown },
  );
  const { AgentPage, failed, retry } = useAgentPage();
  const [closeRequest, setCloseRequest] = useState(0);
  // Until the page is here there are no edits to guard, and even a slow or failed download must let us leave.
  const request = () => (AgentPage ? setCloseRequest((n) => n + 1) : onClose());
  useEscClose(request);
  const requestAgain = useEffectEvent(request);
  useEffect(() => {
    if (asked) requestAgain();
  }, [asked]);
  const page = AgentPage ? (
    <AgentPage
      agentId={agentId}
      tab={shown}
      section={picked.tab === shown ? picked.section : undefined}
      {...(brainAt ? { brainAt } : { item })}
      onNavigate={(next, section) => {
        setPicked({ tab: next, section });
        if (next !== shown) onTab(next);
      }}
      onClose={onClose}
      closeRequest={closeRequest}
    />
  ) : (
    <div className="page page--full">{failed ? <ErrorState onRetry={retry} /> : <LoadingPage rows={6} />}</div>
  );
  if (frame) return frame(page, request);
  return (
    <SidePanel
      inAddress
      className="thread-panel--wide"
      label={t("agentPage.panel.label", agentGrammar(name))}
      onClose={request}
    >
      <CloseButton className="agp-glass thread-panel__close" onClick={request} />
      <div className="thread-panel__page">{page}</div>
    </SidePanel>
  );
}
