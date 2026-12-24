import type { Agent, Channel, Member } from "@agenteschat/client";
import { agentStateIn, useChannelName, useRoles } from "@agenteschat/client";
import { WORK_TICK_MS, workForConversation, workLine } from "@agenteschat/client/lib/agent-work";
import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { relativeTime } from "@agenteschat/client/lib/format";
import { memberGroups } from "@agenteschat/client/lib/member-groups";
import {
  agentFaceWord,
  agentMemberLine,
  agentStatusShort,
  agentWhyKey,
  isOutOfOffice,
} from "@agenteschat/client/lib/presence";
import {
  Avatar,
  Button,
  CloseButton,
  cx,
  GroupHeading,
  Icon,
  matchesWords,
  OPEN_LAYER,
  RoleMark,
  SearchField,
} from "@agenteschat/ui";
import { type KeyboardEvent, memo, type TouchEvent, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { InCallLine, useInCallLine } from "@/calls/presence";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentWorkLine } from "@/components/AgentWorkLine";
import { ChannelPinsButton } from "@/components/ChannelPins";
import { ChannelPinsSection, ChannelThreadsSection, useChannelSideRead } from "@/components/ChannelSideSections";
import { arrivalProps } from "@/components/lodi-cursor/arrivals";
import { useRowsDrawIn } from "@/components/lodi-cursor/runner";
import { useNow } from "@/components/missions/MissionBits";
import { useOrg } from "@/components/org-context";
import { StatusLine } from "@/components/Presence";
import { ProfileTrigger } from "@/components/ProfileCard";
import { unshownRow } from "@/components/Sidebar";
import { RecentFiles, SideHead, SideSection, useRecentFiles } from "@/components/SideColumn";
import { ChannelThreadsButton } from "@/components/threads/ThreadLines";
import { useArrived } from "@/hooks/useArrived";
import { useDirectory } from "@/hooks/useDirectory";
import { useModalSheet } from "@/hooks/useModalSheet";
import {
  agentLine,
  personLine,
  presenceLine,
  useAgentOff,
  useAgentPresence,
  useAgentsWorking,
  usePersonPresence,
  usePresences,
  usePresencesLoaded,
} from "@/hooks/usePresence";
import { useStreams } from "@/realtime/context";
import "./members.css";

/** Offline rows drawn before "Mostrar mais". */
const OFFLINE_CAP = 100;
/** Swipes shorter than this (px) don't close the sheet. */
const SWIPE = 48;

interface Lists {
  channelId: string;
  people: Member[];
  agents: Agent[];
  /** Who manages the channel: "Adicionar pessoa ou agente" at the bottom, the channel details' add flow. */
  onAdd?: () => void;
  /** Its members still loading: laid out but unseen, so the rows never push "Adicionar" down as they come. */
  pending?: boolean;
}

/**
 * The channel's right column, everything about it the header no longer holds: its threads and pins (for a member), its
 * recent files, then its members (each a section that folds), grouped by the owner, hoisted roles, agents, online,
 * offline. The sections wait unseen for every read above the members, so one coming in never pushes another down, and
 * the groups wait for their own. `onClose`: its header's ×.
 */
export function MembersColumn({
  channel,
  isMember,
  pending,
  onClose,
  ...lists
}: Omit<Lists, "channelId"> & { channel: Channel; isMember: boolean; onClose?: () => void }) {
  const { t } = useTranslation();
  const files = useRecentFiles(channel.id);
  const side = useChannelSideRead(channel.id, isMember);
  const above = files.pending || side.pending;
  const waiting = Boolean(pending) || above;
  return (
    <aside className="members-side" aria-label={t("members.column.label", { channel: channel.name })}>
      <SideHead onClose={onClose} />
      <div className="side-col__scroll" data-pending={above || undefined}>
        <ChannelThreadsSection channelId={channel.id} read={side} />
        <ChannelPinsSection read={side} />
        <RecentFiles channelId={channel.id} files={files} />
        {/* Unseen with its count until the files are in too, so their section never pushes it down. */}
        <SideSection
          id="members"
          title={t("members.title")}
          count={lists.people.length + lists.agents.length}
          className={waiting ? "members-side__sec is-waiting" : "members-side__sec"}
        >
          <MembersList channelId={channel.id} pending={waiting} {...lists} />
        </SideSection>
      </div>
    </aside>
  );
}

/**
 * On a phone, the members slide in from the right over the channel, with the threads and the pins in its head (the
 * column's sections on a wider screen) and a field that finds people and agents by name or handle.
 */
