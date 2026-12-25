import type { AgentGroup, Team, TeamAgent } from "@agenteschat/client";
import { useAgentGroupAction, useRoutines } from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { setDraftFor } from "@agenteschat/client/lib/drafts";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { sectorLineChanges, sectorReach, sectorSupervisor } from "@agenteschat/client/lib/team-views";
import { AvatarStack, Button, Card, codeAndBold, Icon, Select, Tip } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import {
  DeleteGroupDialog,
  type GroupDialogFor,
  GroupMenu,
  GroupNameDialog,
  MergeGroupDialog,
  useAgentDrag,
} from "@/components/AgentGroups";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import type { MenuEntry } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { useWhen } from "@/pages/RoutinesPage";
import { useSetReportsTo } from "./ReportsTo";
import { ChannelName, NoSectors, SectorMark, sectorStyle, useTeamLookups } from "./shared";

const NOBODY = "none";
/** Who looks after a department: set from its card's "…" while nobody does. */
type Slot = "lead" | "backup" | "supervisor";
const SLOTS = [
  { slot: "lead", icon: "person", set: "team.sectors.setLead" },
  { slot: "backup", icon: "members", set: "team.sectors.setBackup" },
  { slot: "supervisor", icon: "agent", set: "team.sectors.setSupervisor" },
] as const;
/** Routines listed on a setor's card before "and N more". */
const CARD_ROUTINES = 3;

/**
 * Equipe › Setores (ADR 0148): the agent groups (ADR 0083) as setores, one card each: who leads it and who covers,
 * its agents, the people around them, its channels and the ones its agents are in, and their routines. Who holds "Edit agents" creates,
 * edits, orders and deletes them and picks the lead and the substitute; an agent is dragged between cards, and a
 * setor's agents get a supervisor, only by who manages them (`TeamAgent.canManage`, ADR 0085 addendum of 2026-11-17).
 * The sidebar's AGENTES sections are the same groups.
 */
export function TeamSectors({ team, groups }: { team: Team; groups: AgentGroup[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const look = useTeamLookups(groups);
  const arranges = can(org, "manage_agents");
  const drag = useAgentDrag(groups);
  const [dialog, setDialog] = useState<GroupDialogFor | null>(null);
  const [deleting, setDeleting] = useState<AgentGroup | null>(null);
  const [merging, setMerging] = useState<AgentGroup | null>(null);
  const agents = team.agents.filter((a) => !look.isLodi(a));
  const placed = new Set(groups.flatMap((g) => g.agentIds));
  const outside = agents.filter((a) => !placed.has(a.id));
  const ask = () => {
    if (!look.lodi) return;
    setDraftFor(`agent:${look.lodi.id}`, t("team.sectors.askText"));
    void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: look.lodi.id } });
  };
  const actions = (
    <div className="row team-sectors__acts">
      {look.lodi && (
        <Button icon="message" onClick={ask}>
          {t("team.sectors.ask", { name: look.lodi.name })}
        </Button>
      )}
      {/* With none yet, the empty state's own button makes the first. */}
      {arranges && groups.length > 0 && (
        <Button icon="plus" onClick={() => setDialog({ mode: "create" })}>
          {t("agentGroups.newGroup")}
        </Button>
      )}
    </div>
  );
  return (
    <section className="team-sectors" aria-label={t("team.view.sectors")}>
      {(look.lodi || (arranges && groups.length > 0)) && <div className="team-sectors__bar">{actions}</div>}
      {groups.length === 0 ? (
        <NoSectors lodi={look.lodi} onCreate={arranges ? () => setDialog({ mode: "create" }) : undefined} />
      ) : (
        <div className="team-sectors__grid">
          {groups.map((g, i) => (
            <SectorCard
              key={g.id}
              group={g}
              team={team}
              groups={groups}
              drag={drag}
              arranges={arranges}
              onMerge={() => setMerging(g)}
              menu={(more) =>
                arranges && (
                  <GroupMenu
                    group={g}
                    index={i}
                    count={groups.length}
                    more={more}
                    onRename={() => setDialog({ mode: "rename", group: g })}
                    onMerge={() => setMerging(g)}
                    onDelete={() => setDeleting(g)}
                  />
                )
              }
            />
          ))}
          {/* Empty, only while an agent is dragged: a place to take it out of its department. */}
          {(outside.length > 0 || drag.dragging) && (
            <Card
              className="team-sector-card"
              data-none=""
              aria-label={t("agentGroups.none")}
              {...(arranges ? drag.zone(null) : {})}
            >
              <header className="team-sector-card__head ac-mediarow">
                <span className="ac-mediarow__face">
                  <Icon name="members" size={20} />
                </span>
                <div className="ac-mediarow__head team-sector-card__title">
                  <h3>{t("agentGroups.none")}</h3>
                </div>
                <span className="ac-mediarow__body muted">{t("team.agents", { count: outside.length })}</span>
              </header>
              <AgentChips agents={outside} drag={arranges ? drag : null} />
              {arranges && <p className="muted small team-sector-card__drag">{t("team.sectors.placeHint")}</p>}
            </Card>
          )}
        </div>
      )}
      {dialog && <GroupNameDialog purpose={dialog} onClose={() => setDialog(null)} />}
      {deleting && <DeleteGroupDialog group={deleting} onClose={() => setDeleting(null)} />}
      {merging && <MergeGroupDialog group={merging} onClose={() => setMerging(null)} />}
    </section>
  );
}

