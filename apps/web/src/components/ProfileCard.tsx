import type { Actor, Agent, AgentAudience, DmTarget } from "@agenteschat/client";
import {
  agentWorkingIn,
  useAgentDetail,
  useAiStatus,
  useChannels,
  useModels,
  usePeople,
  useRoles,
  useSendDm,
  useSetMemberRoles,
  useSettings,
  useUpdateAgent,
} from "@agenteschat/client";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { type WorkPlaceNames, workDetail } from "@agenteschat/client/lib/agent-work";
import {
  audienceLines,
  audienceNotice,
  audienceOf,
  audiencePatch,
  audienceWithMe,
  canEditAudience,
  canTalk,
  modeOf,
  planKeepsOut,
  seesDetails,
  writesDm,
} from "@agenteschat/client/lib/audience";
import { brainLine, engineOfBrain } from "@agenteschat/client/lib/brain";
import { errorText } from "@agenteschat/client/lib/errors";
import { clockHour, formatMonthYear, formatPercent, relativeTime, shortModel } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { can } from "@agenteschat/client/lib/permissions";
import { agentFaceWord, agentWhyKey, isOutOfOffice, statusEndNote } from "@agenteschat/client/lib/presence";
import { apiModelName, autoMakerOf } from "@agenteschat/client/lib/providers";
import { isRightHand, tellsNameStory } from "@agenteschat/client/lib/right-hand";
import { rolesOf } from "@agenteschat/client/lib/roles";
import { timezoneName } from "@agenteschat/client/lib/routines";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Avatar,
  Button,
  Disclosure,
  EmojiPickerPopover,
  Icon,
  Locked,
  Meter,
  MoreMenu,
  PlanMeter,
  Popover,
  ProviderLogo,
  RoleMark,
  Token,
  useHoverCard,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { InCallNote } from "@/calls/presence";
import { AudienceChoice, audienceValid } from "@/components/AgentAudience";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ModelPickerButton } from "@/components/ai/ModelPicker";
import { useOpensComputer } from "@/components/computer/facts";
import { useOpenComputer } from "@/components/computer/open";
import { MenuEntries } from "@/components/DesktopMenus";
import { useCopy } from "@/components/machine-bits";
import { NoAiChip } from "@/components/NoAi";
import { OpensAgent } from "@/components/OpensAgent";
import { useOrg } from "@/components/org-context";
import { PlanOwnerOnlyNote } from "@/components/PlanOwnerOnly";
import { LetMeTalkButton, NoDmNote, useWidenAsk } from "@/components/ReachLines";
import { useEmojiLabels } from "@/components/Reactions";
import { RolesPicker } from "@/components/roles/RolesPicker";
import { colorOf, ProfileSky } from "@/components/Sky";
import { TextAction } from "@/components/UsagePauseCard";
import { SeeUsageQueue } from "@/components/UsageQueue";
import { useDirectory } from "@/hooks/useDirectory";
import { useNow } from "@/hooks/useNow";
import { useOpenConversation } from "@/hooks/useOpenConversation";
import { type AgentShown, agentLine, personLine, useAgentPresence, usePersonPresence } from "@/hooks/usePresence";
import { type MenuEntry, tidy } from "@/lib/context-menu";
import { entityMenu } from "@/lib/entity-menu";
import { planMeterText, usageShown } from "@/lib/plan-usage";
import { useToast } from "@/lib/toast";
import { AskAccessButton } from "@/pages/agent/PublicCard";
import { useStreams } from "@/realtime/context";
import { useAgentMenu, usePersonMenu } from "./entity-menus";
import { RightHandFacts } from "./RightHandFacts";
import "./profile-card.css";

/** Hover delay before the card opens (mouse and pen only; touch opens on tap). */
export const HOVER_OPEN_MS = 400;

/**
 * Wraps an avatar, author name or mention so it opens the profile card:
 * click, Enter/Space, or ~400 ms of hover with a mouse. Never on touch hover.
 */