export function MembersSheet({
  channel,
  isMember,
  onClose,
  ...lists
}: Omit<Lists, "channelId"> & { channel: Channel; isMember: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [find, setFind] = useState("");
  const touch = useRef<number | null>(null);
  const sheet = useRef<HTMLElement>(null);
  useModalSheet(sheet, ".members-sheet__scrim");
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const over = document.querySelectorAll(OPEN_LAYER);
      if (Array.from(over).some((el) => el !== sheet.current)) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const q = find.trim();
  const matches = (name: string, handle: string) => !q || matchesWords(`${name} ${handle}`, q);
  return (
    <>
      <button
        type="button"
        className="members-sheet__scrim"
        tabIndex={-1}
        aria-label={t("common.close")}
        onClick={onClose}
      />
      <aside
        ref={sheet}
        className="members-sheet"
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-label={t("members.column.label", { channel: channel.name })}
        onTouchStart={(e: TouchEvent) => {
          touch.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e: TouchEvent) => {
          const from = touch.current;
          touch.current = null;
          const to = e.changedTouches[0]?.clientX;
          if (from !== null && to !== undefined && to - from > SWIPE) onClose();
        }}
      >
        <header className="members-sheet__head">
          <div className="ac-actline members-sheet__line">
            <span className="members-sheet__title">
              <Icon name={channel.visibility === "private" ? "lock" : "channel"} size={18} />
              <span>{channel.name}</span>
            </span>
            <span className="members-sheet__acts">
              {isMember && <ChannelThreadsButton channelId={channel.id} channelName={channel.name} sheet />}
              {isMember && <ChannelPinsButton channelId={channel.id} channelName={channel.name} sheet />}
            </span>
          </div>
          <CloseButton onClick={onClose} />
        </header>
        <div className="members-sheet__find">
          <SearchField
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onClear={() => setFind("")}
            clearLabel={t("searchPage.header.clear")}
            placeholder={t("members.column.find")}
            aria-label={t("members.column.find")}
          />
        </div>
        <div className="members-sheet__list">
          <MembersList
            channelId={channel.id}
            people={lists.people.filter((m) => matches(m.name, m.handle))}
            agents={lists.agents.filter((a) => matches(a.name, a.handle))}
            {...(lists.onAdd ? { onAdd: lists.onAdd } : {})}
          />
        </div>
      </aside>
    </>
  );
}

// The right hand (ADR 0137) is in no channel and isn't listed as a member: an @mention reaches it anywhere.
function MembersList({ channelId, people, agents, onAdd, pending }: Lists) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const presences = usePresences();
  const rolesRead = useRoles(org.id);
  const roles = rolesRead.data?.roles ?? [];
  // Who is online and the hoisted roles group the rows: until both are in, the column waits unseen.
  const presencesLoaded = usePresencesLoaded();
  const waiting = pending || !presencesLoaded || rolesRead.isPending;
  const busyKey = useStreams((s) =>
    agents
      .filter((a) => agentStateIn(s, a.id) !== "idle")
      .map((a) => a.id)
      .join(" "),
  );
  const [allOffline, setAllOffline] = useState(false);
  // At work: a run this tab hears here, or its work anywhere (work handed off in two agents' DM too).
  const atWork = useAgentsWorking();
  const heard = new Set(busyKey.split(" "));
  const busy = new Set([...heard, ...atWork]);
  const off = useAgentOff();
  // Someone joining while the column shows: their row opens its room and draws itself in (an agent's face bursts).
  const arrived = useArrived(
    [...people.map((p) => p.userId), ...agents.map((a) => a.id)],
    people.length + agents.length > 0,
    channelId,
  );
  const list = useRef<HTMLDivElement>(null);
  useRowsDrawIn(list);
  const groups = memberGroups({
    people,
    agents,
    roles,
    presenceOf: (id) => presences.get(id),
    busy: (id) => busy.has(id),
    agentOff: (id) => off(id, heard.has(id)),
  });
  // ↑/↓ move between the rows (each row is a button).
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".members-side__row")];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
    e.preventDefault();
  };
  const name = (key: string) =>
    key === "owner"
      ? t("roles.owner")
      : key === "agents"
        ? t("channel.membersAgents")
        : t(key === "online" ? "presence.online" : "presence.offline");
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between the row buttons
    <div ref={list} className="members-side__groups" data-pending={waiting || undefined} onKeyDown={onKey}>
      {groups.map((g) => {
        const label = g.role?.name ?? name(g.key);
        // ponytail: every row is in the DOM (offline capped at 100); virtualize if a channel reaches thousands.
        const rows = g.key === "offline" && !allOffline ? g.rows.slice(0, OFFLINE_CAP) : g.rows;
        return (
          <section
            key={g.key}
            // A state, so an attribute and not a class: the layout check samples screens by their classes.
            className="members-side__group"
            data-off={g.key === "offline" || undefined}
            aria-label={label}
          >
            <GroupHeading
              level={3}
              className="members-side__head"
              title={
                <>
                  {g.key === "owner" && <RoleMark color="violet" icon="audienceOwner" size={16} />}
                  {g.role && <RoleMark color={g.role.color} icon={g.role.icon} size={16} />}
                  {label}
                </>
              }
              count={g.rows.length}
            />
            {/* A row that fails to draw is one quiet row: the rest of the list and the channel stay. */}
            {rows.map((r) =>
              r.kind === "person" ? (
                <ErrorBoundary key={r.person.userId} resetKey={r.person} fallback={unshownRow}>
                  <PersonRow
                    member={r.person}
                    you={r.person.userId === me.user.id}
                    crowned={g.key !== "owner"}
                    channelId={channelId}
                    arrival={arrivalProps(arrived, r.person.userId)}
                  />
                </ErrorBoundary>
              ) : (
                <ErrorBoundary key={r.agent.id} resetKey={r.agent} fallback={unshownRow}>
                  <AgentRow
                    agent={r.agent}
                    channelId={channelId}
                    busy={busy.has(r.agent.id)}
                    arrival={arrivalProps(arrived, r.agent.id)}
                  />
                </ErrorBoundary>
              ),
            )}
            {rows.length < g.rows.length && (
              <Button size="sm" variant="ghost" className="members-side__more" onClick={() => setAllOffline(true)}>
                {t("members.column.more", { count: g.rows.length - rows.length })}
              </Button>
            )}
          </section>
        );
      })}
      {onAdd && (
        <button type="button" className="members-side__add" onClick={onAdd}>
          <span className="member-row__plus" aria-hidden="true">
            <Icon name="plus" />
          </span>
          {t("channelMembers.addRow")}
        </button>
      )}
    </div>
  );
}

