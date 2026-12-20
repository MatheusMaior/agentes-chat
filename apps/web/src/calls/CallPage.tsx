import { useChannels } from "@agenteschat/client";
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
  Segmented,
} from "@agenteschat/ui";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { MenuEntries } from "@/components/DesktopMenus";
import { NavToggle } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { ProfileTrigger } from "@/components/ProfileCard";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { usePageTitle } from "@/lib/page-title";
import { ChannelPage } from "@/pages/ChannelPage";
import { useCallState, useCalls } from "./CallProvider";
import { CallClock, CallStage, useStageMembers } from "./CallStage";
import { useCallName, useTileMenu } from "./CallTile";
import { ConversationCall } from "./ConversationCall";
import { useConversationName, useIsDm, useOpenConversation } from "./conversation";
import { RecordingBadge } from "./recording";

type Side = "chat" | "people";

/** A window this wide opens the call with its chat beside it; a narrower one gives the tiles the whole page. */
const SIDE_OPEN = "(min-width: 1024px)";

/** One person or agent in the call's people: face, name, their marks, and what can be done to them (the tile's menu). */
function CallPerson({
  member,
  joining = false,
  hand = false,
}: {
  member: CallMember;
  joining?: boolean;
  hand?: boolean;
}) {
  const { t } = useTranslation();
  const calls = useCalls();
  const meId = useOrg().me.user.id;
  const name = useCallName()(member.kind, member.id);
  const mine = member.kind === "person" && member.id === meId;
  const profile = useRef<HTMLSpanElement>(null);
  const menu = useTileMenu(member, name, profile);
  const place = useCallState((s) => raisedHands(s.members).findIndex((m) => m.identity === member.identity) + 1);
  const agent = useDirectory(useOrg().org.id).anyAgent(member.id);
  return (
    <li className="call-person ac-mediarow" data-joining={joining || undefined}>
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
        <b>{mine ? t("call.you") : name}</b>
        {member.kind === "agent" && <span className="ac-mediarow__meta">{t("call.page.agent")}</span>}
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
        {(joining || isAtWork(member.activity)) && (
          <PixelSpinner size={14} label={joining ? t("call.joiningSoon", { name }) : t("call.chip.thinking")} />
        )}
        {member.kind === "person" && !member.micOn && !joining && (
          <Icon name="micOff" size={16} tone="faint" label={t("call.micOff")} />
        )}
        {!joining && (
          <MoreMenu label={t("call.tile.actions", { name })} align="end">
            <MenuEntries entries={() => menu().filter((e) => e.kind !== "header")} />
          </MoreMenu>
        )}
      </span>
    </li>
  );
}

/** Who is in the call: raised hands first, in the order they went up, then everyone, agents on their way last. */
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
        <GroupHeading level={3} title={t("call.page.inCall")} count={members.length + joining.length} />
        <ul className="call-people__list">
          {members.map((m) => (
            <CallPerson key={m.identity} member={m} />
          ))}
          {joining.map((m) => (
            <CallPerson key={m.identity} member={m} joining />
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

/**
 * A conversation's call on a page of its own: the tiles as big as the room allows under the call's header, its chat or
 * its people in the column beside them (over the tiles on a narrow window). Not in this call: Join, how the last one
 * ended or what stopped it, as over the conversation.
 */
export function CallPage({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const inCall = useCallState((s) => s.channelId === channelId && (s.callId !== null || s.status === "connecting"));
  const status = useCallState((s) => s.status);
  const startedAt = useCallState((s) => s.startedAt);
  const { members, joining } = useStageMembers(channelId);
  // Left, ended or failed to start here: its conversation says so at its top, never a page with nothing on it.
  const left = useCallState(
    (s) =>
      s.channelId === channelId &&
      s.callId === null &&
      s.status !== "connecting" &&
      (s.ended !== null || s.problem !== null),
  );
  const openConversation = useOpenConversation();
  useEffect(() => {
    if (left) openConversation(channelId, undefined, { replace: true });
  }, [left, channelId, openConversation]);
  const channel = useChannels(org.id).data?.find((c) => c.id === channelId);
  const place = useConversationName()(channelId);
  const dm = useIsDm()(channelId);
  const title = dm ? t("call.withName", { name: place }) : place;
  // The tab reads as the conversation's own does: "#eng", or a DM's "Call with Ada".
  usePageTitle(title ? [dm || isPersonal(org) ? title : `#${title}`] : null);
  const page = useRef<HTMLElement>(null);
  const full = useFullScreen(page);
  const [side, setSide] = useState<Side | null>(() =>
    typeof window !== "undefined" && window.matchMedia?.(SIDE_OPEN).matches ? "chat" : null,
  );
  const markShown = calls?.markShown;
  useEffect(() => markShown?.(channelId), [markShown, channelId]);
  const count = members.length + joining.length;
  const icon: IconName = dm
    ? "call"
    : channel?.voice
      ? "volume"
      : channel?.visibility === "private"
        ? "lock"
        : "channel";
  const toggle = (to: Side) => setSide((now) => (now === to ? null : to));
  return (
    <main ref={page} className="shell__main shell__main--chat call-page" aria-label={title}>
      <header className="channel__header">
        <NavToggle />
        <div className="ac-actline channel__line">
          <div className="channel__head-text">
            <h1 className="channel__title">
              <span className="call-page__title">
                <Icon name={icon} className="channel__title-hash" />
                <span>{title}</span>
              </span>
            </h1>
            {inCall && (
              <span className="call-page__facts">
                {status === "connected" ? (
                  <CallClock since={startedAt} />
                ) : (
                  <span className="call-clock">
                    {status === "reconnecting" ? t("call.reconnecting") : t("call.connecting")}
                  </span>
                )}
                {count > 0 && <span>{t("call.people", { count })}</span>}
                <RecordingBadge channelId={channelId} size="sm" />
              </span>
            )}
          </div>
          {inCall && (
            <div className="channel__acts">
              {full.supported && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="fullscreen"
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
                aria-pressed={side === "people"}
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
                aria-pressed={side === "chat"}
                aria-label={t("call.page.chat")}
                title={t("call.page.chat")}
                onClick={() => toggle("chat")}
              />
            </div>
          )}
        </div>
      </header>
      <div className="call-page__body">
        {inCall ? (
          <CallStage channelId={channelId} onMore={() => setSide("people")} />
        ) : left ? null : (
          <div className="call-page__join">
            <ConversationCall channelId={channelId} voice />
          </div>
        )}
        {inCall && side && (
          <aside className="call-page__side" aria-label={t("call.page.beside")}>
            <header className="call-page__side-head">
              <Segmented
                size="sm"
                value={side}
                onValueChange={setSide}
                label={t("call.page.beside")}
                options={[
                  { value: "chat", label: t("call.page.chat") },
                  { value: "people", label: t("call.page.people"), hint: count },
                ]}
              />
              <CloseButton onClick={() => setSide(null)} />
            </header>
            {side === "chat" ? (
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
          </aside>
        )}
      </div>
    </main>
  );
}