export function ProfileTrigger({
  actor,
  label,
  children,
  className,
  decorative,
  describedBy,
  side = "bottom",
}: {
  actor: Actor;
  /** Accessible name of the button ("Perfil de Ada"). */
  label: string;
  /** The id of what the button shows, read after its name (a members row: presence, line, chips). */
  describedBy?: string;
  children: ReactNode;
  className?: string;
  /** A second trigger next to a focusable one (the avatar beside the name): mouse only. */
  decorative?: boolean;
  /** Where the card opens: the members column opens it to its left. */
  side?: "bottom" | "left";
}) {
  const { t } = useTranslation();
  // Hover leaves the focus where it is (the box someone types in), a press or a key brings it in.
  const card = useHoverCard(HOVER_OPEN_MS);
  const button = useRef<HTMLButtonElement>(null);
  // The trigger takes the focus before the card goes: what opens from the card (the agent's panel) gives it back there.
  const leave = () => {
    if (document.activeElement?.closest(".mcard__frame")) button.current?.focus();
    card.close();
  };
  // The right click's entries come from a builder mounted the first time they are asked for, at once (`flushSync`):
  // its hooks (the directory, conversations, pins, live runs…) cost every trigger on every render, and a conversation
  // draws two triggers a message, nearly all of them never right-clicked.
  const [menuWanted, setMenuWanted] = useState(false);
  const build = useRef<(() => MenuEntry[]) | null>(null);
  const menu = entityMenu(() => {
    if (!build.current) flushSync(() => setMenuWanted(true));
    return build.current?.() ?? [];
  });
  return (
    <>
      {menuWanted && <ProfileMenuBuilder actor={actor} build={build} openCard={() => button.current?.click()} />}
      <Popover
        hover={card}
        label={t("profile.cardLabel")}
        side={side}
        className={`profile-card mcard mcard--${actor.type}`}
        trigger={
          <button
            ref={button}
            type="button"
            {...menu}
            className={className ? `profile-trigger ${className}` : "profile-trigger"}
            aria-label={label}
            aria-describedby={describedBy}
            aria-haspopup="dialog"
            tabIndex={decorative ? -1 : undefined}
            aria-hidden={decorative || undefined}
          >
            {children}
          </button>
        }
      >
        {card.open && (
          // A press inside a card the pointer opened keeps it (its menus and pickers open outside it).
          <div className="mcard__frame" onPointerDownCapture={() => card.open === "hover" && card.onOpenChange(true)}>
            {actor.type === "agent" ? (
              <AgentCard agentId={actor.id} onDone={leave} />
            ) : (
              <PersonCard userId={actor.id} onDone={leave} />
            )}
          </div>
        )}
      </Popover>
    </>
  );
}

/** The entries of a trigger's right click, as the agent's or the person's menu has them (`ProfileTrigger`). */
function ProfileMenuBuilder({
  actor,
  build,
  openCard,
}: {
  actor: Actor;
  build: RefObject<(() => MenuEntry[]) | null>;
  openCard: () => void;
}) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agentEntries = useAgentMenu();
  const personEntries = usePersonMenu();
  useLayoutEffect(() => {
    build.current = () => {
      if (actor.type === "agent") {
        const agent = dir.agentById.get(actor.id);
        return agent ? agentEntries(agent) : [];
      }
      const member = dir.memberById.get(actor.id);
      return member ? personEntries(member, openCard) : [];
    };
  });
  return null;
}