/**
 * A person: their face with the badge, the crown on an owner outside the owner's group (`crowned`; in it, its heading
 * says so), and their line, or how they appear when they wrote none (`presenceLine`: "Disponível", "Ausente"…).
 */
const PersonRow = memo(function PersonRow({
  member: m,
  you,
  crowned,
  channelId,
  arrival,
}: {
  member: Member;
  you: boolean;
  crowned: boolean;
  channelId: string;
  /** Its marks while it lands (`arrivalProps`). */
  arrival?: ReturnType<typeof arrivalProps>;
}) {
  const { t, i18n } = useTranslation();
  const shown = usePersonPresence(m.userId);
  // Yourself hidden: your badge says so, and the row reads offline as everyone else sees it.
  const presence = shown?.presence ?? "offline";
  const looks = presence === "hidden" ? "offline" : presence;
  const line = shown?.status ? personLine(shown.status) : null;
  const word = t(`presence.${presence}`);
  const seen = looks === "offline" ? shown?.person.lastSeenAt : null;
  const owner = t("members.column.ownerTitle");
  const inCall = useInCallLine("person", m.userId, channelId);
  const shows = useId();
  return (
    <ProfileTrigger
      actor={{ type: "person", id: m.userId }}
      label={t("profile.of", { name: m.name })}
      describedBy={shows}
      className="members-side__row"
      side="left"
    >
      <span
        id={shows}
        className="members-side__inner"
        {...arrival}
        data-presence={looks}
        title={seen ? `${word} · ${t("presence.seen", { when: relativeTime(t, i18n.language, seen) })}` : undefined}
      >
        <Avatar size="sm" name={m.name} imageUrl={m.avatarUrl ?? m.image} presence={presence} presenceLabel={word} />
        <span className="members-side__text">
          <span className="members-side__name ac-captop">
            <span className="members-side__label">{m.name}</span>
            {m.role === "owner" && crowned && (
              <span className="members-side__crown" role="img" aria-label={owner} title={owner}>
                <Icon name="crown" size={14} />
              </span>
            )}
            {you && <span className="members-side__you">{t("channel.you")}</span>}
          </span>
          {inCall ? (
            <InCallLine text={inCall} className="members-side__line" />
          ) : line ? (
            <StatusLine emoji={line.emoji} text={line.text} className="members-side__line" />
          ) : (
            <span className="members-side__line">{presenceLine(t, presence)}</span>
          )}
        </span>
      </span>
    </ProfileTrigger>
  );
});

