import type { Agent, AgentAudience, AudienceMode } from "@agenteschat/client";
import { useAgents, useAiStatus, useRoles, useWorkspaceApprovalsLevel } from "@agenteschat/client";
import { actsAloneLine, approvalsLevelOf, sensitiveAsks } from "@agenteschat/client/lib/approvals-level";
import {
  agentsReach,
  audienceModeKey,
  audienceModeTextKey,
  audienceSummary,
  type EditorsMode,
  type EditorsValue,
  offersConsultable,
  reachShortKey,
} from "@agenteschat/client/lib/audience";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { aiStateOf, onlyOwnerReplies } from "@agenteschat/client/lib/no-ai";
import { rolePicksInSight } from "@agenteschat/client/lib/personal-view";
import { isEveryone, PEOPLE_SEARCH_FROM, sortRoles } from "@agenteschat/client/lib/roles";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Avatar,
  Button,
  Checkbox,
  fold,
  HintLine,
  Icon,
  type IconName,
  InfoHint,
  OptionList,
  PickerHeading,
  RoleMark,
  ScrollArea,
  SearchField,
  Select,
  SettingRow,
  Switch,
  Token,
  TokenList,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { usePersonalView } from "@/hooks/usePersonalView";
import { RoleChecklist } from "./roles/RoleChecklist";

/** A picture per choice: the whole workspace, the people you pick, only the person responsible. */
export const AUDIENCE_ICON: Record<AudienceMode, IconName> = {
  everyone: "audienceEveryone",
  people: "audiencePeople",
  owner: "audienceOwner",
};

const MODES: AudienceMode[] = ["everyone", "people", "owner"];

/**
 * "Seus agentes só atendem você.", before inviting anyone (setup's Team step, Members' invite card): every agent
 * with an AI is the viewer's and answers only them, so whoever joins now gets no answer. Nothing otherwise.
 */
export function OnlyYouNote({ orgId, viewerId }: { orgId: string; viewerId: string }) {
  const { t } = useTranslation();
  const agents = useAgents(orgId);
  const status = useAiStatus(orgId);
  const thinks = (id: string) => (aiStateOf(status.data, id) ?? "no_ai") !== "no_ai";
  if (!onlyOwnerReplies(agents.data ?? [], thinks, viewerId)) return null;
  return (
    <p className="setup-line ac-iconline">
      <Icon name="audienceOwner" size={14} />
      <span>
        {t("members.agentsOnlyYou")}{" "}
        <InfoHint name={t("common.about", { label: t("members.agentsOnlyYou") })}>
          {t("members.agentsOnlyYouHint")}
        </InfoHint>
      </span>
    </p>
  );
}

/**
 * The three choices (Todos do workspace / Só algumas pessoas ou cargos / Só o
 * responsável), with the roles and people picker under the second, and whether other agents may consult it for
 * the rest (ADR 0085 addendum).
 * The choices are the kit's rows everywhere (the agent's page, its dialogs, the new agent, its setup, Lodi).
 * A personal workspace says them plainly, people before roles, and offers roles only when one is worth picking
 * (`rolePicksInSight`) unless `everyRole` (ADR 0159); the choices themselves are the same.
 */
