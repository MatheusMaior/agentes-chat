import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { agentSearch } from "@/lib/agent-edit";
import { AgentPage } from "@/pages/AgentPage";

/**
 * The agent's page; `?tab=` and `?sec=` (a section of Configurações) make links to a part of it, and `&brain=` to a
 * screen of "Quem pensa"; `?tab=email&mail=` opens an email conversation (`&folder=` where it was), a step Back leaves.
 */
export const Route = createFileRoute("/org/$orgId/agents/$agentId/")({
  validateSearch: agentSearch,
  component: function Agent() {
    const { agentId } = Route.useParams();
    const { tab, sec, brain, mail, folder } = Route.useSearch();
    const navigate = useNavigate({ from: Route.fullPath });
    return (
      <Main>
        <AgentPage
          agentId={agentId}
          tab={tab ?? "overview"}
          section={sec}
          brainAt={brain}
          mail={mail}
          mailFolder={folder}
          onMail={(next, from) =>
            void navigate({
              search: { tab: "email", mail: next ?? undefined, folder: next && from !== "inbox" ? from : undefined },
              resetScroll: false,
            })
          }
          onNavigate={(next, section) =>
            void navigate({
              search: { tab: next === "overview" ? undefined : next, sec: section },
              replace: true,
              resetScroll: false,
            })
          }
        />
      </Main>
    );
  },
});