/**
 * An agent: its face, what it is doing (its work first: for whom or where, "aqui" for this conversation, what it waits
 * on, how long; then its line, its role, its presence), the orbit and the trail while it works, anywhere.
 */
const AgentRow = memo(function AgentRow({
  agent,
  channelId,
  busy,
  arrival,
}: {
  agent: Agent;
  channelId: string;
  busy: boolean;
  /** Its marks while it lands (`arrivalProps`). */
  arrival?: ReturnType<typeof arrivalProps>;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const state = useStreams((s) => agentStateIn(s, agent.id, channelId));
  const shown = useAgentPresence(agent.id);
  const work = workForConversation(shown?.work, channelId);
  // The name of where it works alone: the whole list moves with every message's unread count.
  const workChannel = useChannelName(org.id, work?.channelId);
  // Background work's line counts its minutes too.
  const clock = useNow(work !== null || shown?.line?.kind === "work", WORK_TICK_MS);
  const now = workLine(
    t,
    i18n.language,
    work,
    {
      agentName: (id) => dir.agentById.get(id)?.name,
      channelName: () => workChannel,
      here: channelId,
    },
    clock,
  );
  const word = shown ? agentFaceWord(t, shown.presence) : null;
  // One short line here; the whole one in the row's title and on its profile card.
  const line = shown?.line ? agentStatusShort(t, shown.line, i18n.language) : null;
  const full = agentLine(t, shown?.line ?? null, i18n.language)?.text;
  const under = agentMemberLine(now, line, shown ? agentWhyKey(shown.presence, shown.noAi) : null);
  // In a call, that is what it does: the line says it over its work and its own words.
  const inCall = useInCallLine("agent", agent.id, channelId);
  // Its work in words, where it is included ("Working · here · 3 min"): the line under the name only says the status.
  const workWords = now ? [now.text, now.place, now.time].filter(Boolean).join(" · ") : null;
  // What it does here now (a run this tab hears), else its work's words: the aura's label and the row's title.
  const doing =
    state !== "idle"
      ? t(`channel.agentState.${state}`)
      : work?.state === "working"
        ? workWords || agentFaceWord(t, "working")
        : null;
  // What it does, whole: the row's title. Its line under the name, cut short, says this, so the tip says it once.
  const says = inCall ?? doing ?? workWords ?? full ?? word ?? undefined;
  // Under the name, one line of one height: `agentMemberLine`, else its role (the agent's fixed label), else its
  // presence. Working, its face wears its aura, so the row never jumps; the aura says it, so its "working" badge goes.
  const atWork = doing !== null || shown?.presence === "working";
  const face = (
    <AgentAvatar
      agentId={agent.id}
      channelId={channelId}
      size="sm"
      name={agent.name}
      running={atWork}
      presence={atWork && shown?.presence === "working" ? null : (shown?.presence ?? null)}
      presenceLabel={word ?? undefined}
      asleep={isOutOfOffice(shown?.line)}
    />
  );
  const shows = useId();
  return (
    <ProfileTrigger
      actor={{ type: "agent", id: agent.id }}
      label={t("profile.of", { name: agent.name })}
      describedBy={shows}
      className="members-side__row"
      side="left"
    >
      <span
        id={shows}
        className="members-side__inner"
        {...arrival}
        data-arriving-agent={arrival && "data-arriving" in arrival ? agent.id : undefined}
        data-presence={shown?.presence}
        data-busy={busy || undefined}
        title={[says, agent.role].filter(Boolean).join(" · ") || undefined}
      >
        {face}
        <span className="members-side__text">
          <span
            className={cx(
              "members-side__name",
              Boolean(inCall || under?.work || under?.line || under?.why || agent.role || word) && "ac-captop",
            )}
          >
            <span className="members-side__label">{agent.name}</span>
          </span>
          {/* What it does, for screen readers, after its name (the aura before it says it to the eye). */}
          {atWork && (doing ?? word) && <span className="ac-visually-hidden">{doing ?? word}</span>}
          {inCall ? (
            <InCallLine text={inCall} className="members-side__line" />
          ) : under?.work ? (
            <AgentWorkLine line={under.work} className="members-side__line" whole={says} />
          ) : under?.line ? (
            <StatusLine {...under.line} className="members-side__line" whole={says} />
          ) : under?.why ? (
            <span className="members-side__line">{t(`presence.agentWhy.${under.why}`)}</span>
          ) : agent.role ? (
            <span className="members-side__line">{agent.role}</span>
          ) : (
            word && <span className="members-side__line">{word}</span>
          )}
        </span>
      </span>
    </ProfileTrigger>
  );
});