export function AudienceChoice({
  value,
  onChange,
  ownerUserId,
  ownerRoleId = null,
  agentName,
  idPrefix,
  onPlan = false,
  everyRole = false,
  agent,
}: {
  value: AgentAudience;
  onChange: (next: AgentAudience) => void;
  ownerUserId: string | null;
  /** The role that answers for it instead of a person (ADR 0085, addendum of 2026-11-21). */
  ownerRoleId?: string | null;
  agentName: string;
  idPrefix: string;
  /** It thinks with a person's plan (ADR 0059 §5). */
  onPlan?: boolean;
  /** Every role to pick, in a personal workspace too (the agent page's own "Who can talk"). */
  everyRole?: boolean;
  /** The agent once it exists, for its approvals level; one being made follows the workspace's. */
  agent?: Pick<Agent, "approvalsLevel" | "approvalsLevelOwn">;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const workspaceLevel = useWorkspaceApprovalsLevel(org.id);
  const g = agentGrammar(agentName);
  const owner = ownerUserId ? dir.memberById.get(ownerUserId) : undefined;
  const ownerRole = ownerRoleId ? dir.roleName(ownerRoleId) : undefined;
  const reach = agentsReach(value, onPlan, ownerUserId);
  // "Only the owner" names the role that answers for it: "Only whoever holds Engineering".
  const modeTitle = (mode: AudienceMode) =>
    mode === "owner" && ownerRole ? t("audience.mode.ownerRole", { role: ownerRole }) : t(audienceModeKey(org, mode));
  const modeText = (mode: AudienceMode) =>
    mode === "owner"
      ? ownerRole
        ? t("audience.modeText.ownerRole", { ...g, role: ownerRole })
        : owner
          ? t("audience.modeText.owner", { ...g, owner: owner.name })
          : t("audience.modeText.noOwner")
      : t(audienceModeTextKey(org, mode), g);
  return (
    <div className="stack-4" style={{ gap: 12 }}>
      <OptionList
        aria-label={t("audience.title", g)}
        value={value.mode}
        onValueChange={(mode) => onChange({ ...value, mode })}
        options={MODES.map((mode) => ({
          value: mode,
          leading: (
            <span className="audience-card__icon">
              <Icon name={AUDIENCE_ICON[mode]} size={20} />
            </span>
          ),
          title: modeTitle(mode),
          description: modeText(mode),
          disabled: mode === "owner" && !ownerUserId && !ownerRoleId,
        }))}
      />
      {value.mode === "people" && (
        <AudiencePeoplePicker
          value={value}
          onChange={(next) => onChange({ ...value, ...next })}
          ownerUserId={ownerUserId}
          ownerRoleId={ownerRoleId}
          idPrefix={idPrefix}
          everyRole={everyRole}
        />
      )}
      {reach && (
        <span className="small muted">
          <HintLine name={t("common.about", { label: t("audience.title", g) })} hint={t(`audience.agents.${reach}`, g)}>
            {t("audience.notListed")} {t(reachShortKey(reach))}
          </HintLine>
        </span>
      )}
      {offersConsultable(value, onPlan) && (
        <SettingRow
          title={t("audience.consultable", g)}
          hint={{
            name: t("common.about", { label: t("audience.consultable", g) }),
            text: sensitiveAsks(agent ? approvalsLevelOf(agent) : workspaceLevel)
              ? t("audience.consultableHint", g)
              : t("common.joinSentences", {
                  a: t("audience.consultableHintAlone", g),
                  b: actsAloneLine(t, { name: agentName, approvalsLevelOwn: agent?.approvalsLevelOwn }),
                }),
          }}
          htmlFor={`${idPrefix}-consultable`}
        >
          <Switch
            id={`${idPrefix}-consultable`}
            checked={value.consultable ?? true}
            onCheckedChange={(consultable) => onChange({ ...value, consultable })}
          />
        </SettingRow>
      )}
    </div>
  );
}

const NEW_MODES: AudienceMode[] = ["owner", "everyone", "people"];

/**
 * Who will talk to an agent being made (or to a team's), in one row where it is made: only whoever answers for it until
 * its creator picks everyone, or some people and roles right under it. People already picked (by who proposed the
 * agent) are named, with a way to change them. Whether other agents consult it for the rest starts off and is its
 * page's. Nothing for someone alone in a personal workspace, who has nobody else to pick.
 */
export function NewAudience({
  value,
  onChange,
  ownerUserId,
  ownerRoleId = null,
  idPrefix,
  disabled = false,
}: {
  value: AgentAudience;
  onChange: (next: AgentAudience) => void;
  ownerUserId: string | null;
  ownerRoleId?: string | null;
  idPrefix: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const { solo } = usePersonalView();
  const [picking, setPicking] = useState(false);
  if (solo && value.mode === "owner") return null;
  const owner = ownerUserId ? dir.memberById.get(ownerUserId)?.name : undefined;
  const ownerRole = ownerRoleId ? dir.roleName(ownerRoleId) : undefined;
  const label = (mode: AudienceMode) =>
    mode !== "owner"
      ? t(audienceModeKey(org, mode))
      : ownerRole
        ? t("audience.mode.ownerRole", { role: ownerRole })
        : ownerUserId === me.user.id
          ? t("audience.onlyYouForNow")
          : owner
            ? t("audience.summary.owner", { name: owner })
            : t("audience.mode.owner");
  const id = `${idPrefix}-who`;
  const some = value.mode === "people";
  return (
    <SettingRow
      title={t("audience.section")}
      htmlFor={id}
      status={
        some && !picking ? (
          <>
            {audienceSummary(
              t,
              { audience: value, ownerUserId, ownerRoleId } as Agent,
              (person) => dir.memberById.get(person)?.name,
              dir.roleName,
              org,
            )}{" "}
            <Button variant="link" disabled={disabled} onClick={() => setPicking(true)}>
              {t("profile.audienceEdit")}
            </Button>
          </>
        ) : undefined
      }
      under={
        some && picking && !disabled ? (
          <AudiencePeoplePicker
            value={value}
            onChange={(next) => onChange({ ...value, ...next })}
            ownerUserId={ownerUserId}
            ownerRoleId={ownerRoleId}
            idPrefix={idPrefix}
          />
        ) : undefined
      }
    >
      <Select
        id={id}
        size="sm"
        align="end"
        value={value.mode}
        disabled={disabled}
        onValueChange={(mode) => {
          setPicking(mode === "people");
          onChange({ ...value, mode });
        }}
        options={NEW_MODES.map((mode) => ({
          value: mode,
          label: label(mode),
          leading: <Icon name={AUDIENCE_ICON[mode]} size={16} />,
        }))}
      />
    </SettingRow>
  );
}

/** A picture per choice of "Quem pode editar": only who looks after it, or the people and roles you pick too. */
const EDITORS_ICON: Record<EditorsMode, IconName> = {
  owner: "audienceOwner",
  people: "audiencePeople",
};

const EDITORS_MODES: EditorsMode[] = ["owner", "people"];

/**
 * "Quem pode editar" (ADR 0085 addendum of 2026-11-17), shown as "Quem pode falar" shows its choices: only who looks
 * after the agent (its owner, the administrators, and who edits agents and talks to it), or some people and roles too,
 * picked the same way (`AudiencePeoplePicker`). Choosing "owner" keeps the picks in view; saved, it names nobody. The
 * line under it says what editing changes and what stays with who edits agents.
 */
export function EditorsChoice({
  value,
  onChange,
  ownerUserId,
  ownerRoleId = null,
  agentName,
  idPrefix,
  note = false,
}: {
  value: EditorsValue;
  onChange: (next: EditorsValue) => void;
  ownerUserId: string | null;
  /** The role that answers for it instead of a person (ADR 0085, addendum of 2026-11-21). */
  ownerRoleId?: string | null;
  agentName: string;
  idPrefix: string;
  /** Says what editing covers under the choice (a dialog), for a card that hasn't it behind its title's ⓘ. */
  note?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const g = agentGrammar(agentName);
  const owner = ownerUserId ? dir.memberById.get(ownerUserId) : undefined;
  const ownerRole = ownerRoleId ? dir.roleName(ownerRoleId) : undefined;
  const modeText = (mode: EditorsMode) =>
    mode === "people"
      ? t("editors.modeText.people", g)
      : ownerRole
        ? t("editors.modeText.ownerRole", { ...g, role: ownerRole })
        : owner
          ? t("editors.modeText.owner", { ...g, owner: owner.name })
          : t("editors.modeText.noOwner", g);
  return (
    <div className="stack-4" style={{ gap: 12 }}>
      <OptionList
        aria-label={t("editors.title", g)}
        value={value.mode}
        onValueChange={(mode) => onChange({ ...value, mode })}
        options={EDITORS_MODES.map((mode) => ({
          value: mode,
          leading: (
            <span className="audience-card__icon">
              <Icon name={EDITORS_ICON[mode]} size={20} />
            </span>
          ),
          title: t(`editors.mode.${mode}`, g),
          description: modeText(mode),
        }))}
      />
      {value.mode === "people" && (
        <AudiencePeoplePicker
          value={value}
          onChange={(next) => onChange({ ...value, ...next })}
          ownerUserId={ownerUserId}
          ownerRoleId={ownerRoleId}
          idPrefix={idPrefix}
          rolesHint={t("editors.rolesHint")}
          // Never "Only you, for now": with nobody picked, the administrators and who edits agents and talks to it
          // still edit (ADR 0085 addendum of 2026-11-17), as the "owner" choice says.
          ownerLine={
            ownerRole
              ? t("audience.ownerRoleAlways", { role: ownerRole })
              : owner
                ? t("audience.ownerAlways", { name: owner.name })
                : undefined
          }
          everyRole
        />
      )}
      {note && <span className="small muted">{t("editors.note", g)}</span>}
    </div>
  );
}

/**
 * The people and roles under "Only some people or roles": who always can (the owner), what's picked as tokens, and a
 * search over the workspace's roles and people with a check each. `within`: only these may be picked (an admin
 * narrowing someone's device takes people away, never adds them); `rolesHint` says what a role grants here.
 */
export function AudiencePeoplePicker({
  value,
  onChange,
  ownerUserId,
  ownerRoleId = null,
  idPrefix,
  within,
  rolesHint,
  ownerLine,
  everyRole = false,
}: {
  value: { userIds: string[]; roleIds?: string[] };
  onChange: (next: { userIds: string[]; roleIds: string[] }) => void;
  ownerUserId: string | null;
  /** The role that answers for it: it always counts, so it is never offered (ADR 0085, addendum of 2026-11-21). */
  ownerRoleId?: string | null;
  idPrefix: string;
  within?: { userIds: string[]; roleIds: string[] };
  rolesHint?: string;
  /**
   * The line about the owner, in place of the audience's ("Only you, for now" while nobody is picked): for a list where
   * others besides the owner always count too ("Who can edit").
   */
  ownerLine?: string;
  /** Every role to pick, in a personal workspace too (the agent page's own "Who can talk"). */
  everyRole?: boolean;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const owner = ownerUserId ? dir.memberById.get(ownerUserId) : undefined;
  const ownerRole = ownerRoleId ? dir.roleName(ownerRoleId) : undefined;
  const roles = useRoles(org.id);
  const [query, setQuery] = useState("");
  const picked = new Set(value.userIds);
  const pickedRoles = new Set(value.roleIds ?? []);
  const candidates = dir.members.filter(
    (m) => m.userId !== ownerUserId && (!within || within.userIds.includes(m.userId)),
  );
  // `everyone` ("Todos") is the first choice, not a role to pick. A personal workspace's family picks people, unless a
  // role is worth it or already picked (ADR 0159).
  const personal = isPersonal(org);
  const allRoles = roles.data?.roles ?? [];
  const roleCandidates =
    everyRole || rolePicksInSight(org, allRoles, value.roleIds ?? [])
      ? sortRoles(
          allRoles.filter((r) => !isEveryone(r) && r.id !== ownerRoleId && (!within || within.roleIds.includes(r.id))),
        )
      : [];
  const q = fold(query.trim());
  const rows = candidates.filter((m) => !q || fold(`${m.name} ${m.email} ${m.handle}`).includes(q));
  const roleRows = roleCandidates.filter((r) => !q || fold(r.name).includes(q));
  const toggle = (key: "userIds" | "roleIds", id: string, on: boolean) => {
    const next = new Set(value[key] ?? []);
    if (on) next.add(id);
    else next.delete(id);
    onChange({ userIds: value.userIds, roleIds: value.roleIds ?? [], [key]: [...next] });
  };
  // Without a role to pick (a personal workspace's family), the search is for people only.
  const peopleOnly = personal && roleCandidates.length === 0;
  const searchLabel = t(peopleOnly ? "audience.searchPeople" : "audience.search");
  const roleGroup = (
    <>
      {/* What a role grants here, behind the ⓘ: a line of its own over the roles added a third block to the card. */}
      <PickerHeading
        label={
          <span className="ac-hintline">
            {t("audience.roles")}
            <InfoHint name={t("common.about", { label: t("audience.roles") })}>
              {rolesHint ?? t("audience.rolesHint")}
            </InfoHint>
          </span>
        }
      />
      <RoleChecklist
        roles={roleRows}
        picked={pickedRoles}
        onToggle={(id, on) => toggle("roleIds", id, on)}
        idPrefix={idPrefix}
      />
    </>
  );
  return (
    <div className="people-picker">
      {ownerRole ? (
        <span className="small muted">
          {ownerLine ??
            (picked.size > 0 || pickedRoles.size > 0
              ? t("audience.ownerRoleAlways", { role: ownerRole })
              : t("audience.onlyOwnerRoleForNow", { role: ownerRole }))}
        </span>
      ) : (
        owner && (
          <span className="small muted">
            {ownerLine ??
              (picked.size > 0 || pickedRoles.size > 0
                ? t("audience.ownerAlways", { name: owner.name })
                : ownerUserId === me.user.id
                  ? t("audience.onlyYouForNow")
                  : t("audience.onlyOwnerForNow", { name: owner.name }))}
          </span>
        )
      )}
      {/* Who is picked, on top only where the list is too long to see its own checks at a glance. */}
      {candidates.length + roleCandidates.length > PEOPLE_SEARCH_FROM && (picked.size > 0 || pickedRoles.size > 0) && (
        <TokenList label={t("audience.picked")}>
          {roleCandidates
            .filter((r) => pickedRoles.has(r.id))
            .map((r) => (
              <li key={r.id}>
                <Token
                  leading={<RoleMark color={r.color} icon={r.icon} size={18} />}
                  removeLabel={t("common.removeName", { name: r.name })}
                  onRemove={() => toggle("roleIds", r.id, false)}
                >
                  {r.name}
                </Token>
              </li>
            ))}
          {candidates
            .filter((m) => picked.has(m.userId))
            .map((m) => (
              <li key={m.userId}>
                <Token
                  leading={<Avatar kind="person" size="xs" name={m.name} imageUrl={m.image} />}
                  removeLabel={t("common.removeName", { name: m.name })}
                  onRemove={() => toggle("userIds", m.userId, false)}
                >
                  {m.name}
                </Token>
              </li>
            ))}
        </TokenList>
      )}
      <SearchField
        size="sm"
        aria-label={searchLabel}
        placeholder={searchLabel}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onClear={() => setQuery("")}
        clearLabel={t("filters.clearSearch")}
      />
      {/* A list taller than its room fades at the edge it goes on past, so a row cut there reads as more to scroll. */}
      <ScrollArea className="people-picker__results" role="region" aria-label={searchLabel}>
        {rows.length === 0 && roleRows.length === 0 ? (
          <p className="small muted">{q ? t("common.noMatch", { q: query.trim() }) : t("aiHub.detail.nobody")}</p>
        ) : (
          <>
            {roleRows.length > 0 && !personal && roleGroup}
            {rows.length > 0 && (
              <>
                {roleRows.length > 0 && <PickerHeading label={t("audience.people")} />}
                {rows.map((m) => {
                  const id = `${idPrefix}-p-${m.userId.replace(/[^a-zA-Z0-9]/g, "-")}`;
                  return (
                    <label key={m.userId} htmlFor={id} className="scope-row">
                      <Checkbox
                        id={id}
                        checked={picked.has(m.userId)}
                        onCheckedChange={(on) => toggle("userIds", m.userId, on)}
                      />
                      <Avatar kind="person" size="sm" name={m.name} imageUrl={m.image} />
                      <span className="scope-row__text">
                        <span>{m.name}</span>
                        <span className="small muted">{m.email}</span>
                      </span>
                    </label>
                  );
                })}
              </>
            )}
            {/* A personal workspace's family picks people first (ADR 0159). */}
            {roleRows.length > 0 && personal && roleGroup}
          </>
        )}
      </ScrollArea>
    </div>
  );
}

/**
 * A "people" audience needs someone (a person or a role) besides an absent owner. `owner`: anything naming one, a
 * person's id or a role's (ADR 0085, addendum of 2026-11-21), else null.
 */
export const audienceValid = (a: AgentAudience, owner: string | null | undefined) =>
  a.mode === "everyone" ||
  (a.mode === "owner" ? Boolean(owner) : a.userIds.length > 0 || (a.roleIds?.length ?? 0) > 0 || Boolean(owner));