type Drag = ReturnType<typeof useAgentDrag>;

/** A setor's agents as chips; `drag`: the ones the person manages move between setores (the server's `canManage`). */
function AgentChips({ agents, drag }: { agents: TeamAgent[]; drag: Drag | null }) {
  const { org } = useOrg();
  return (
    <span className="team-chips">
      {agents.map((a) => (
        <Link
          key={a.id}
          to="/org/$orgId/agents/$agentId"
          params={{ orgId: org.id, agentId: a.id }}
          className="team-who team-who--chip"
          data-agent-row={a.id}
          {...(drag && managesAgent(a) ? drag.row(a.id) : {})}
        >
          <AgentAvatar agentId={a.id} name={a.name} size="xs" />
          {a.name}
          <span
            className="team-node__dot"
            data-busy={a.busy || undefined}
            style={a.busy ? { background: colorOf(a) } : undefined}
            aria-hidden="true"
          />
        </Link>
      ))}
    </span>
  );
}

function SectorCard({
  group,
  team,
  groups,
  drag,
  arranges,
  onMerge,
  menu,
}: {
  group: AgentGroup;
  team: Team;
  groups: AgentGroup[];
  drag: Drag;
  arranges: boolean;
  onMerge: () => void;
  /** Its "…", with what else goes in it. */
  menu: (more: MenuEntry[]) => ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const look = useTeamLookups(groups);
  const action = useAgentGroupAction(org.id);
  const toast = useToast();
  const when = useWhen();
  const routines = (useRoutines(org.id).data ?? []).filter((r) => r.active && group.agentIds.includes(r.agentId));
  const reach = sectorReach(group, team.agents);
  // Only what is filled in shows; an empty one is set from the "…" (the lead right by the name), which brings its row.
  const [setting, setSetting] = useState<Slot | null>(null);
  const filled: Record<Slot, boolean> = {
    lead: Boolean(group.leadUserId),
    backup: Boolean(group.backupUserId),
    supervisor: sectorSupervisor(group, team.agents) !== null,
  };
  const has = (slot: Slot) => filled[slot] || setting === slot;
  const empty: MenuEntry[] = SLOTS.filter(
    ({ slot }) => !has(slot) && (slot !== "supervisor" || reach.agents.length > 0),
  ).map(({ slot, icon, set }) => ({ kind: "item", id: slot, label: t(set), icon, run: () => setSetting(slot) }));
  // Two of one name, made before names were unique: said on the card, with the way to make them one.
  const twin = groups.some((g) => g.id !== group.id && g.name.trim().toLowerCase() === group.name.trim().toLowerCase());
  const people = look.dir.members;
  const pick = (key: "leadUserId" | "backupUserId", value: string) => {
    const id = value === NOBODY ? null : value;
    action.mutate(
      { type: "update", groupId: group.id, ...(key === "leadUserId" ? { leadUserId: id } : { backupUserId: id }) },
      { onError: (e) => toast.show(errorText(t, e), "error") },
    );
  };
  const person = (key: "leadUserId" | "backupUserId") => {
    const id = group[key] ?? null;
    if (arranges)
      return (
        <Select
          size="sm"
          aria-label={t(key === "leadUserId" ? "team.sectors.leadOf" : "team.sectors.backupOf", { name: group.name })}
          value={id ?? NOBODY}
          onValueChange={(v) => pick(key, v)}
          options={[
            { value: NOBODY, label: t("team.sectors.nobody") },
            ...people.map((m) => ({ value: m.userId, label: m.name })),
          ]}
        />
      );
    return id ? (
      <span className="team-who">
        <PersonAvatar id={id} name={look.personName(id)} size="xs" />
        {look.personName(id)}
      </span>
    ) : (
      <span className="team-gap">{t("team.sectors.nobody")}</span>
    );
  };
  // The setor's own channels (ADR 0240), then the others its agents are in.
  const own = [...look.channelById.values()].filter((c) => c.groupId === group.id);
  const channels = [...own, ...reach.channelIds.flatMap((id) => look.channelById.get(id) ?? [])].filter(
    (c, i, all) => all.indexOf(c) === i,
  );
  return (
    <Card
      className="team-sector-card"
      style={sectorStyle(group)}
      aria-label={group.name}
      {...(arranges ? drag.zone(group.id) : {})}
    >
      <header className="team-sector-card__head ac-mediarow">
        <span className="ac-mediarow__face">
          <SectorMark group={group} size={32} />
        </span>
        <div className="ac-mediarow__head team-sector-card__title">
          <h3>{group.name}</h3>
          {arranges && !has("lead") && (
            <Button variant="link" onClick={() => setSetting("lead")}>
              {t("team.sectors.setLead")}
            </Button>
          )}
        </div>
        {arranges && <span className="ac-mediarow__end">{menu(empty)}</span>}
      </header>
      {twin && (
        <p className="team-sector-card__twin small">
          {t("team.sectors.sameName")}
          {arranges && (
            <>
              {" "}
              <Button variant="link" onClick={onMerge}>
                {t("agentGroups.mergeAction")}
              </Button>
            </>
          )}
        </p>
      )}
      <dl className="team-sector-card__rows">
        {/* Each in the label column: beside the lead, "Substitute" lost its select to the next line on a phone. */}
        {has("lead") && (
          <>
            <dt>{t("team.sectors.leadLabel")}</dt>
            <dd className="team-sector-card__people">{person("leadUserId")}</dd>
          </>
        )}
        {has("backup") && (
          <>
            <dt>{t("team.sectors.backupLabel")}</dt>
            <dd className="team-sector-card__people">{person("backupUserId")}</dd>
          </>
        )}
        {has("supervisor") && (
          <>
            <dt>{t("team.sectors.supervisor")}</dt>
            <dd>
              <SectorSupervisor group={group} team={team} groups={groups} arranges={arranges} />
            </dd>
          </>
        )}
        {(reach.agents.length > 0 || drag.dragging) && (
          <>
            <dt>{t("team.list.agents")}</dt>
            <dd>
              {reach.agents.length > 0 ? (
                <AgentChips agents={reach.agents} drag={arranges ? drag : null} />
              ) : (
                <span className="muted">{t("agentGroups.dropHere")}</span>
              )}
            </dd>
          </>
        )}
        {reach.people.length > 0 && (
          <>
            <dt>{t("team.list.people")}</dt>
            <dd>
              <span className="team-who">
                <AvatarStack>
                  {reach.people.slice(0, 5).map((id) => (
                    <PersonAvatar key={id} id={id} name={look.personName(id)} title={look.personName(id)} size="xs" />
                  ))}
                </AvatarStack>
                {reach.people.map((id) => look.personName(id)).join(", ")}
              </span>
            </dd>
          </>
        )}
        {channels.length > 0 && (
          <>
            <dt>{t("team.sectors.channels")}</dt>
            <dd>
              <span className="team-chips">
                {channels.map((c) => (
                  <Link
                    key={c.id}
                    to="/org/$orgId/c/$channelId"
                    params={{ orgId: org.id, channelId: c.id }}
                    className="team-chip"
                  >
                    <ChannelName name={c.name} private={c.visibility === "private"} />
                  </Link>
                ))}
              </span>
            </dd>
          </>
        )}
        {routines.length > 0 && (
          <>
            <dt>{t("team.sectors.routines")}</dt>
            <dd>
              <ul className="team-map__facts">
                {routines.slice(0, CARD_ROUTINES).map((r) => (
                  <li key={r.id} className="ac-iconline">
                    <Icon name="routines" size={14} />
                    <Tip look="ac-msg__tip" tip={codeAndBold(when(r))} tabIndex={0}>
                      {r.name}
                    </Tip>
                  </li>
                ))}
                {routines.length > CARD_ROUTINES && (
                  <li className="muted">{t("team.map.moreRoutines", { count: routines.length - CARD_ROUTINES })}</li>
                )}
              </ul>
            </dd>
          </>
        )}
      </dl>
    </Card>
  );
}

/**
 * A setor's "Supervisor" (ADR 0148 addendum): the agent its agents report to, set for all of them at once with
 * Desfazer, and "1 agente sem supervisor · Aplicar" when one of them doesn't (an agent moved in later keeps its own).
 * The server applies all of the lines or none, each only for who manages its agent and the agent it goes under, which
 * changes too (`setReportsTo`, ADR 0085 addendum of 2026-11-17): the choice is offered to who manages every agent of
 * the department, among the agents they manage (the current supervisor still named), and Apply to who manages the
 * ones left and their supervisor.
 */
function SectorSupervisor({
  group,
  team,
  groups,
  arranges,
}: {
  group: AgentGroup;
  team: Team;
  groups: AgentGroup[];
  arranges: boolean;
}) {
  const { t } = useTranslation();
  const look = useTeamLookups(groups);
  const setReportsTo = useSetReportsTo();
  const now = sectorSupervisor(group, team.agents);
  const apply = (supervisorId: string | null) => {
    const changes = sectorLineChanges(group, team.agents, supervisorId, now?.supervisor.id);
    if (changes.length === 0) return;
    const name = supervisorId ? (team.agents.find((a) => a.id === supervisorId)?.name ?? "") : "";
    setReportsTo(
      changes,
      supervisorId
        ? t("team.sectors.supervisorDone", { count: changes.length, sector: group.name, name })
        : t("team.sectors.supervisorCleared", { count: changes.length, sector: group.name }),
    );
  };
  const off = now?.off.length ?? 0;
  const mine = group.agentIds.flatMap((id) => team.agents.find((a) => a.id === id) ?? []);
  const picks = arranges && mine.every((a) => managesAgent(a));
  const applies = arranges && !!now && managesAgent(now.supervisor) && now.off.every((a) => managesAgent(a));
  // What a department's agents may go under: agents I manage, the one they go under now kept so the picker names it.
  const choices = team.agents.filter((a) => !look.isLodi(a) && (managesAgent(a) || a.id === now?.supervisor.id));
  return (
    <span className="team-sector-card__sup">
      {picks ? (
        <Select
          size="sm"
          aria-label={t("team.sectors.supervisorOf", { name: group.name })}
          value={now?.supervisor.id ?? NOBODY}
          onValueChange={(v) => apply(v === NOBODY ? null : v)}
          options={[
            { value: NOBODY, label: t("team.sectors.nobody") },
            ...choices.map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
      ) : now ? (
        <span className="team-who">
          <AgentAvatar agentId={now.supervisor.id} name={now.supervisor.name} size="xs" />
          {now.supervisor.name}
        </span>
      ) : (
        <span className="muted">{t("team.sectors.nobody")}</span>
      )}
      {now && off > 0 && (
        <span className="team-sector-card__off">
          {t("team.sectors.unsupervised", { count: off })}
          {applies && (
            <>
              {" · "}
              <button type="button" className="ac-link" onClick={() => apply(now.supervisor.id)}>
                {t("team.sectors.apply")}
              </button>
            </>
          )}
        </span>
      )}
    </span>
  );
}
