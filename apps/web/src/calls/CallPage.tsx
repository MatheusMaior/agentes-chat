import { useChannels } from "@agenteschat/client";
import type { AgentTab } from "@agenteschat/client/lib/agent-edit";
import { raisedHands } from "@agenteschat/client/lib/call-grid";
import { isAtWork } from "@agenteschat/client/lib/call-room";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  CloseButton,
  GroupHeading,
  HandChip,
  Icon,
  type IconName,
  MoreMenu,
  PixelSpinner,
  ScrollArea,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { AgentPanel } from "@/components/AgentPanel";
import { AgentPanelContext, type AgentPanelOpener, AgentPanelShownContext } from "@/components/agent-panel-context";
import { MenuEntries } from "@/components/DesktopMenus";
import { NavToggle } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { type GripDock, PanelGrip } from "@/components/PanelGrip";
import { ProfileTrigger } from "@/components/ProfileCard";
import { useDirectory } from "@/hooks/useDirectory";
import { nearerEsc } from "@/hooks/useEscClose";
import { useKeyboardLock } from "@/hooks/useKeyboardLock";
import { queryVisible } from "@/lib/activity-dom";
import { lookOf } from "@/lib/look";
import { usePageTitle } from "@/lib/page-title";
import { STORAGE_KEYS } from "@/lib/storage";
import { ChannelPage } from "@/pages/ChannelPage";
import { useChannelRealtime } from "@/realtime/context";
import { CallAiDetails, useCallAiWords } from "./CallAi";
import { useCallState, useCalls } from "./CallProvider";
import { CallStage, CallTime, useCallSeats, useDriving, useStageMembers } from "./CallStage";
import { CallName, useCallName, useTileMenu } from "./CallTile";
import { ConversationCall } from "./ConversationCall";
import { useConversationName, useIsDm, useIsGuest, useOpenConversation } from "./conversation";
import { askPopOut, popOutKind } from "./pop-out";
import { RecordingBadge } from "./recording";

type Side = "chat" | "people";

/** An agent's page in the column beside the call, over its chat or its people. */
interface Profile {
  agentId: string;
  tab?: AgentTab | undefined;
  item?: string | undefined;
  /** Each opening is a new page, where it was asked to open. */
  round: number;
}

/** A window this wide opens the call with its chat beside it; a narrower one gives the tiles the whole page. */
const SIDE_OPEN = "(min-width: 1024px)";
/** The column beside the call: its narrowest, its widest, and the room the tiles keep however wide it is dragged. */
const SIDE_MIN = 340;
const SIDE_MAX = 720;
const SIDE_STAGE = 420;

/** The column beside the call's tiles, dragged by its left edge (`PanelGrip`), its width the person's. */
const CALL_SIDE_DOCK: GripDock = {
  prop: "--call-side-w",
  key: STORAGE_KEYS.callSideWidth,
  panel: ":scope > .call-page__side",
  min: SIDE_MIN,
  max: (work) => Math.max(SIDE_MIN, Math.min(SIDE_MAX, work.clientWidth - SIDE_STAGE)),
  fallback: () => null,
};

