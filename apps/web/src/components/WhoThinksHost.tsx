import type { AgentTab } from "@agenteschat/client/lib/agent-edit";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { type ReactNode, Suspense, useEffect, useMemo, useState } from "react";
import { AgentPanel } from "@/components/AgentPanel";
import { useOrg } from "@/components/org-context";
import { type WhoThinks, WhoThinksContext } from "@/components/who-thinks-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lazyDialog } from "@/lib/lazy-dialog";

const WhoThinksDialog = lazyDialog(() => import("./ai/WhoThinksDialog").then((m) => m.WhoThinksDialog));

interface Shown {
  agentId: string;
  tab: AgentTab;
  item?: string;
  /** Each opening is a new panel, on the screen it asked for. */
  round: number;
}

/**
 * What a notice, a failed run or a queue opens about one agent without leaving its page: its "Who thinks", and, from its
 * "More options", the agent's page in the panel a conversation opens it in. Closed when the page changes: the address
 * holds neither.
 */
export function WhoThinksHost({ children }: { children: ReactNode }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const [shown, setShown] = useState<Shown | null>(null);
  const [asked, setAsked] = useState<{ agentId: string; list: boolean; open: boolean } | null>(null);
  const navigate = useNavigate();
  const value = useMemo<WhoThinks>(
    () => ({
      open: (agentId, o) => {
        // The right hand's AI is set in its own settings.
        if (isRightHand(dir.agentById.get(agentId)))
          void navigate({
            to: "/org/$orgId/agents/$agentId",
            params: { orgId: org.id, agentId },
            search: { tab: "settings", sec: "brain" },
          });
        else setAsked({ agentId, list: o?.list === true, open: true });
      },
      panel: (agentId, tab = "settings", item) =>
        setShown((s) => ({ agentId, tab, ...(item ? { item } : {}), round: (s?.round ?? 0) + 1 })),
    }),
    [dir.agentById, navigate, org.id],
  );
  const path = useRouterState({ select: (s) => s.location.pathname });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page closes them
  useEffect(() => {
    setShown(null);
    setAsked(null);
  }, [path]);
  const agent = asked && dir.agentById.get(asked.agentId);
  const thinks = (open: boolean) => setAsked((a) => a && { ...a, open });
  return (
    <WhoThinksContext.Provider value={value}>
      {children}
      {asked && agent && (
        <Suspense fallback={null}>
          <WhoThinksDialog
            open={asked.open}
            onClose={() => thinks(false)}
            onReopen={() => thinks(true)}
            agent={agent}
            list={asked.list}
          />
        </Suspense>
      )}
      {shown && (
        <AgentPanel
          key={`${shown.agentId}:${shown.round}`}
          agentId={shown.agentId}
          tab={shown.tab}
          item={shown.item}
          onTab={(tab) => setShown((s) => (s ? { ...s, tab } : s))}
          onClose={() => setShown(null)}
        />
      )}
    </WhoThinksContext.Provider>
  );
}
