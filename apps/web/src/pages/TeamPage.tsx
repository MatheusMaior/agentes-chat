import type { FormerAgent } from "@agenteschat/client";
import {
  useAgentGroups,
  useAiStatus,
  useChannels,
  useFormerAgents,
  useTeam,
  useUnarchiveAgent,
  useUnarchiveAgents,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { namesText } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { makesAgents } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import {
  BulkBar,
  Button,
  Card,
  Checkbox,
  Disclosure,
  EmptyState,
  Icon,
  MenuItem,
  MoreMenu,
  PageHeader,
  Tabs,
  useSelection,
} from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { DeleteAgentDialog } from "@/components/DeleteAgentDialog";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { TeamChart } from "@/components/team/TeamChart";
import { TeamList } from "@/components/team/TeamList";
import { TeamMap } from "@/components/team/TeamMap";
import { TeamSectors } from "@/components/team/TeamSectors";
import { TeamUsage } from "@/components/team/TeamUsage";
import { useDirectory } from "@/hooks/useDirectory";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { usePageTitle } from "@/lib/page-title";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { workArea } from "@/lib/work-area";
import "./team.css";
import { CreateAgentButton, useNewAgent } from "@/components/new-agent/new-agent-context";

const VIEWS = ["list", "chart", "map", "sectors", "usage"] as const;
type TeamView = (typeof VIEWS)[number];
const isView = (v: string | null | undefined): v is TeamView => VIEWS.includes(v as TeamView);

/**
 * Equipe (ADR 0148): one page, five views of the same people, agents and setores. Lista, Organograma (who reports to
 * whom), Mapa (one column per channel, as the team works), Setores and Governança e uso. The view is remembered in
 * this browser; a link's `?view=` (an agent's, "Gerenciar setores") opens that one.
 */
export function TeamPage({ view: asked }: { view?: string } = {}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  usePageTitle([t("team.title")]);
  const team = useTeam(org.id);
  const sectors = useAgentGroups(org.id);
  const channels = useChannels(org.id);
  const groups = sectors.data ?? [];
  const dir = useDirectory(org.id);
  // Asked with the page, so every view says at once whether an agent can work.
  useAiStatus(org.id);
  const [view, setView] = useState<TeamView>(() => {
    if (isView(asked)) return asked;
    const saved = storage.get(STORAGE_KEYS.teamView);
    return isView(saved) ? saved : "list";
  });
  useEffect(() => {
    if (isView(asked)) setView(asked);
  }, [asked]);
  const pick = (v: TeamView) => {
    setView(v);
    storage.set(STORAGE_KEYS.teamView, v);
  };
  const data = team.data;
  const agents = data?.agents.filter((a) => !isRightHand(dir.agentById.get(a.id))) ?? [];
  // Archived agents have no page: who manages each one brings it back, or deletes it for good (ADR 0082), here; the
  // server's `canManage` on it (ADR 0085 addendum of 2026-11-17), so someone's private agent stays out of reach.
  const former = useFormerAgents(org.id);
  const archived = (former.data ?? []).filter((a) => !a.deleted && a.canManage === true);
  const [deleting, setDeleting] = useState<FormerAgent | null>(null);
  const restore = useUnarchiveAgent(org.id);
  const toast = useToast();
  const restoreAgent = (a: FormerAgent) =>
    restore.mutate(a.id, {
      onSuccess: () => toast.show(t("team.restored", agentGrammar(a.name))),
      onError: (e) => toast.show(errorText(t, e), "error"),
    });
  // The table's picks and the archived ones: starting one ends the other, so one bar shows at a time.
  const [pickedIds, setPickedIds] = useState<ReadonlySet<string>>(() => new Set());
  const archivedPicks = useSelection(archived.map((a) => a.id));
  const clearArchived = archivedPicks.clear;
  // Another view shows neither list: nothing stays picked unseen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `view` is what clears them.
  useEffect(() => {
    setPickedIds(new Set());
    clearArchived();
  }, [view, clearArchived]);
  const restoreMany = useUnarchiveAgents(org.id);
  const restorePicked = () => {
    const names = new Map(archived.map((a) => [a.id, a.name]));
    restoreMany.mutate([...archivedPicks.picked], {
      onSuccess: ({ done, failed, error }) => {
        archivedPicks.set(failed);
        const [one] = done;
        if (one && done.length === 1) toast.show(t("team.restored", agentGrammar(names.get(one) ?? "")));
        else if (one) toast.show(t("team.restoredMany", { count: done.length }));
        if (failed.length > 0)
          toast.show(
            t("team.list.bulk.failed", {
              count: failed.length,
              names: namesText(
                t,
                failed.map((id) => names.get(id) ?? ""),
                3,
              ),
            }),
            "error",
            undefined,
            errorText(t, error, i18n.language),
          );
      },
    });
  };
  // Setores and the map read these two: before they answer, "no setor yet" or "no channel yet" would be a lie.
  const lookups = [sectors, channels];
  const lookupFailed = lookups.find((q) => q.isError && !q.data);
  const shown = view !== "usage" && data && agents.length > 0 && lookups.every((q) => q.data) ? data : null;
  const noAgents = view !== "usage" && !!data && agents.length === 0;
  const look = useRightHandLook();
  // Its words match its button: one who may not make agents now (a workspace being deleted) reads a viewer's.
  const maker = makesAgents(org);
  const newAgent = useNewAgent();
  return (
    <div className="page team ac-bulkbar-room">
      <PageHeader
        title={t("team.title")}
        count={
          // The viewer is one of the people: none means the list isn't in.
          !!data &&
          dir.members.length > 0 &&
          !!sectors.data &&
          [
            t("team.people", { count: dir.members.length }),
            t("team.agents", { count: agents.length }),
            t("team.sectorsCount", { count: groups.length }),
          ].join(" · ")
        }
        // The empty state takes over the head's buttons: one way in, in the middle of the page.
        actions={
          !noAgents &&
          maker && (
            <>
              <CreateAgentButton />
              <MoreMenu plain>
                <MenuItem icon="archiveBox" onSelect={() => newAgent?.importAgents()}>
                  {t("shell.importAgents")}
                </MenuItem>
              </MoreMenu>
            </>
          )
        }
      >
        <Tabs
          value={view}
          onValueChange={pick}
          label={t("team.viewLabel")}
          items={VIEWS.map((v) => ({ value: v, label: t(`team.view.${v}`) }))}
        >
          {null}
        </Tabs>
      </PageHeader>
      {view !== "usage" &&
        (team.isLoading || (data && agents.length > 0 && !lookupFailed && lookups.some((q) => q.isPending))) && (
          <LoadingCards count={2} />
        )}
      {view !== "usage" && team.isError && !data && (
        <ErrorState error={team.error} onRetry={() => void team.refetch()} />
      )}
      {view !== "usage" && data && agents.length > 0 && lookupFailed && (
        <ErrorState error={lookupFailed.error} onRetry={() => void lookupFailed.refetch()} />
      )}
      {noAgents && (
        <EmptyState
          size="page"
          agent={look}
          title={t(maker ? "team.emptyTitle" : "team.emptyViewerTitle")}
          actions={
            maker && (
              <>
                <Button icon="archiveBox" onClick={() => newAgent?.importAgents()}>
                  {t("shell.importAgents")}
                </Button>
                <CreateAgentButton />
              </>
            )
          }
        >
          {t(maker ? "team.empty" : "team.emptyViewer")}
        </EmptyState>
      )}
      {shown && view === "list" && (
        <TeamList
          team={shown}
          groups={groups}
          pickedIds={pickedIds}
          setPicked={(ids) => {
            setPickedIds(ids);
            archivedPicks.clear();
          }}
        />
      )}
      {shown && view === "chart" && <TeamChart team={shown} groups={groups} />}
      {shown && view === "map" && <TeamMap team={shown} />}
      {shown && view === "sectors" && <TeamSectors team={shown} groups={groups} />}
      {view === "usage" && <TeamUsage />}
      {view === "list" && archived.length > 0 && (
        <Card className="team-archived">
          <Disclosure
            onOpenChange={(open) => !open && archivedPicks.clear()}
            summary={
              <span className="team-archived__head">
                <Icon name="archiveBox" size={16} />
                <h2>{t("team.archived")}</h2>
                <span className="muted">{archived.length}</span>
              </span>
            }
          >
            <div>
              {archived.map((a) => (
                <div key={a.id} className="team-archived__row">
                  <span className="team-archived__pick">
                    <Checkbox
                      checked={archivedPicks.has(a.id)}
                      disabled={restoreMany.isPending}
                      aria-label={t("team.list.bulk.pick", { name: a.name })}
                      onCheckedChange={(on) => {
                        archivedPicks.toggle(a.id, on);
                        setPickedIds(new Set());
                      }}
                    />
                  </span>
                  <div className="team-archived__who ac-mediarow ac-mediarow--row">
                    <span className="ac-mediarow__face">
                      <AgentAvatar agentId={a.id} size="sm" name={a.name} />
                    </span>
                    <span className="ac-mediarow__head">
                      <b>{a.name}</b>
                      {a.role && <span className="ac-mediarow__meta">{a.role}</span>}
                    </span>
                    <span className="ac-mediarow__end">
                      <MoreMenu label={t("agentGroups.options", { name: a.name })}>
                        <MenuItem icon="undo" onSelect={() => restoreAgent(a)}>
                          {t("team.restore")}
                        </MenuItem>
                        <MenuItem icon="trash" danger onSelect={() => setDeleting(a)}>
                          {t("agentPage.delete.button")}
                        </MenuItem>
                      </MoreMenu>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </Disclosure>
        </Card>
      )}
      {view === "list" && archivedPicks.count > 0 && (
        <BulkBar
          label={t("team.list.bulk.label")}
          count={t("team.agents", { count: archivedPicks.count })}
          selectAll={{
            label: t("drive.selectAll", { count: archived.length }),
            checked: archivedPicks.all,
            onToggle: archivedPicks.toggleAll,
          }}
          clear={{ label: t("team.list.bulk.clear"), onClear: archivedPicks.clear }}
          container={workArea()}
        >
          <Button size="sm" variant="ghost" icon="undo" loading={restoreMany.isPending} onClick={restorePicked}>
            {t("team.restore")}
          </Button>
        </BulkBar>
      )}
      <DeleteAgentDialog agent={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}