/** Discord's shape: the banner, its round buttons (a shortcut, then ⋯), the big face over its edge, then the body. */
function CardShell({
  sky,
  face,
  agent,
  act,
  more,
  onDone,
  children,
}: {
  sky: ReactNode;
  face: ReactNode;
  agent?: boolean;
  /** A round button before the ⋯ (an agent's computer). */
  act?: ReactNode;
  /** The ⋯ menu: the same entries as the right click. */
  more?: MenuEntry[];
  /** Closes the card (a ⋯ entry ran). */
  onDone?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const entries = tidy((more ?? []).filter((e) => e.kind !== "header"));
  return (
    <>
      <div className="mcard__banner" aria-hidden="true">
        {sky}
      </div>
      {(act || entries.length > 0) && (
        <div className="mcard__acts">
          {act}
          {entries.length > 0 && (
            <MoreMenu label={t("profile.more")} className="mcard__act" side="right">
              <MenuEntries entries={entries} onRun={onDone} />
            </MoreMenu>
          )}
        </div>
      )}
      <div className={agent ? "mcard__face mcard__face--agent" : "mcard__face"}>{face}</div>
      <div className="profile-card__body">{children}</div>
    </>
  );
}

/** "Mensagem para Caio": Enter opens the DM (made if new) with the text sent. */
function MessageBox({ target, label, onSent }: { target: DmTarget; label: string; onSent: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const toast = useToast();
  const send = useSendDm(org.id);
  const emojiLabels = useEmojiLabels();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const submit = () => {
    const body = text.trim();
    if (!body || send.isPending) return;
    send.mutate(
      { ...target, body },
      {
        onSuccess: () => {
          setText("");
          onSent();
          void ("agentId" in target
            ? navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: target.agentId } })
            : navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId: org.id, userId: target.userId } }));
        },
        onError: (e) => toast.show(errorText(t, e), "error"),
      },
    );
  };
  // Being deleted, the workspace takes no message (ADR 0088 §7): why, where the box would be.
  if (org.deletion)
    return (
      <p className="small muted ac-iconline" role="status">
        <Icon name="lock" size={16} />
        <span>{t("deleting.composer")}</span>
      </p>
    );
  return (
    <div className="mcard__foot">
      <Locked when={send.isPending}>
        <div className="ac-input-affix mcard__dm">
          <input
            ref={field}
            value={text}
            placeholder={label}
            aria-label={label}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              submit();
            }}
          />
          <EmojiPickerPopover
            labels={emojiLabels}
            side="top"
            align="end"
            onPick={(emoji) => {
              setText((v) => v + emoji);
              field.current?.focus();
            }}
            trigger={
              <button
                type="button"
                className="mcard__emoji"
                aria-label={t("presence.emoji")}
                title={t("presence.emoji")}
              >
                <Icon name="smile" size={18} />
              </button>
            }
          />
        </div>
      </Locked>
    </div>
  );
}