/** One person or agent in the call's people: face, name, their marks, and what can be done to them (the tile's menu). */
function CallPerson({ member, hand = false }: { member: CallMember; hand?: boolean }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const joining = member.waits !== undefined;
  const meId = useOrg().me.user.id;
  const name = useCallName()(member.kind, member.id);
  const mine = member.kind === "person" && member.id === meId;
  const profile = useRef<HTMLSpanElement>(null);
  const menu = useTileMenu(member, name, profile);
  const place = useCallState((s) => raisedHands(s.members).findIndex((m) => m.identity === member.identity) + 1);
  const agent = useDirectory(useOrg().org.id).anyAgent(member.id);
  const aiWords = useCallAiWords();
  return (
    <li className="call-person ac-mediarow">
      <span ref={profile} className="ac-mediarow__face">
        <ProfileTrigger actor={{ type: member.kind, id: member.id }} label={t("profile.of", { name })}>
          <ActorAvatar
            actor={{ type: member.kind, id: member.id }}
            name={name}
            size="sm"
            speaking={member.speaking || member.activity === "speaking"}
          />
        </ProfileTrigger>
      </span>
      <span className="ac-mediarow__head">
        <b>{mine ? t("call.you") : <CallName kind={member.kind} id={member.id} />}</b>
        {member.guest && <span className="ac-mediarow__meta">{t("call.guestMark")}</span>}
        {member.waits ? (
          <span className="ac-mediarow__meta">
            {t(member.waits === "calling" ? "call.ringing" : "call.connecting")}
          </span>
        ) : member.kind === "agent" ? (
          <span className="ac-mediarow__meta">
            {member.ai ? (
              <CallAiDetails agentId={member.id} name={name} ai={member.ai}>
                {(label) => (
                  <Button variant="link" wrap aria-label={label} aria-haspopup="dialog">
                    {member.ai && aiWords(member.ai)}
                  </Button>
                )}
              </CallAiDetails>
            ) : (
              t("call.page.agent")
            )}
          </span>
        ) : null}
      </span>
      <span className="ac-mediarow__end">
        {hand &&
          (mine ? (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="hand"
              aria-pressed
              aria-label={t("call.tile.lowerHand")}
              title={t("call.tile.lowerHand")}
              onClick={calls?.toggleHand}
            />
          ) : (
            <HandChip
              place={place || undefined}
              color={member.kind === "agent" ? lookOf(agent)?.color : undefined}
              label={place ? t("call.tile.handPlace", { name, place }) : t("call.tile.handRaised", { name })}
            />
          ))}
        {(member.reconnecting || isAtWork(member.activity)) && (
          <PixelSpinner size={14} label={t(member.reconnecting ? "call.reconnecting" : "call.chip.thinking")} />
        )}
        {member.kind === "person" && !member.micOn && !joining && (
          <Icon name="micOff" size={16} tone="faint" label={t("call.micOff")} />
        )}
        {menu && (
          <MoreMenu label={t("call.tile.actions", { name })} align="end">
            <MenuEntries entries={() => menu().filter((e) => e.kind !== "header")} />
          </MoreMenu>
        )}
      </span>
    </li>
  );
}

/** Who is in the call: raised hands first, in the order they went up, then everyone, who is still being called last. */
function CallPeople({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { members, joining } = useStageMembers(channelId);
  const hands = raisedHands(members);
  return (
    <ScrollArea className="call-people ac-groups">
      {hands.length > 0 && (
        <section>
          <GroupHeading level={3} title={t("call.page.hands")} count={hands.length} />
          <ul className="call-people__list">
            {hands.map((m) => (
              <CallPerson key={m.identity} member={m} hand />
            ))}
          </ul>
        </section>
      )}
      <section>
        <GroupHeading level={3} title={t("call.page.inCall")} count={members.length} />
        <ul className="call-people__list">
          {[...members, ...joining].map((m) => (
            <CallPerson key={m.identity} member={m} />
          ))}
        </ul>
      </section>
    </ScrollArea>
  );
}

/** The call's page to and from full screen. */
function useFullScreen(el: RefObject<HTMLElement | null>) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(document.fullscreenElement !== null && document.fullscreenElement === el.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [el]);
  const supported = typeof document !== "undefined" && document.fullscreenEnabled === true;
  const toggle = () =>
    void (document.fullscreenElement ? document.exitFullscreen() : el.current?.requestFullscreen())?.catch(() => {});
  return { on, supported, toggle };
}

/** Esc leaves the focus view, unless something nearer takes it (a menu, a dialog, a field with words in it). */
function useEscLeaves(on: boolean, leave: () => void) {
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.fullscreenElement || nearerEsc(e)) return;
      e.preventDefault();
      leave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [on, leave]);
}

/**
 * A conversation's call on a page of its own: the tiles as big as the room allows under the call's header, its chat or
 * its people in the column beside them (over the tiles on a narrow window), or an agent's page asked for from here. Not
 * in this call: Join, how the last one ended or what stopped it, as over the conversation. `focus`: its focus view, the
 * call alone in the app's window (the sidebar stepped aside), apart from the screen's full screen.
 */
