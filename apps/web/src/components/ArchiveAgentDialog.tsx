import {
  type Agent,
  type ArchiveChoices,
  useAgents,
  useArchiveAgent,
  useArchiveImpact,
  useUnarchiveAgent,
} from "@agenteschat/client";
import {
  ARCHIVE_NOBODY,
  type ArchiveGroup,
  archiveChoices,
  archiveGroupText,
  defaultTakeover,
  hasDependents,
} from "@agenteschat/client/lib/archive";
import { joinSentences } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { surfaceMarkUrl } from "@agenteschat/client/lib/surface-links";
import {
  Button,
  Card,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  Select,
  type SelectOption,
  SettingRow,
  SettingRows,
  Skeleton,
} from "@agenteschat/ui";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { AgentAvatar } from "./AgentAvatar";
import { ConnectorIcon } from "./ConnectorIcon";
import { useOrg } from "./org-context";

type Archiving = Pick<Agent, "id" | "name">;

/**
 * "Arquivar agente" with "Desfazer" in its toast: out of the lists at once, its conversation or page closed when one was
 * open. Desfazer brings it back where it was, its tasks with it. `choices`: who takes over what depended on it.
 */
export function useArchiveAgentWithUndo() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const router = useRouter();
  const archive = useArchiveAgent(org.id);
  const unarchive = useUnarchiveAgent(org.id);
  const run = (agent: Archiving, choices?: ArchiveChoices) => {
    const path = router.state.location.pathname;
    const open = path.includes(`/dm/agent/${agent.id}`) || path.includes(`/agents/${agent.id}`) ? path : null;
    if (open) void navigate({ to: "/org/$orgId", params: { orgId: org.id } });
    // The call's own promise, not a mutation callback: Desfazer runs after what archived it closed. A refusal puts the
    // agent back and says so once, from the app's own handler.
    void archive.mutateAsync({ agentId: agent.id, ...(choices ? { choices } : {}) }).then(
      (done) => {
        const kept = done ? done.routinesKept : 0;
        const said = t("agentPage.archive.done", agentGrammar(agent.name));
        toast.show(
          kept > 0 ? joinSentences(t, said, t("agentPage.archive.routinesKept", { count: kept })) : said,
          "info",
          {
            label: t("agentPage.undo"),
            run: () =>
              void unarchive.mutateAsync(agent.id).then(
                () => open && void router.history.push(open),
                () => undefined,
              ),
          },
        );
      },
      () => undefined,
    );
  };
  return { run, pending: archive.isPending };
}

/** A group's title and its count, on one line whatever the width: the title gives way first, never the count. */
function GroupTitle({ icon, title, count }: { icon: ReactNode; title: string; count?: number }) {
  return (
    <span className="ac-iconline">
      {icon}
      <span className="ac-titlecount">
        <span>{title}</span>
        {count !== undefined && <span className="agp-archive__count ac-num">{count}</span>}
      </span>
    </span>
  );
}

/**
 * Before an agent leaves the team (ADR 0082's archive): what depends on it, grouped and counted, each group that would
 * stop with a choice of who takes it over (the suggested agent first), the rest with what happens to them; what stays,
 * and that unarchiving brings it back. Nothing depending on it: today's short confirm. A server without the read
 * archives as before.
 */