function PersonCard({ userId, onDone }: { userId: string; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const people = usePeople(org.id);
  const settings = useSettings(org.id);
  const dir = useDirectory(org.id);
  const roles = useRoles(org.id).data?.roles ?? [];
  const setRoles = useSetMemberRoles(org.id);
  const personEntries = usePersonMenu();
  const person = people.data?.find((p) => p.userId === userId);
  // Presence and line as the others see them (ADR 0084): a hidden person reads offline, to themselves hidden.
  const shown = usePersonPresence(userId);
  const line = shown?.status ? personLine(shown.status) : null;
  const endNote = shown?.status && statusEndNote(t, i18n.language, shown.status.until, userId === me.user.id);
  const seen = person?.lastSeenAt
    ? t("presence.seen", { when: relativeTime(t, i18n.language, person.lastSeenAt) })
    : null;
  const member = dir.memberById.get(userId);
  const name = person?.name ?? member?.name ?? t("channel.unknownPerson");
  const handle = person?.handle ?? member?.handle;
  const joinedAt = person?.joinedAt ?? member?.joinedAt;
  const owner = (person?.role ?? member?.role) === "owner";
  const outsideOf = person?.outsideOf ?? member?.outsideOf;
  // The roles they hold, top first (ADR 0085); who manages members gives and takes the ones below their own.
  const roleIds = person?.roleIds ?? member?.roleIds ?? [];
  const held = rolesOf({ roleIds }, roles);
  const gives = can(org, "manage_members") && (!owner || org.role === "owner") && roles.some((r) => r.givable);
  // A personal workspace's owner learns nothing from their own roles (ADR 0159): their card leaves them out; anyone
  // else's keeps them, and the "+" to give one.
  const ownRoles = isPersonal(org) && owner && userId === me.user.id;
  const setTo = (next: string[]) =>
    setRoles.mutate({ userId, roleIds: next }, { onError: (e) => toast.show(errorText(t, e), "error") });
  // The person's own zone (the API falls back to the workspace's).
  const timezone = person?.timezone ?? member?.timezone ?? settings.data?.timezone;
  let localTime: string | null = null;
  try {
    localTime = new Intl.DateTimeFormat(i18n.language, {
      hour: clockHour(i18n.language),
      minute: "2-digit",
      ...(timezone ? { timeZone: timezone } : {}),
    }).format(new Date());
  } catch {
    localTime = null;
  }
  return (
    <CardShell
      sky={<ProfileSky color="sky" person />}
      face={
        <Avatar
          kind="person"
          size="lg"
          name={name}
          imageUrl={person?.avatarUrl ?? person?.image ?? member?.avatarUrl ?? member?.image}
          presence={shown?.presence ?? null}
          presenceLabel={shown ? t(`presence.${shown.presence}`) : undefined}
        />
      }
      more={member ? personEntries(member) : []}
      onDone={onDone}
    >
      <div className="list-col mcard__names">
        <span className="profile-card__name">{name}</span>
        {handle && <span className="small muted">@{handle}</span>}
      </div>
      {line && shown?.status && (
        <div className="profile-card__status">
          <span className="profile-card__status-emoji" aria-hidden="true">
            {line.emoji}
          </span>
          <span>
            {line.text}
            {endNote && <small>{endNote}</small>}
          </span>
        </div>
      )}
      <InCallNote kind="person" id={userId} />
      {(owner || held.length > 0 || gives) && !ownRoles && (
        <section className="mcard__section" aria-label={t("profile.roles")}>
          <span className="mcard__label">{t("profile.roles")}</span>
          <div className="mcard__roles">
            {owner && (
              <span title={t("roles.ownerTitle")}>
                <Token leading={<RoleMark color="violet" icon="audienceOwner" size={18} />}>{t("roles.owner")}</Token>
              </span>
            )}
            {held.map((r) => (
              <Token
                key={r.id}
                leading={<RoleMark color={r.color} icon={r.icon} size={18} />}
                {...(gives && r.givable
                  ? {
                      removeLabel: t("common.removeName", { name: r.name }),
                      onRemove: () => setTo(roleIds.filter((id) => id !== r.id)),
                    }
                  : {})}
              >
                {r.name}
              </Token>
            ))}
            {gives && (
              <RolesPicker
                roles={roles}
                value={roleIds}
                onChange={setTo}
                label={t("members.rolesOf", { name })}
                side="right"
                align="start"
                trigger={
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon="plus"
                    className="mcard__add"
                    aria-label={t("members.rolesOf", { name })}
                  />
                }
              />
            )}
          </div>
        </section>
      )}
      <dl className="profile-card__facts">
        {outsideOf && (
          <>
            <dt>{t("members.outside.title")}</dt>
            <dd>{outsideOf}</dd>
          </>
        )}
        {person && shown && (
          <>
            <dt>{t("profile.presence")}</dt>
            <dd>
              {shown.presence !== "offline"
                ? t(`presence.${shown.presence}`)
                : seen
                  ? `${t("presence.offline")} · ${seen}`
                  : t("profile.offline")}
            </dd>
          </>
        )}
        {localTime && (
          <>
            <dt>{t("profile.localTime")}</dt>
            <dd className="tabular">
              {timezone
                ? t("profile.timeIn", { time: localTime, zone: timezoneName(timezone, i18n.language) })
                : localTime}
            </dd>
          </>
        )}
        {joinedAt && (
          <>
            <dt>{t("profile.memberSince")}</dt>
            <dd>{formatMonthYear(i18n.language, joinedAt)}</dd>
          </>
        )}
      </dl>
      {userId !== me.user.id && (
        <MessageBox target={{ userId }} label={t("profile.messageTo", { name })} onSent={onDone} />
      )}
    </CardShell>
  );
}

function AgentCard({ agentId, onDone }: { agentId: string; onDone: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.anyAgent(agentId);
  if (!agent) return <p className="small muted mcard__unknown">{t("channel.unknownAgent")}</p>;
  // No longer in the team (archived or deleted): who it was, nothing to do with it.
  if (agent.former) {
    return (
      <CardShell
        agent
        sky={<ProfileSky color={colorOf(agent)} />}
        face={<AgentAvatar agentId={agent.id} size="lg" name={agent.name} />}
      >
        <div className="list-col mcard__names">
          <span className="profile-card__name">{agent.name}</span>
          <span className="small muted">{t("profile.former")}</span>
        </div>
      </CardShell>
    );
  }
  if (isRightHand(agent)) return <RightHandCardBody agent={agent} onDone={onDone} />;
  return <AgentCardBody agent={agent} onDone={onDone} />;
}

/** The agent's own email address, while it takes email. */
function EmailFact({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const copy = useCopy();
  if (agent.email?.state !== "on") return null;
  const { address } = agent.email;
  return (
    <>
      <dt>{t("agentPage.tabs.email")}</dt>
      <dd className="profile-card__email">
        <span>{address}</span>
        <span className="profile-card__copy">
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="copy"
            aria-label={t("agentEmail.copy")}
            title={t("agentEmail.copy")}
            onClick={() => void copy(address, t("agentEmail.copied"))}
          />
        </span>
      </dd>
    </>
  );
}

/**
 * The team's right hand (ADR 0137): who it is ("seu braço direito", its one role name everywhere), how it works (acts
 * with your permissions, talks only with you in your DM, replies in channels when called), what thinks for it, then
 * Mensagem, and Configurar for who manages agents.
 */
function RightHandCardBody({ agent, onDone }: { agent: Agent; onDone: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const models = useModels();
  const maker = autoMakerOf(useAiStatus(org.id).data, agent.id);
  const navigate = useNavigate();
  const model = apiModelName(t, agent.model, models.data?.models.find((m) => m.id === agent.model)?.label, maker);
  const thinks = brainLine(t, agent.brain, model, { agents: dir.agents });
  const mark = thinks.mark ?? maker;
  const go = (to: () => Promise<void>) => {
    onDone();
    void to();
  };
  return (
    <CardShell
      agent
      sky={<ProfileSky color={colorOf(agent)} />}
      face={
        <OpensAgent agentId={agent.id} onOpen={onDone}>
          <AgentAvatar agentId={agent.id} size="lg" name={agent.name} />
        </OpensAgent>
      }
    >
      <div className="list-col mcard__names">
        <span className="profile-card__name">{agent.name}</span>
        <span className="small muted">{[`@${agent.handle}`, t("rightHand.label")].join(" · ")}</span>
        {tellsNameStory(agent) && <span className="small muted">{t("rightHand.profile.nameStory")}</span>}
      </div>
      <section className="mcard__section" aria-label={t("rightHand.profile.how")}>
        <span className="mcard__label">{t("rightHand.profile.how")}</span>
        <RightHandFacts />
      </section>
      <dl className="profile-card__facts">
        <dt>{t("rightHand.profile.model")}</dt>
        <dd>
          <span className="profile-card__brain ac-iconline">
            {mark && <ProviderLogo id={mark} size="xs" />}
            {thinks.text || shortModel(model)}
          </span>
        </dd>
        <EmailFact agent={agent} />
      </dl>
      <div className="profile-card__actions profile-card__actions--split">
        <Button
          variant="primary"
          icon="message"
          onClick={() =>
            go(() => navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: agent.id } }))
          }
        >
          {t("rightHand.profile.message")}
        </Button>
        {can(org, "manage_agents") && (
          <Button
            icon="cog"
            onClick={() =>
              go(() => navigate({ to: "/org/$orgId/agents/$agentId", params: { orgId: org.id, agentId: agent.id } }))
            }
          >
            {t("rightHand.profile.configure")}
          </Button>
        )}
      </div>
    </CardShell>
  );
}

function AgentCardBody({ agent, onDone }: { agent: Agent; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const roles = useRoles(org.id).data?.roles ?? [];
  const channels = useChannels(org.id).data;
  const agentEntries = useAgentMenu();
  const openComputer = useOpenComputer();
  const opensComputer = useOpensComputer(agent);
  const myRoleIds = dir.rolesOf(me.user.id);
  const seesSpend = can(org, "view_usage") || ownsAgentAs(agent, me.user.id, myRoleIds);
  const details = seesDetails(agent);
  const g = agentGrammar(agent.name);
  // A person, or the role that answers for it (ADR 0085, addendum of 2026-11-21).
  const owner = dir.ownerName(agent);
  const ownerRole = agent.ownerRoleId ? dir.roleName(agent.ownerRoleId) : undefined;
  // Its presence from its work and its line (ADR 0084): its own words or what it is doing now, and where.
  const shown = useAgentPresence(agent.id);
  // Background work's line counts its minutes, as its card does.
  useNow(shown?.line?.kind === "work" && 30_000);
  const line = agentLine(t, shown?.line ?? null, i18n.language);
  const workingIn = useStreams((s) => agentWorkingIn(s, agent.id));
  const busy = workingIn !== null;
  const here = workingIn ? channels?.find((c) => c.id === workingIn)?.name : undefined;
  const openConversation = useOpenConversation();
  const workPlace = shown?.work?.channelId ? { ...shown.work, channelId: shown.work.channelId } : null;
  const lines = audienceLines(agent, roles, dir.members);
  const why =
    shown &&
    agentWhy(
      t,
      shown,
      {
        agentName: (id) => dir.agentById.get(id)?.name,
        channelName: (id) => channels?.find((c) => c.id === id)?.name,
      },
      i18n.language,
    );
  const toComputer = opensComputer
    ? () => {
        onDone();
        openComputer(agent.id);
      }
    : undefined;
  return (
    <CardShell
      agent
      sky={<ProfileSky color={colorOf(agent)} busy={busy} />}
      // At work here or anywhere, in its aura (ADR 0084 §26): its "working" badge steps aside for it.
      face={
        <OpensAgent agentId={agent.id} onOpen={onDone}>
          <AgentAvatar
            agentId={agent.id}
            size="lg"
            name={agent.name}
            running={busy || shown?.presence === "working"}
            presence={shown?.presence ?? null}
            presenceLabel={shown ? agentFaceWord(t, shown.presence) : undefined}
            asleep={isOutOfOffice(shown?.line)}
          />
        </OpensAgent>
      }
      act={
        toComputer && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="computer"
            className="mcard__act"
            aria-label={t("agentComputer.openOf", g)}
            title={t("agentComputer.openOf", g)}
            onClick={toComputer}
          />
        )
      }
      more={agentEntries(agent, [], toComputer)}
      onDone={onDone}
    >
      <div className="list-col mcard__names">
        <span className="profile-card__name">{agent.name}</span>
        <span className="small muted">
          {[
            agent.handle ? `@${agent.handle}` : null,
            agent.role ? t("issues.agentRole", { role: agent.role }) : t("profile.agent"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      <NoAiChip agentId={agent.id} />
      {line && shown?.line && (
        <div className={line.icon ? "profile-card__status ac-iconline" : "profile-card__status"}>
          <span className="profile-card__status-emoji" aria-hidden="true">
            {line.icon && <Icon name={line.icon} size={16} />}
          </span>
          <span>
            {line.text}
            <small>
              {here
                ? t("profile.nowIn", { channel: here })
                : shown.line.by === "self"
                  ? t("presence.bySelf", { name: agent.name })
                  : shown.work?.private
                    ? t("presence.byPrivate")
                    : t("presence.byAuto")}
            </small>
            {/* Out of office with conversations waiting (ADR 0118): what it picks up when it is back, in order. */}
            {isOutOfOffice(shown.line) && shown.line.count ? <SeeUsageQueue agentId={agent.id} /> : null}
            {/* Where it works, when the reader reads that conversation: the thread or the message it works from. */}
            {workPlace && (
              <TextAction
                onClick={() => {
                  onDone();
                  openConversation(workPlace);
                }}
              >
                {t("presence.openWork")}
              </TextAction>
            )}
          </span>
        </div>
      )}
      <InCallNote kind="agent" id={agent.id} />
      {details && (
        <section className="mcard__section" aria-label={t("profile.audience")}>
          <div className="mcard__label-row">
            <span className="mcard__label">{t("profile.audience")}</span>
            {canEditAudience(org, agent, me.user.id, myRoleIds) && <AudienceEdit agent={agent} />}
          </div>
          <ul className="mcard__who">
            {lines.map((l) =>
              l.kind === "person" ? (
                <li key={`p-${l.person.userId}`}>
                  <Avatar size="xs" name={l.person.name} imageUrl={l.person.avatarUrl ?? l.person.image} />
                  {l.person.name}
                </li>
              ) : l.kind === "role" ? (
                <li key={`r-${l.role.id}`}>
                  <RoleMark color={l.role.color} icon={l.role.icon} size={18} />
                  {l.role.name}
                </li>
              ) : (
                <li key="everyone">
                  {l.role && <RoleMark color={l.role.color} icon={l.role.icon} size={18} />}
                  {t("audience.summary.everyone")}
                </li>
              ),
            )}
          </ul>
          {owner && modeOf(agent) === "people" && (
            <span className="small muted">
              {ownerRole
                ? t("audience.ownerRoleAlways", { role: ownerRole })
                : t("audience.ownerAlways", { name: owner })}
            </span>
          )}
        </section>
      )}
      {/* Its face's dot and its line already say where it stands: the fact only for a why worth saying (no AI,
          paused, whom it helps). */}
      <dl className="profile-card__facts">
        {why && (
          <>
            <dt>{t("profile.presence")}</dt>
            <dd>{why}</dd>
          </>
        )}
        <dt>{t("profile.owner")}</dt>
        <dd>{owner ?? t("profile.noOwner")}</dd>
        <EmailFact agent={agent} />
      </dl>
      {details && (
        <Disclosure summary={t("common.details")} className="profile-card__more">
          <dl className="profile-card__facts">
            <dt>{t("profile.model")}</dt>
            <dd>
              <ModelPickerButton agent={agent} size="row" className="profile-card__brain" />
            </dd>
          </dl>
          {seesSpend && <Spend agent={agent} locale={i18n.language} />}
        </Disclosure>
      )}
      {canTalk(agent) && !writesDm(org, agent) ? (
        <NoDmNote agent={agent} />
      ) : planKeepsOut(agent) ? (
        <PlanOwnerOnlyNote agent={agent} />
      ) : canTalk(agent) ? (
        <MessageBox target={{ agentId: agent.id }} label={t("home.ask.label", g)} onSent={onDone} />
      ) : (
        <>
          <p className="small muted">{audienceNotice(t, agent, (id) => dir.memberById.get(id)?.name, dir.roleName)}</p>
          <div className="profile-card__actions">
            {audienceWithMe(org, agent, me.user.id, myRoleIds) ? (
              <LetMeTalkButton agent={agent} />
            ) : (
              <AskAccessButton agent={agent} />
            )}
          </div>
        </>
      )}
    </CardShell>
  );
}

/**
 * "Editar" beside "Quem pode falar": the agent Settings tab's choice (roles and people), saved the same way.
 */
function AudienceEdit({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const update = useUpdateAgent(org.id, agent.id);
  const asks = useWidenAsk(agent);
  const g = agentGrammar(agent.name);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<AgentAudience>(() => audienceOf(agent));
  const valid = audienceValid(draft, agent.ownerUserId ?? agent.ownerRoleId);
  return (
    <>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) return;
          setDraft(audienceOf(agent));
        }}
        side="right"
        align="start"
        label={t("audience.title", g)}
        className="mcard-audience"
        trigger={
          <button type="button" className="mcard__edit">
            {t("profile.audienceEdit")}
          </button>
        }
      >
        <span className="mcard-audience__title">{t("audience.title", g)}</span>
        <Locked when={update.isPending}>
          <AudienceChoice
            value={draft}
            onChange={setDraft}
            ownerUserId={agent.ownerUserId}
            ownerRoleId={agent.ownerRoleId}
            agentName={agent.name}
            agent={agent}
            idPrefix={`mcard-audience-${agent.id}`}
            onPlan={engineOfBrain(agent.brain?.kind) !== "agent"}
          />
        </Locked>
        {!valid && (
          <span className="small mcard-audience__err" role="alert">
            {draft.mode === "owner" ? t("audience.modeText.noOwner") : t("audience.pickSomeone")}
          </span>
        )}
        <div className="mcard-audience__acts">
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!valid}
            loading={update.isPending}
            onClick={async () => {
              if (!(await asks.ask(draft)([]))) return;
              update.mutate(
                { audience: audiencePatch(draft) },
                { onSuccess: () => setOpen(false), onError: (e) => toast.show(errorText(t, e), "error") },
              );
            }}
          >
            {t("common.save")}
          </Button>
        </div>
      </Popover>
      {asks.dialog}
    </>
  );
}

/**
 * What follows an agent's face word on its card (ADR 0084 addendum): whom it helps or where it works ("ajudando a
 * Ada"), what it waits on you for ("sua aprovação"), why it is out or paused; free, only a return it set ("retorno às
 * 00:32").
 */
function agentWhy(t: TFunction, shown: AgentShown, names: WorkPlaceNames, locale: string): string | null {
  const key = agentWhyKey(shown.presence, shown.noAi);
  if (key) return t(`presence.agentWhy.${key}`);
  if ((shown.presence === "online" || shown.presence === "away") && shown.work?.state !== "later") return null;
  return workDetail(t, shown.work, names, locale);
}

function Spend({ agent, locale }: { agent: Agent; locale: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const detail = useAgentDetail(org.id, agent.id);
  if (!detail.data) return null;
  // A percentage of its budget, never money (owners who aren't admins see this too); on a plan, its limits first
  // and the budget only once it spent through the API (ADR 0063 §5).
  const used = detail.data.budgetUsedPercent;
  const shown = usageShown(agent.brain, used);
  if (!shown.plan && !shown.budget) return null;
  return (
    <div className="stack-4" style={{ gap: 4 }}>
      {shown.plan && (
        <PlanMeter compact usage={shown.plan.usage} text={planMeterText(t, locale)} label={shown.plan.account} />
      )}
      {shown.budget && (
        <span className="small">{t("profile.budgetUsed", { percent: formatPercent(locale, used) })}</span>
      )}
      {shown.budget && !shown.plan && <Meter value={Math.min(100, used)} max={100} label={t("profile.spendLabel")} />}
    </div>
  );
}
