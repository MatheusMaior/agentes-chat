import {
  type Agent,
  type AgentAccess,
  useAgentAccess,
  useAgents,
  useApprovalRules,
  useQuickLevels,
} from "@agenteschat/client";
import {
  type AccessResource,
  accessParts,
  asksAt,
  inUse,
  type Level,
  levelOf,
  levelWord,
} from "@agenteschat/client/lib/access-levels";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { runCodeNote } from "@agenteschat/client/lib/brain";
import { appsInUseText } from "@agenteschat/client/lib/connector-use";
import { can, makesAgents } from "@agenteschat/client/lib/permissions";
import { Dialog, DialogBody, Disclosure, EmptyState, Icon } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  LevelRow,
  NoConnectors,
  PersonalTag,
  ResourceIcon,
  resourceName,
  toolLabel,
  useConnectedById,
} from "@/components/AccessLevels";
import { AgentAvatar } from "@/components/AgentAvatar";
import { StoreItemOpen } from "@/components/ConnectorCatalog";
import { ErrorState, LoadingList } from "@/components/Loading";
import { CreateAgentButton } from "@/components/new-agent/new-agent-context";
import { useOrg } from "@/components/org-context";
import { useAgentsAccess } from "@/hooks/useAgentsAccess";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { lookOf } from "@/lib/look";
import { useToast } from "@/lib/toast";
import "./connectors.css";
import "./agents-access.css";

/**
 * Settings › "Agentes e acesso" (administrators): the agents, each with the apps it uses, on the row a connector has in
 * Aplicativos. A click opens the agent at its address (`?agent=`), as it does there, and its levels change in that
 * dialog. The same access by app is Aplicativos's own ("Quem usa"). Only the agents the person manages
 * (`managesAgent`, ADR 0085 addendum of 2026-11-17): someone's private agent stays out of reach of who merely holds
 * "Editar qualquer agente".
 */
export function AgentsAccessSection({ agent: opened }: { agent?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const admin = can(org, "manage_agents");
  const agents = useAgents(org.id);
  const list = (agents.data ?? []).filter((a) => managesAgent(a));
  const access = useAgentsAccess(list, admin);
  if (!admin) return null;
  if (access.unavailable) return <p className="small muted">{t("access.unavailable")}</p>;
  if (agents.isError && !agents.data) {
    return <ErrorState error={agents.error} onRetry={() => void agents.refetch()} />;
  }
  // Closed, its address goes with it: Back leaves the page instead of opening the agent again.
  const open = (agentId?: string) =>
    void navigate({
      to: "/org/$orgId/settings/$section",
      params: { orgId: org.id, section: "access" },
      search: agentId ? { agent: agentId } : {},
      replace: !agentId,
    });
  const current = list.find((a) => a.id === opened);
  return (
    <>
      {agents.isLoading || access.loading ? (
        <LoadingList count={Math.min(Math.max(list.length, 2), 5)} trailing />
      ) : list.length > 0 ? (
        <AgentRows agents={list} trees={access.byAgent} onOpen={open} />
      ) : (
        <NoAgents />
      )}
      {current && <AgentAccessDialog key={current.id} agent={current} onClose={() => open()} />}
    </>
  );
}

/** Each agent with what it does beside its name, and the apps it uses at the row's end. */
function AgentRows({
  agents,
  trees,
  onOpen,
}: {
  agents: Agent[];
  trees: Map<string, AgentAccess>;
  onOpen: (agentId: string) => void;
}) {
  const { t } = useTranslation();
  const items = useConnectedById();
  const appsOf = (tree: AgentAccess) => {
    const { apps } = accessParts(tree);
    const used = inUse(apps).map((r) => resourceName(t, r, items));
    return appsInUseText(t, used, apps.length);
  };
  return (
    <ul className="store-list agent-access" aria-label={t("settings.section.access")}>
      {agents.map((a) => {
        const tree = trees.get(a.id);
        return (
          <li key={a.id} className="store-item store-item--link">
            <StoreItemOpen onClick={() => onOpen(a.id)}>
              <span className="store-item__text">
                <AgentAvatar agentId={a.id} name={a.name} size="md" />
                <b className="ac-captop">{a.name}</b>
                {a.role && <span className="agent-access__role">{a.role}</span>}
              </span>
              {tree && <span className="agent-access__apps">{appsOf(tree)}</span>}
            </StoreItemOpen>
            <Icon name="chevronRight" size={16} className="store-item__chev" />
          </li>
        );
      })}
    </ul>
  );
}

/** No agent to manage yet: the way to one, or who has it. */
function NoAgents() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const look = useRightHandLook();
  const makes = makesAgents(org);
  return (
    <EmptyState
      size="panel"
      agent={look}
      title={t(makes ? "access.noAgentsTitle" : "team.emptyViewerTitle")}
      actions={makes && <CreateAgentButton />}
    >
      {t(makes ? "access.noAgents" : "team.emptyViewer")}
    </EmptyState>
  );
}