export function CallPage({
  channelId,
  focus = false,
  onFocus,
}: {
  channelId: string;
  focus?: boolean;
  onFocus?: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const inCall = useCallState((s) => s.channelId === channelId && (s.callId !== null || s.status === "connecting"));
  const status = useCallState((s) => s.status);
  const problem = useCallState((s) => s.problem);
  const startedAt = useCallState((s) => s.startedAt);
  const count = useStageMembers(channelId).members.length;
  const { ringing } = useCallSeats(channelId);
  // Left, ended or failed to start here: its conversation says so at its top, never a page with nothing on it.
  const left = useCallState(
    (s) =>
      s.channelId === channelId &&
      s.callId === null &&
      s.status !== "connecting" &&
      (s.ended !== null || s.problem !== null),
  );
  const guest = useIsGuest()(channelId);
  // The conversation's live events while in its call, whatever the column beside it shows: a chat opened later
  // knows what its agents are doing now (a step's card), which no later read can tell it.
  useChannelRealtime(org.id, channelId, inCall && !guest);
  const channel = useChannels(org.id).data?.find((c) => c.id === channelId);
  const place = useConversationName()(channelId);
  const dm = useIsDm()(channelId);
  const title = dm ? t("call.withName", { name: place }) : place;
  // The tab reads as the conversation's own does: "#eng", or a DM's "Call with Ada".
  usePageTitle(title ? [dm || guest || isPersonal(org) ? title : `#${title}`] : null);
  const page = useRef<HTMLElement>(null);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const full = useFullScreen(page);
  const driving = useDriving(channelId) !== null;
  // Full screen, Esc goes to the computer they are in control of: held, it leaves full screen.
  useKeyboardLock(full.on && driving);
  const [side, setSide] = useState<Side | null>(() =>
    typeof window !== "undefined" && window.matchMedia?.(SIDE_OPEN).matches ? "chat" : null,
  );
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileClose, setProfileClose] = useState(0);
  const openProfile = useCallback<AgentPanelOpener>((agentId, tab, item) => {
    // Unsaved edits in the page open there: it asks about them first, as beside a conversation.
    if (queryVisible(".call-page__profile [data-dirty]")) return setProfileClose((n) => n + 1);
    // Asked before this page was open: not for it to close.
    setProfileClose(0);
    setProfile((now) => ({ agentId, tab, item, round: (now?.round ?? 0) + 1 }));
  }, []);
  // Over: the profile beside it closes first, asking about what is unsaved in it, then the page goes.
  const beside = profile !== null;
  const openConversation = useOpenConversation();
  const navigate = useNavigate();
  useEffect(() => {
    if (left) setProfileClose((n) => n + 1);
  }, [left]);
  // A guest's has no conversation to go back to: the workspace's home, or this page while it says why they couldn't join.
  const stays = guest && problem !== null;
  useEffect(() => {
    if (!left || beside || stays) return;
    if (guest) void navigate({ to: "/org/$orgId", params: { orgId: org.id }, replace: true });
    else openConversation(channelId, undefined, { replace: true });
  }, [left, beside, stays, guest, channelId, openConversation, navigate, org.id]);
  const markShown = calls?.markShown;
  useEffect(() => markShown?.(channelId), [markShown, channelId]);
  const icon: IconName =
    dm || guest ? "call" : channel?.voice ? "volume" : channel?.visibility === "private" ? "lock" : "channel";
  /** The page over the column closes first, asking about what is unsaved in it. */
  const show = (to: Side) => {
    setSide(to);
    setProfileClose((n) => n + 1);
  };
  const toggle = (to: Side) => (side === to && !profile ? setSide(null) : show(to));
  const leaveFocus = useCallback(() => onFocus?.(false), [onFocus]);
  useEscLeaves(focus && inCall, leaveFocus);
  // Its focus view opened while not in the call (a reload, a restored or shared address) would have no way out: the
  // sidebar, the menu button and the focus button are all gone until Join.
  useEffect(() => {
    if (focus && !inCall && !left) leaveFocus();
  }, [focus, inCall, left, leaveFocus]);
  const pops = inCall && popOutKind() !== null;
  const view = (
    <main ref={page} className="shell__main shell__main--chat call-page" aria-label={title}>
      <header className="channel__header">
        {!focus && <NavToggle />}
        <div className="ac-actline channel__line">
          <div className="channel__head-text">
            <h1 className="channel__title">
              {/* Its mark with its name: before the name loads, a mark alone would stand beside the call's facts. */}
              {title && (
                <span className="call-page__title">
                  <Icon name={icon} className="channel__title-hash" />
                  <span>{title}</span>
                </span>
              )}
            </h1>
            {inCall && (
              <span className="call-page__facts">
                {status === "connected" ? (
                  <CallTime channelId={channelId} since={startedAt} />
                ) : (
                  <span className="call-clock" role="status">
                    {status === "reconnecting" ? t("call.reconnecting") : t("call.connecting")}
                  </span>
                )}
                {count > 0 && !ringing && <span>{t("call.people", { count })}</span>}
                <RecordingBadge channelId={channelId} size="sm" />
              </span>
            )}
          </div>
          {inCall && (
            <div className="channel__acts">
              {pops && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="external"
                  className="channel__icon"
                  aria-label={t("call.popOut")}
                  title={t("call.popOut")}
                  onClick={askPopOut}
                />
              )}
              {onFocus && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="sidebar"
                  className="channel__icon"
                  aria-pressed={focus}
                  aria-label={t("call.page.focus")}
                  title={t("call.page.focus")}
                  onClick={() => onFocus(!focus)}
                />
              )}
              {full.supported && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon={full.on ? "fullscreenExit" : "fullscreen"}
                  className="channel__icon"
                  aria-pressed={full.on}
                  aria-label={t("call.page.fullScreen")}
                  title={t("call.page.fullScreen")}
                  onClick={full.toggle}
                />
              )}
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="members"
                className="channel__icon"
                aria-pressed={side === "people" && !profile}
                aria-label={t("call.page.people")}
                title={t("call.page.people")}
                onClick={() => toggle("people")}
              />
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="message"
                className="channel__icon"
                aria-pressed={side === "chat" && !profile}
                aria-label={t("call.page.chat")}
                title={t("call.page.chat")}
                onClick={() => toggle("chat")}
              />
            </div>
          )}
        </div>
      </header>
      <div ref={setBody} className="call-page__body">
        {inCall ? (
          <CallStage channelId={channelId} onMore={() => show("people")} />
        ) : left && !beside && !stays ? null : (
          <div className="call-page__join">
            <ConversationCall channelId={channelId} voice />
          </div>
        )}
        {(beside || (inCall && side)) && (
          <aside className="call-page__side" aria-label={t("call.page.beside")}>
            {profile ? (
              <AgentPanel
                key={profile.round}
                agentId={profile.agentId}
                tab={profile.tab}
                item={profile.item}
                closeRequest={profileClose}
                onTab={(tab) => setProfile((now) => now && { ...now, tab })}
                onClose={() => setProfile(null)}
                frame={(page, close) => (
                  <>
                    <header className="call-page__side-head">
                      <h2 className="call-page__side-title">{t("profile.cardLabel")}</h2>
                      <CloseButton onClick={close} />
                    </header>
                    <div className="call-page__profile">{page}</div>
                  </>
                )}
              />
            ) : (
              <>
                {/* Which column it is, by name: the header's Chat and People buttons switch it. */}
                <header className="call-page__side-head">
                  <h2 className="call-page__side-title">
                    {side === "chat" ? t("call.page.chat") : t("call.page.people")}
                    {side === "people" && <span className="call-page__side-count">{count}</span>}
                  </h2>
                  <CloseButton onClick={() => setSide(null)} />
                </header>
                {side === "chat" && guest ? (
                  <p className="call-page__note">{t("call.guestChat")}</p>
                ) : side === "chat" ? (
                  <div className="call-page__chat">
                    <ChannelPage
                      channelId={channelId}
                      // A DM's own address would take the page away: it opens here by its channel, under its name.
                      fallback={{
                        id: channelId,
                        name: place,
                        topic: "",
                        visibility: "private",
                        isMember: true,
                        createdAt: startedAt ?? new Date(0).toISOString(),
                      }}
                      chrome={{ header: () => null, panel: true, ...(dm ? { composerTarget: place } : {}) }}
                    />
                  </div>
                ) : (
                  <CallPeople channelId={channelId} />
                )}
              </>
            )}
          </aside>
        )}
        {(beside || (inCall && side)) && body && (
          <PanelGrip
            work={body}
            dock={CALL_SIDE_DOCK}
            label={t("sideColumn.resize")}
            hint={t("live.conversation.resizeHint")}
            className="call-page__grip"
          />
        )}
      </div>
    </main>
  );
  return (
    <AgentPanelContext.Provider value={inCall ? openProfile : null}>
      <AgentPanelShownContext.Provider value={profile?.agentId ?? null}>{view}</AgentPanelShownContext.Provider>
    </AgentPanelContext.Provider>
  );
}
