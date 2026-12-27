import type { AgentGroup, OrgRole, Team, TeamAgent } from "@agenteschat/client";
import { useApprovals, useRoles } from "@agenteschat/client";
import { seesFactsOnly } from "@agenteschat/client/lib/agent-facts";
import { agentSections } from "@agenteschat/client/lib/agent-groups";
import { hasAgentOwner, ownerValueOf, ownsAgentAs, roleOfOwnerValue } from "@agenteschat/client/lib/agent-owner";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { filterTeam, sortTeam, type TeamFilter, type TeamSort } from "@agenteschat/client/lib/team-views";
import {
  Button,
  Card,
  Checkbox,
  cx,
  EmptyState,
  FilterToggle,
  Icon,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  RoleMark,
  SearchField,
  Segmented,
  Select,
  Toolbar,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { AgentGroupSub, type GroupDialogFor, GroupNameDialog } from "@/components/AgentGroups";
import { useOrg } from "@/components/org-context";
import { AgentsAiDialog, AgentsBulkBar, OwnerDialog } from "./AgentsBulk";
import { ReportsToSub } from "./ReportsTo";
import { AgentNow, ChannelName, SectorMark, useTeamLookups } from "./shared";
import "@/components/people-usage.css";

const FILTERS: Exclude<TeamFilter, "all">[] = ["mine", "working", "waiting", "noOwner"];
type GroupBy = "sector" | "owner" | "none";
/** Channels shown in a row before "+N". */
const ROW_CHANNELS = 1;

/** Equipe › Lista (ADR 0148): the agents (sortable, filtered, by setor or owner) and the people. */
export function TeamList({
  team,
  groups,
  pickedIds,
  setPicked,
}: {
  team: Team;
  groups: AgentGroup[];
  /** The agents picked, the page's to hold: its archived list has a selection too, and one bar shows at a time. */
  pickedIds: ReadonlySet<string>;
  setPicked: (ids: ReadonlySet<string>) => void;
}) {
  const { t } = useTranslation();
  const look = useTeamLookups(groups);
  const agents = team.agents.filter((a) => !look.isLodi(a));
  const [tab, setTab] = useState<"agents" | "people">("agents");
  // In the list's own toolbar, so the list starts one row sooner.
  const who = (
    <Segmented
      size="sm"
      label={t("team.view.list")}
      value={tab}
      onValueChange={setTab}
      options={[
        { value: "agents", label: t("team.list.agents"), count: agents.length },
        { value: "people", label: t("team.list.people"), count: look.dir.members.length },
      ]}
    />
  );
  return tab === "agents" ? (
    <AgentsTable agents={agents} groups={groups} who={who} pickedIds={pickedIds} setPicked={setPicked} />
  ) : (
    <PeopleTable agents={agents} groups={groups} who={who} />
  );
}

function AgentsTable({
  agents,
  groups,
  who,
  pickedIds,
  setPicked,
}: {
  agents: TeamAgent[];
  groups: AgentGroup[];
  who: ReactNode;
  pickedIds: ReadonlySet<string>;
  setPicked: (ids: ReadonlySet<string>) => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const look = useTeamLookups(groups);
  // A row's menu moves its agent between setores and sets who it reports to: only for who manages that agent (ADR 0085
  // addendum of 2026-11-17), so the column is there while I manage one of them.
  const manages = agents.some((a) => managesAgent(a));
  const approvals = useApprovals(org.id).data ?? [];
  const waiting = new Set(approvals.filter((a) => a.status === "pending" && a.canDecide).map((a) => a.agentId));
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<TeamFilter>("all");
  // Until the person picks, by setor once there are any (the setores may arrive after the team).
  const [picked, setGroupBy] = useState<GroupBy | null>(null);
  const groupBy = picked ?? (groups.length > 0 ? "sector" : "owner");
  const [sort, setSort] = useState<{ by: TeamSort; desc: boolean }>({ by: "name", desc: false });
  const [dialog, setDialog] = useState<GroupDialogFor | null>(null);
  const [rowOpen, setRowOpen] = useState<{ kind: "ai" | "owner"; agent: TeamAgent } | null>(null);
  // Picked to change together (Mudar IA, setor, responsável): the ones I manage or answer for.
  const pickable = (a: TeamAgent) => managesAgent(a) || ownsAgentAs(a, me.user.id, look.myRoleIds);
  const picks = agents.some(pickable);
  const rows = sortTeam(
    filterTeam(agents, {
      filter,
      q,
      meId: me.user.id,
      myRoleIds: look.myRoleIds,
      waitingIds: waiting,
      channelName: (id) => look.channelById.get(id)?.name,
      sectorName: (id) => look.sectorOf(id)?.name,
    }),
    sort.by,
    sort.desc,
    { sector: (id) => look.sectorOf(id)?.name ?? "", owner: look.ownerName },
  );
  // Mine: its owner, or holding the role that answers for it (ADR 0085, addendum of 2026-11-21).
  const counts = {
    mine: agents.filter((a) => ownsAgentAs(a, me.user.id, look.myRoleIds)).length,
    working: agents.filter((a) => a.busy).length,
    waiting: agents.filter((a) => waiting.has(a.id)).length,
    noOwner: agents.filter((a) => !hasAgentOwner(a)).length,
  };
  const head = (by: TeamSort, label: string, className?: string) => (
    <th className={className} aria-sort={sort.by === by ? (sort.desc ? "descending" : "ascending") : undefined}>
      <button
        type="button"
        className="pu-sort"
        onClick={() => setSort((s) => ({ by, desc: s.by === by ? !s.desc : false }))}
      >
        {label}
        {sort.by === by && <Icon name={sort.desc ? "chevronDown" : "chevronUp"} size={14} />}
      </button>
    </th>
  );
  const showSector = groupBy !== "sector" && groups.length > 0;
  // Grouped by who answers for them, each heading names them: the column would repeat it on every row.
  const showOwner = groupBy !== "owner";
  const columns = 5 + (showSector ? 1 : 0) + (showOwner ? 1 : 0) + (manages ? 1 : 0) + (picks ? 1 : 0);
  const chosen = rows.filter((a) => pickedIds.has(a.id) && pickable(a));
  const shownPickable = rows.filter(pickable);
  const pick = (ids: readonly string[], on: boolean) => {
    const next = new Set(pickedIds);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setPicked(next);
  };
  // The count joins the title's own words, so a title led by a face or a mark shares their baseline.
  const section = (key: string, title: (count: ReactNode) => ReactNode, list: TeamAgent[]) =>
    list.length === 0 ? null : (
      <Fragment key={key}>
        <tr className="team-table__section">
          <th colSpan={columns} scope="colgroup">
            {title(<span className="muted"> · {list.length}</span>)}
          </th>
        </tr>
        {list.map(row)}
      </Fragment>
    );
  const row = (a: TeamAgent) => {
    const sector = look.sectorOf(a.id);
    const channels = (a.channelIds ?? []).flatMap((id) => look.channelById.get(id) ?? []);
    const directory = look.dir.agentById.get(a.id);
    return (
      <tr key={a.id} className="team-table__row" data-picked={pickedIds.has(a.id) || undefined}>
        {picks && (
          <td className="team-table__pick">
            {pickable(a) && (
              <Checkbox
                checked={pickedIds.has(a.id)}
                onCheckedChange={(on) => pick([a.id], on)}
                aria-label={t("team.list.bulk.pick", { name: a.name })}
              />
            )}
          </td>
        )}
        <td className="team-table__who">
          <Link
            to="/org/$orgId/agents/$agentId"
            params={{ orgId: org.id, agentId: a.id }}
            className="team-table__link ac-mediarow ac-mediarow--row"
          >
            <span className="ac-mediarow__face">
              <AgentAvatar agentId={a.id} name={a.name} size="sm" running={a.busy} />
            </span>
            <span className="ac-mediarow__head">
              <b>{a.name}</b>
              <span className={cx("ac-mediarow__meta", seesFactsOnly(a) && "team-table__private")}>
                @{a.handle}
                {seesFactsOnly(a) && (
                  <>
                    {" · "}
                    <span className="team-private ac-iconline">
                      <Icon name="lock" size={14} />
                      {t("agentPage.facts.private")}
                    </span>
                  </>
                )}
              </span>
            </span>
          </Link>
        </td>
        <td className="team-table__role">{a.role || <span className="muted">—</span>}</td>
        {showSector && (
          <td>
            {sector ? (
              <span className="ac-iconline">
                <SectorMark group={sector} size={14} />
                {sector.name}
              </span>
            ) : (
              <span className="muted">{t("agentGroups.none")}</span>
            )}
          </td>
        )}
        {showOwner && (
          <td>
            {a.ownerRoleId ? (
              <OwnerRoleWho role={look.dir.roleById.get(a.ownerRoleId)}>
                {look.ownerName(null, a.ownerRoleId)}
              </OwnerRoleWho>
            ) : a.ownerUserId ? (
              <span className="team-who">
                <PersonAvatar id={a.ownerUserId} name={look.personName(a.ownerUserId)} size="xs" />
                {look.personName(a.ownerUserId)}
              </span>
            ) : (
              <span className="muted">{t("team.noOwner")}</span>
            )}
          </td>
        )}
        <td>
          {channels.length === 0 ? (
            <span className="muted">{t("team.list.noChannel")}</span>
          ) : (
            <span className="team-chips">
              {channels.slice(0, ROW_CHANNELS).map((c) => (
                <Link
                  key={c.id}
                  to="/org/$orgId/c/$channelId"
                  params={{ orgId: org.id, channelId: c.id }}
                  className="team-chip"
                >
                  <ChannelName name={c.name} private={c.visibility === "private"} />
                </Link>
              ))}
              {channels.length > ROW_CHANNELS && (
                <span
                  className="team-chip team-chip--more"
                  title={channels
                    .slice(ROW_CHANNELS)
                    .map((c) => `#${c.name}`)
                    .join(", ")}
                >
                  +{channels.length - ROW_CHANNELS}
                </span>
              )}
            </span>
          )}
        </td>
        <td>
          {waiting.has(a.id) ? (
            <span className="team-now" data-waiting="">
              <Icon name="clock" size={14} />
              {t("team.list.filter.waiting")}
            </span>
          ) : (
            <AgentNow agent={a} />
          )}
        </td>
        {manages && (
          <td className="team-table__menu">
            {directory && managesAgent(a) && (
              // What the bar does for several, for this one; then where it sits and who it reports to.
              <MoreMenu label={t("agentGroups.options", { name: a.name })}>
                <MenuItem icon="bulb" onSelect={() => setRowOpen({ kind: "ai", agent: a })}>
                  {t("team.list.bulk.ai")}
                </MenuItem>
                <MenuItem icon="person" onSelect={() => setRowOpen({ kind: "owner", agent: a })}>
                  {t("team.list.bulk.owner")}
                </MenuItem>
                <MenuSeparator />
                <AgentGroupSub
                  agent={directory}
                  groups={groups}
                  onNewGroup={() => setDialog({ mode: "create", agentIds: [a.id] })}
                />
                <ReportsToSub agent={a} team={agents} lodiId={look.lodi?.id} />
              </MoreMenu>
            )}
          </td>
        )}
      </tr>
    );
  };
  const body = () => {
    if (groupBy === "sector") {
      const by = agentSections(rows, groups, (a) => a.id);
      return [
        ...by.groups.map(({ group, items }) =>
          section(
            group.id,
            (count) => (
              // "Group by: department" above already names what each heading is.
              <span className="ac-iconline team-table__group">
                <SectorMark group={group} size={14} />
                <span>
                  <b>{group.name}</b>
                  {count}
                </span>
              </span>
            ),
            items,
          ),
        ),
        section(
          "none",
          (count) => (
            <>
              <b>{t("agentGroups.none")}</b>
              {count}
            </>
          ),
          by.ungrouped,
        ),
      ];
    }
    if (groupBy === "owner") {
      // By who answers for them: a person, a role (`role:<id>`, ADR 0085, addendum of 2026-11-21) or nobody.
      const NONE = "none";
      const keyOf = (a: TeamAgent) => ownerValueOf(a, NONE);
      const owners = [...new Set(rows.map(keyOf))];
      return owners.map((key) => {
        const roleId = roleOfOwnerValue(key);
        return section(
          key,
          (count) =>
            roleId ? (
              <OwnerRoleWho role={look.dir.roleById.get(roleId)}>
                <span>
                  <b>{look.ownerName(null, roleId)}</b>
                  {count}
                </span>
              </OwnerRoleWho>
            ) : key !== NONE ? (
              <span className="team-who">
                <PersonAvatar id={key} name={look.personName(key)} size="xs" />
                <span>
                  <b>{look.personName(key)}</b>
                  {count}
                </span>
              </span>
            ) : (
              <>
                <b>{t("team.noOwner")}</b>
                {count}
              </>
            ),
          rows.filter((a) => keyOf(a) === key),
        );
      });
    }
    return rows.map(row);
  };
  // A filter that would show nobody says nothing: it shows while it has someone, or while it is on.
  const shownFilters = FILTERS.filter((f) => counts[f] > 0 || filter === f);
  const grouping = (
    <Select
      size="sm"
      aria-label={t("team.list.groupBy")}
      value={groupBy}
      onValueChange={setGroupBy}
      options={(["sector", "owner", "none"] as const)
        .filter((g) => g !== "sector" || groups.length > 0)
        .map((g) => ({ value: g, label: t(`team.list.by.${g}`) }))}
    />
  );
  return (
    <>
      {/* Group by ends the filters' row, so on a phone it scrolls with them instead of sitting alone on a row. */}
      <Toolbar
        label={t("team.list.filterLabel")}
        search={
          <SearchField
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onClear={() => setQ("")}
            clearLabel={t("filters.clearSearch")}
            placeholder={t("team.list.search")}
            aria-label={t("team.list.search")}
          />
        }
      >
        {who}
        {shownFilters.map((f) => (
          <FilterToggle
            key={f}
            pressed={filter === f}
            onPressedChange={(on) => setFilter(on ? f : "all")}
            count={counts[f]}
          >
            {t(`team.list.filter.${f}`)}
          </FilterToggle>
        ))}
        {grouping}
      </Toolbar>
      <Card className="pu-table-card team-table-card">
        <table className="pu-table team-table team-table--agents">
          <thead>
            <tr>
              {picks && (
                <th className="team-table__pick">
                  <Checkbox
                    checked={
                      chosen.length === 0 ? false : chosen.length === shownPickable.length ? true : "indeterminate"
                    }
                    disabled={shownPickable.length === 0}
                    onCheckedChange={(on) =>
                      pick(
                        shownPickable.map((a) => a.id),
                        on,
                      )
                    }
                    aria-label={t("team.list.bulk.pickAll")}
                  />
                </th>
              )}
              {head("name", t("team.list.col.agent"), "team-table__who")}
              {head("role", t("team.list.col.role"))}
              {showSector && head("sector", t("agentGroups.group"))}
              {showOwner && head("owner", t("team.list.col.owner"))}
              <th>{t("team.list.col.channels")}</th>
              <th>{t("team.list.col.now")}</th>
              {manages && (
                <th>
                  <span className="ac-visually-hidden">{t("team.list.col.menu")}</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>{body()}</tbody>
        </table>
        {rows.length === 0 && (
          <EmptyState
            size="inline"
            actions={
              <Button
                size="sm"
                onClick={() => {
                  setQ("");
                  setFilter("all");
                }}
              >
                {t("filters.clearAll")}
              </Button>
            }
          >
            {q.trim() ? t("common.noMatch", { q: q.trim() }) : t("agentPage.activity.noneFilter")}
          </EmptyState>
        )}
      </Card>
      {dialog && <GroupNameDialog purpose={dialog} onClose={() => setDialog(null)} />}
      {rowOpen?.kind === "ai" && (
        <AgentsAiDialog
          picked={[rowOpen.agent]}
          names={rowOpen.agent.name}
          onClose={() => setRowOpen(null)}
          onReopen={() => setRowOpen(rowOpen)}
        />
      )}
      {rowOpen?.kind === "owner" && (
        <OwnerDialog picked={[rowOpen.agent]} names={rowOpen.agent.name} onClose={() => setRowOpen(null)} />
      )}
      {chosen.length > 0 && <AgentsBulkBar picked={chosen} groups={groups} onClear={() => setPicked(new Set())} />}
    </>
  );
}

/** A role that answers for agents (ADR 0085, addendum of 2026-11-21): its mark where a face goes, then its name. */
function OwnerRoleWho({ role, children }: { role: OrgRole | undefined; children: ReactNode }) {
  return (
    <span className="team-who">
      {role && <RoleMark color={role.color} icon={role.icon} size={18} />}
      {children}
    </span>
  );
}

function PeopleTable({ agents, groups, who }: { agents: TeamAgent[]; groups: AgentGroup[]; who: ReactNode }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const look = useTeamLookups(groups);
  const roles = useRoles(org.id).data?.roles ?? [];
  const people = [...look.dir.members].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <Toolbar>{who}</Toolbar>
      <Card className="pu-table-card team-table-card">
        <table className="pu-table team-table team-table--agents">
          <thead>
            <tr>
              <th className="team-table__who">{t("team.list.col.person")}</th>
              <th>{t("team.list.col.roles")}</th>
              <th>{t("team.list.col.caresFor")}</th>
              <th>{t("team.view.sectors")}</th>
            </tr>
          </thead>
          <tbody>
            {people.map((m) => {
              // The agents they answer for, themselves or through a role they hold (ADR 0085, addendum of 2026-11-21).
              const mine = agents.filter((a) => ownsAgentAs(a, m.userId, m.roleIds ?? []));
              const held = roles.filter((r) => m.roleIds?.includes(r.id));
              const leads = groups.filter((g) => g.leadUserId === m.userId || g.backupUserId === m.userId);
              return (
                <tr key={m.userId} className="team-table__row">
                  <td className="team-table__who">
                    <span className="ac-mediarow ac-mediarow--row">
                      <span className="ac-mediarow__face">
                        <PersonAvatar id={m.userId} name={m.name} size="sm" presence />
                      </span>
                      <span className="ac-mediarow__head">
                        <b>{m.name}</b>
                        <span className="ac-mediarow__meta">{t(`roles.${m.role}`)}</span>
                      </span>
                    </span>
                  </td>
                  <td data-empty={held.length === 0 || undefined}>
                    {held.length === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      <span className="team-chips">
                        {held.map((r) => (
                          <span key={r.id} className="ac-iconline">
                            <RoleMark color={r.color} icon={r.icon} size={14} />
                            {r.name}
                          </span>
                        ))}
                      </span>
                    )}
                  </td>
                  <td data-empty={mine.length === 0 || undefined}>
                    {mine.length === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      <span className="team-chips">
                        {mine.map((a) => (
                          <Link
                            key={a.id}
                            to="/org/$orgId/agents/$agentId"
                            params={{ orgId: org.id, agentId: a.id }}
                            className="team-who"
                          >
                            <AgentAvatar agentId={a.id} name={a.name} size="xs" />
                            {a.name}
                          </Link>
                        ))}
                      </span>
                    )}
                  </td>
                  <td data-empty={leads.length === 0 || undefined}>
                    {leads.length === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      <span className="team-chips">
                        {leads.map((g) => (
                          <span key={g.id} className="ac-iconline">
                            <SectorMark group={g} size={14} />
                            {t(g.leadUserId === m.userId ? "team.sectors.leads" : "team.sectors.covers", {
                              name: g.name,
                            })}
                          </span>
                        ))}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </>
  );
}