/**
 * One agent, opened from the list: every app of the workspace at its level, what asks for approval under it, and the
 * built-in tools folded at the end. A level saves at once and its toast takes it back ("Desfazer"), the dialog still
 * open or not.
 */
function AgentAccessDialog({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const access = useAgentAccess(org.id, agent.id);
  const rules = useApprovalRules(org.id, agent.id).data ?? null;
  const items = useConnectedById();
  const quick = useQuickLevels(org.id, agent.id);
  const { apps, builtins } = access.data ? accessParts(access.data) : { apps: [], builtins: [] };

  // A failure says itself (the app's one toast for a save that failed), and the row is back at the level it had.
  const failed = () => {};
  const save = (r: AccessResource, name: string, level: Level) =>
    quick.set.mutateAsync({ [r.id]: level }).then(
      ({ before }) =>
        toast.show(
          r.kind === "connector"
            ? t(`agentPage.overview.appsNow.${level}`, { agent: agent.name, name })
            : t("access.levelNow", {
                agent: agent.name,
                resource: name,
                level: t(`access.level.${levelWord(r.area, level)}`),
              }),
          "info",
          { label: t("agentPage.undo"), run: () => void quick.undo.mutateAsync(before).catch(failed) },
        ),
      failed,
    );

  const row = (r: AccessResource) => {
    const name = resourceName(t, r, items);
    // While a level is on its way, the one asked for.
    const level = quick.asked[r.id] ?? levelOf(r);
    // Its CLI's own shell and files go with "Run code" (ADR 0252 addendum), as its page says.
    const note = runCodeNote(t, r.area, agent.brain?.kind, level);
    return (
      <LevelRow
        key={r.id}
        icon={<ResourceIcon resource={r} items={items} name={name} />}
        area={r.area}
        name={name}
        meta={r.personal ? <PersonalTag /> : undefined}
        hint={
          r.personal ? t("connectors.personal.worksWhenAsked") : level === "custom" ? t("access.customText") : undefined
        }
        asks={asksAt(r, level, agent.approvalsLevel, rules).map((x) => toolLabel(t, r, x))}
        extra={note ? <span className="muted">{note}</span> : undefined}
        levels={r.levels}
        value={level}
        onChange={(next) => void save(r, name, next)}
      />
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      leading={<AgentAvatar agentId={agent.id} name={agent.name} size="md" />}
      title={agent.name}
      subtitle={agent.role || undefined}
      closeLabel={t("common.close")}
    >
      <DialogBody>
        {access.isLoading && <LoadingList count={3} trailing />}
        {access.isError && !access.data && <ErrorState error={access.error} onRetry={() => void access.refetch()} />}
        {access.data &&
          (apps.length > 0 ? (
            <ul className="level-list" aria-label={t("access.kind.connectors")}>
              {apps.map(row)}
            </ul>
          ) : (
            <NoConnectors look={lookOf(agent) ?? true} />
          ))}
        {builtins.length > 0 && (
          <Disclosure
            defaultOpen={apps.length === 0}
            summary={
              <>
                {t("agentPage.access.builtin")}{" "}
                <span className="agent-access__on">
                  {t("agentPage.overview.builtinCount", { count: inUse(builtins).length, total: builtins.length })}
                </span>
              </>
            }
          >
            <ul className="level-list" aria-label={t("access.kind.builtin")}>
              {builtins.map(row)}
            </ul>
          </Disclosure>
        )}
      </DialogBody>
    </Dialog>
  );
}