export function ArchiveAgentDialog({
  agent,
  onClose,
  onArchived,
}: {
  agent: Archiving | null;
  onClose: () => void;
  /** After it is archived and the dialog closed (a page that showed the agent lets go of its edits). */
  onArchived?: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const impact = useArchiveImpact(org.id, agent?.id ?? null);
  const team = useAgents(org.id).data;
  const archive = useArchiveAgentWithUndo();
  const [picked, setPicked] = useState<Partial<Record<ArchiveGroup, string>>>({});
  const g = agentGrammar(agent?.name ?? "");
  const seen = impact.data;
  const byId = useMemo(() => new Map((team ?? []).map((a) => [a.id, a])), [team]);
  const successors = (seen?.successors ?? []).flatMap((id) => {
    const a = byId.get(id);
    return a ? [a] : [];
  });
  const choice = (group: ArchiveGroup) => picked[group] ?? (seen ? defaultTakeover(seen, successors) : ARCHIVE_NOBODY);
  const close = () => {
    setPicked({});
    onClose();
  };
  const confirm = () => {
    if (!agent) return;
    archive.run(agent, seen ? archiveChoices(choice) : undefined);
    close();
    onArchived?.();
  };

  const select = (group: ArchiveGroup, title: string, nobody: string, label: (a: Agent) => string) => {
    if (successors.length === 0) return <span className="agp-archive__outcome">{nobody}</span>;
    const options: SelectOption[] = [
      ...successors.map((a) => ({
        value: a.id,
        label: label(a),
        leading: <AgentAvatar agentId={a.id} name={a.name} size="xs" />,
      })),
      { value: ARCHIVE_NOBODY, label: nobody },
    ];
    return (
      <Select
        size="sm"
        value={choice(group)}
        onValueChange={(v) => setPicked((p) => ({ ...p, [group]: v }))}
        options={options}
        aria-label={t("agentPage.archive.who", { group: title })}
      />
    );
  };
  const handTo = (a: Agent) => t("agentPage.archive.handTo", agentGrammar(a.name));
  const text = seen ? archiveGroupText(t, seen) : null;
  const groups = seen && text && (
    <>
      {seen.routines.count > 0 && (
        <SettingRow
          fit
          title={
            <GroupTitle
              icon={<Icon name="routines" size={16} />}
              title={t("agentPage.archive.groups.routines")}
              count={seen.routines.count}
            />
          }
          sub={text.routines}
        >
          {select("routines", t("agentPage.archive.groups.routines"), t("agentPage.archive.keepPaused"), handTo)}
        </SettingRow>
      )}
      {seen.widgets.count > 0 && (
        <SettingRow
          fit
          title={
            <GroupTitle
              icon={<Icon name="chart" size={16} />}
              title={t("agentPage.archive.groups.widgets")}
              count={seen.widgets.count}
            />
          }
          sub={text.widgets}
        >
          <span className="agp-archive__outcome">{t("agentPage.archive.outcome.widgets")}</span>
        </SettingRow>
      )}
      {seen.tasks.count > 0 && (
        <SettingRow
          fit
          title={
            <GroupTitle
              icon={<Icon name="issue" size={16} />}
              title={t("agentPage.archive.groups.tasks")}
              count={seen.tasks.count}
            />
          }
          {...(text.tasks ? { sub: text.tasks } : {})}
        >
          {select("tasks", t("agentPage.archive.groups.tasks"), t("agentPage.archive.unassigned"), handTo)}
        </SettingRow>
      )}
      {seen.channels.count > 0 && (
        <SettingRow
          fit
          title={
            <GroupTitle
              icon={<Icon name="channel" size={16} />}
              title={t("agentPage.archive.groups.channels")}
              count={seen.channels.count}
            />
          }
          {...(text.channels ? { sub: text.channels } : {})}
        >
          {select("channels", t("agentPage.archive.groups.channels"), t("agentPage.archive.nobody"), (a) =>
            t("agentPage.archive.takesOver", { name: a.name }),
          )}
        </SettingRow>
      )}
      {seen.approvals.count > 0 && (
        <SettingRow
          fit
          title={
            <GroupTitle
              icon={<Icon name="clock" size={16} />}
              title={t("agentPage.archive.groups.approvals")}
              count={seen.approvals.count}
            />
          }
          sub={text.approvals}
        >
          <span className="agp-archive__outcome">{t("agentPage.archive.outcome.approvals")}</span>
        </SettingRow>
      )}
      {seen.surfaces.length > 0 && (
        <SettingRow
          fit
          title={
            <GroupTitle
              icon={
                <ConnectorIcon
                  def={{ iconUrl: surfaceMarkUrl(seen.surfaces[0]?.plugin ?? ""), brandColor: null }}
                  label={text.surfacesTitle}
                  size="line"
                />
              }
              title={text.surfacesTitle}
            />
          }
          sub={text.surfaces}
        >
          <span className="agp-archive__outcome">{t("agentPage.archive.outcome.surfaces")}</span>
        </SettingRow>
      )}
    </>
  );
  const dependents = seen ? hasDependents(seen) : false;
  return (
    <Dialog
      open={agent !== null}
      onOpenChange={(open) => !open && close()}
      title={t("agentPage.archive.title", g)}
      description={
        impact.isError
          ? t("agentPage.archive.text", g)
          : seen
            ? t(dependents ? "agentPage.archive.intro" : "agentPage.archive.alone", g)
            : undefined
      }
      leading={agent ? <AgentAvatar agentId={agent.id} name={agent.name} size="md" /> : undefined}
      closeLabel={t("common.close")}
      size={dependents ? "md" : "sm"}
    >
      <DialogBody className="agp-archive">
        {impact.isPending && <Skeleton shape="block" height={96} className="agp-archive__wait" />}
        {dependents && (
          <Card>
            <SettingRows>{groups}</SettingRows>
          </Card>
        )}
        {seen && (
          <p className="agp-archive__kept ac-iconline">
            <Icon name="archiveBox" size={16} />
            <span>{t("agentPage.archive.kept")}</span>
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={close}>{t("common.cancel")}</Button>
        <Button variant="danger" icon="archiveBox" disabled={impact.isPending} onClick={confirm}>
          {t("agentPage.archive.button")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

type OpenArchive = (agent: Archiving) => void;
const ArchiveAgentContext = createContext<OpenArchive | null>(null);

/** Opens "Arquivar agente" for an agent; null outside the workspace shell. */
export const useArchiveAgentDialog = () => useContext(ArchiveAgentContext);

/** One archive dialog for the workspace: an agent's right click opens it wherever the agent shows. */
export function ArchiveAgentProvider({ children }: { children: ReactNode }) {
  const [agent, setAgent] = useState<Archiving | null>(null);
  const open = useMemo<OpenArchive>(() => (a) => setAgent({ id: a.id, name: a.name }), []);
  return (
    <ArchiveAgentContext.Provider value={open}>
      {children}
      <ArchiveAgentDialog agent={agent} onClose={() => setAgent(null)} />
    </ArchiveAgentContext.Provider>
  );
}
