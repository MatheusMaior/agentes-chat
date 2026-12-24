import {
  type CallWork,
  useAgents,
  useChannelCall,
  useChannelMembers,
  useChannels,
  useInviteAgentToCall,
  useInvitePersonToCall,
  useStageLinger,
} from "@agenteschat/client";
import { callIdentity, parseCallIdentity, voiceBackDate } from "@agenteschat/client/lib/call-card";
import { captionWaiting } from "@agenteschat/client/lib/call-faces";
import { capTiles, fitSquares, fitTiles, raisedHands, screenOrder } from "@agenteschat/client/lib/call-grid";
import { callInvitees } from "@agenteschat/client/lib/call-invite";
import { speakerOrder } from "@agenteschat/client/lib/call-room";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { nearBottom } from "@agenteschat/client/lib/chat";
import { errorText } from "@agenteschat/client/lib/errors";
import { dateFormat } from "@agenteschat/client/lib/format";
import { taskClock } from "@agenteschat/client/lib/task-manager";
import {
  AvatarStack,
  Button,
  Dialog,
  DialogBody,
  DialogSearchList,
  Icon,
  CallControls as KitCallControls,
  Locked,
  MediaRowButton,
  PixelSpinner,
  ScrollArea,
  useNow,
} from "@agenteschat/ui";
import { matchesWords } from "@agenteschat/ui/search";
import { lazy, type ReactNode, Suspense, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { LoadingList } from "@/components/Loading";
import { FilePanelContext } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { type GripDock, PanelGrip } from "@/components/PanelGrip";
import { RecordingMark as VoiceBars } from "@/components/WorkingLine";
import { useDirectory } from "@/hooks/useDirectory";
import { STORAGE_KEYS } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { useCallState, useCalls } from "./CallProvider";
import { CallName, CallSeat, CallTile, StagePin, tileFitStyle, useCallName } from "./CallTile";
import { CameraPanel } from "./CameraPanel";
import { useOpenConversation } from "./conversation";
import { cameraSupported, screenShareSupported } from "./media";
import { useRecordControl } from "./recording";
import { useStageWork } from "./stage-work";
import { MicPanel, MicTroubleNotice } from "./VoicePanel";

/** An agent's live file on the stage: its editors load only when work comes on. */
const CallWorkView = lazy(() => import("./CallWork"));

/** "3:12" since the call started, ticking. */
export function CallClock({ since }: { since: string | null }) {
  const now = useNow(since ? 1000 : false);
  if (!since) return null;
  return <span className="call-clock">{taskClock(now - Date.parse(since))}</span>;
}

/** "January 1": when voice comes back, in the reader's language. */
export function useVoiceBackOn(): string {
  const { i18n } = useTranslation();
  return useMemo(
    () =>
      dateFormat(i18n.language, { month: "long", day: "numeric", timeZone: "UTC" }).format(voiceBackDate(new Date())),
    [i18n.language],
  );
}

/** Who shows on the stage: the room's people and agents, then agents still waiting for a voice and people it rings. */
export function useStageMembers(channelId: string): { members: CallMember[]; joining: CallMember[] } {
  const { org, me } = useOrg();
  const roomMembers = useCallState((s) => s.members);
  const connecting = useCallState((s) => s.status === "connecting" && s.channelId === channelId);
  const micOn = useCallState((s) => s.micOn);
  const call = useChannelCall(org.id, channelId);
  return useMemo(() => {
    // While my device connects the room says nothing yet: me and who the call says is in it hold their tiles, never a
    // blank stage that fills in later.
    const members = roomMembers.length || !connecting ? roomMembers : waitingRoom(call, me.user.id, micOn);
    const inRoom = new Set(members.map((m) => m.identity));
    const joining = (call?.participants ?? [])
      .filter(
        (p) =>
          ((p.kind === "agent" && p.state === "joining") || (p.kind === "person" && p.state === "ringing")) &&
          !inRoom.has(callIdentity(p.kind, p.id)),
      )
      .map<CallMember>((p) => ({
        identity: callIdentity(p.kind, p.id),
        kind: p.kind,
        id: p.id,
        speaking: false,
        micOn: false,
        cameraOn: false,
        screenOn: false,
        activity: null,
        voice: p.voice,
        hand: null,
        quiet: false,
      }));
    // An agent's voice time is the call's to say (the media's own word for it may lag or be missing).
    const voices = new Map((call?.participants ?? []).map((p) => [callIdentity(p.kind, p.id), p.voice]));
    const inCall = members.map((m) => (m.kind === "agent" ? { ...m, voice: voices.get(m.identity) ?? m.voice } : m));
    return { members: inCall, joining };
  }, [roomMembers, connecting, micOn, me.user.id, call]);
}

/** Me first, then the people and agents the call has in it, as tiles while my device connects. */
function waitingRoom(call: ReturnType<typeof useChannelCall>, meId: string, micOn: boolean): CallMember[] {
  const tile = (kind: "person" | "agent", id: string, mine: boolean): CallMember => ({
    identity: callIdentity(kind, id),
    kind,
    id,
    speaking: false,
    micOn: mine ? micOn : true,
    cameraOn: false,
    screenOn: false,
    activity: kind === "agent" ? "listening" : null,
    voice: null,
    hand: null,
    quiet: false,
  });
  const others = (call?.participants ?? []).filter((p) => p.state === "in" && !(p.kind === "person" && p.id === meId));
  return [tile("person", meId, true), ...others.map((p) => tile(p.kind, p.id, false))];
}

/**
 * This device's connection to the call dropped: Reconnecting… with how long it has been, back by itself where the
 * person left off; past the limit, Couldn't reconnect with Leave and Try again. `inline`: one line for the call's bar
 * and the small window, whose own controls keep Leave.
 */
export function CallDrop({ inline = false }: { inline?: boolean }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const status = useCallState((s) => s.status);
  const droppedAt = useCallState((s) => s.droppedAt);
  const trying = status === "reconnecting";
  const now = useNow(trying ? 1000 : false);
  if (!calls || (!trying && status !== "lost")) return null;
  // Read once by a screen reader: the clock ticking every second is for the eye.
  const clock =
    trying && droppedAt !== null ? (
      <span className="call-clock" aria-hidden="true">
        {taskClock(Math.max(0, now - droppedAt))}
      </span>
    ) : null;
  const again = (
    <Button size="sm" variant={inline ? "default" : "primary"} onClick={calls.reconnect}>
      {t("call.problem.tryAgain")}
    </Button>
  );
  if (inline) {
    return (
      <span className="call-drop-line" role={trying ? "status" : "alert"}>
        <span className="call-clock">{trying ? t("call.drop.title") : t("call.drop.lost")}</span>
        {clock}
        {!trying && again}
      </span>
    );
  }
  return (
    <div className="call-drop" role={trying ? "status" : "alert"}>
      <p className="call-drop__words ac-iconline">
        {trying ? (
          <PixelSpinner size={16} />
        ) : (
          <span className="call-drop__mark">
            <Icon name="alert" size={16} />
          </span>
        )}
        <span>
          <b>{trying ? t("call.drop.title") : t("call.drop.lost")}</b> {clock}{" "}
          <span className="call-drop__why">{trying ? t("call.drop.body") : t("call.drop.lostBody")}</span>
        </span>
      </p>
      {!trying && (
        <div className="call-notice__acts">
          <Button size="sm" onClick={() => calls.leave()}>
            {t("call.leave")}
          </Button>
          {again}
        </div>
      )}
    </div>
  );
}

/** Only at the very end of its box do the captions follow the newest. */
const CAPTIONS_END_PX = 8;

/** The captions' box, two lines of it at least and half the stage at most, dragged by its top edge (`PanelGrip`). */
const CAPTIONS_MIN = 48;
const CAPTIONS_DOCK: GripDock = {
  axis: "y",
  prop: "--captions-h",
  key: STORAGE_KEYS.callCaptionsHeight,
  panel: ":scope > .call-captions-box > .call-captions",
  min: CAPTIONS_MIN,
  max: (stage) => Math.max(CAPTIONS_MIN, Math.floor(stage.clientHeight / 2)),
  fallback: () => null,
};

/**
 * The captions under the tiles: each line the speaker's face, name and words, the newest at the bottom. A line shows
 * as soon as the hearing hears someone speak, with the voice's bars until its first words, and grows while they talk.
 * A long call's lines scroll in their box, which fades at a cut edge and follows the newest unless the person scrolled
 * up to read. `stage`: the stage its top edge sizes it on; none, it keeps its own size (the recording view).
 */
export function CallCaptions({ stage }: { stage: HTMLElement | null }) {
  const { t } = useTranslation();
  const name = useCallName();
  const captions = useCallState((s) => s.captions);
  const on = useCallState((s) => s.captionsOn);
  const me = useOrg().me.user.id;
  const box = useRef<HTMLElement>(null);
  const pinned = useRef(true);
  const shown = on && captions.length > 0;
  // A box that just appeared (captions turned back on) opens on the newest line, whatever was scrolled before.
  useLayoutEffect(() => {
    if (shown) pinned.current = true;
  }, [shown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows each new or growing line, and the box appearing
  useLayoutEffect(() => {
    const el = box.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [captions, shown]);
  // Dragged shorter, or its lines wrapped again, a box keeps its first line and loses its last with no scroll told of.
  useLayoutEffect(() => {
    const el = box.current;
    if (!shown || !el || typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [shown]);
  if (!shown) return null;
  return (
    <div className="call-captions-box">
      {stage && (
        <PanelGrip
          work={stage}
          dock={CAPTIONS_DOCK}
          label={t("call.captionsHeight")}
          hint={t("common.resizeHint")}
          className="call-captions-grip"
        />
      )}
      <ScrollArea
        as="section"
        ref={box}
        className="call-captions"
        aria-label={t("call.captions")}
        aria-live="polite"
        onScroll={(e) => {
          pinned.current = nearBottom(e.currentTarget, CAPTIONS_END_PX);
        }}
      >
        {captions.map((c) => {
          const who = parseCallIdentity(c.speaker);
          if (!who) return null;
          const mine = who.kind === "person" && who.id === me;
          const whoName = name(who.kind, who.id);
          // Bars, not a loader, while the words are on their way: nothing is loading, someone is speaking.
          const waiting = captionWaiting(c);
          return (
            <p
              key={c.id}
              className="call-captions__line ac-iconline"
              data-final={c.final || undefined}
              data-pending={waiting || undefined}
            >
              <ActorAvatar actor={{ type: who.kind, id: who.id }} name={whoName} size="xs" />
              <span className="call-captions__words">
                <b>{mine ? t("call.you") : <CallName kind={who.kind} id={who.id} />}</b>
                {waiting ? (
                  <>
                    <VoiceBars />
                    <span className="ac-visually-hidden">
                      {mine ? t("call.captionPending") : t("call.captionPendingOf", { name: whoName })}
                    </span>
                  </>
                ) : (
                  ` ${c.text}`
                )}
              </span>
            </p>
          );
        })}
      </ScrollArea>
    </div>
  );
}

/**
 * Invite: the conversation's people and the workspace's agents not in the call yet, under one search, each the kit's
 * list row (a face, a name, a role or "Not in this channel yet"). A person rings on every device of theirs; an agent
 * joins. While one is asked, every row is off and the asked one shows the kit's loader after its words, where nothing
 * moves. The server checks who may call whom.
 */
function InviteDialog({
  callId,
  channelId,
  present,
  open,
  onOpenChange,
}: {
  callId: string;
  channelId: string;
  present: Set<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const agents = useAgents(org.id);
  const dir = useDirectory(org.id);
  const members = useChannelMembers(org.id, channelId);
  const channel = useChannels(org.id).data?.find((c) => c.id === channelId);
  const call = useChannelCall(org.id, channelId);
  const inviteAgent = useInviteAgentToCall(org.id, callId);
  const invitePerson = useInvitePersonToCall(org.id, callId);
  const [query, setQuery] = useState("");
  const pending = inviteAgent.isPending || invitePerson.isPending;
  const choices = callInvitees({
    me: me.user.id,
    people: dir.members,
    agents: (agents.data ?? []).filter((a) => a.listed !== false),
    members: members.data,
    mayAdd: channel?.can?.manage === true,
    participants: call?.participants ?? [],
    present,
  });
  const people = choices.people.filter((p) => matchesWords(p.name, query));
  const shownAgents = choices.agents.filter((a) => matchesWords(`${a.name} ${a.role}`, query));
  const none = choices.people.length + choices.agents.length === 0;
  const done = { onSuccess: () => onOpenChange(false), onError: (error: unknown) => toast.show(errorText(t, error)) };
  const both = people.length > 0 && shownAgents.length > 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("call.inviteTitle")} closeLabel={t("common.close")}>
      {agents.isLoading || members.isLoading ? (
        <DialogBody>
          <LoadingList count={3} />
        </DialogBody>
      ) : (
        <Locked when={pending}>
          <DialogSearchList
            search={!none}
            query={query}
            onQueryChange={setQuery}
            searchLabel={t("call.inviteSearch")}
            searchPlaceholder={t("call.inviteSearch")}
            listLabel={t("call.inviteTitle")}
            isEmpty={people.length + shownAgents.length === 0}
            emptyText={none ? t("call.inviteNone") : t("call.inviteEmpty", { q: query.trim() })}
          >
            <div className="call-invite">
              {both && <h3 className="ac-eyebrow call-invite__group">{t("call.invitePeople")}</h3>}
              {people.map((p) => (
                <MediaRowButton
                  key={p.userId}
                  face={<PersonAvatar id={p.userId} name={p.name} size="sm" />}
                  name={p.name}
                  meta={p.joins ? t("call.inviteJoins") : undefined}
                  busy={invitePerson.isPending && invitePerson.variables === p.userId}
                  onClick={() => invitePerson.mutate(p.userId, done)}
                />
              ))}
              {both && <h3 className="ac-eyebrow call-invite__group">{t("call.inviteAgents")}</h3>}
              {shownAgents.map((a) => (
                <MediaRowButton
                  key={a.id}
                  face={<AgentAvatar agentId={a.id} name={a.name} size="sm" />}
                  name={a.name}
                  meta={a.role || undefined}
                  busy={inviteAgent.isPending && inviteAgent.variables === a.id}
                  onClick={() => inviteAgent.mutate(a.id, done)}
                />
              ))}
            </div>
          </DialogSearchList>
        </Locked>
      )}
    </Dialog>
  );
}

/** The kit's call bar on this tab's call: mic, what I hear, camera, screen, captions (with an agent in it), invite, leave. */
export function CallControls({
  compact = false,
  start,
  end,
}: {
  compact?: boolean;
  start?: ReactNode;
  end?: ReactNode;
}) {
  const { t } = useTranslation();
  const calls = useCalls();
  const me = useOrg().me.user.id;
  const meId = `u:${me}`;
  // Each what the bar shows, by value: the call's state changes many times a second (who speaks, faces, captions).
  const callId = useCallState((x) => x.callId);
  const channelId = useCallState((x) => x.channelId);
  const status = useCallState((x) => x.status);
  const micOn = useCallState((x) => x.micOn);
  const deafened = useCallState((x) => x.audio.deafened);
  const cameraOn = useCallState((x) => x.cameraOn);
  const screenOn = useCallState((x) => x.screenOn);
  const captionsOn = useCallState((x) => x.captionsOn);
  const agentIds = useCallState((x) =>
    x.members
      .filter((m) => m.kind === "agent")
      .map((m) => m.id)
      .join(" "),
  );
  const handUp = useCallState((x) => x.members.some((m) => m.identity === meId && m.hand !== null));
  const [inviting, setInviting] = useState(false);
  const record = useRecordControl();
  const connecting = status === "connecting";
  if (!calls || (!callId && !connecting)) return null;
  const hasAgent = agentIds !== "";
  const present = new Set(hasAgent ? agentIds.split(" ") : []);
  return (
    <>
      <KitCallControls
        size={compact ? "sm" : "md"}
        start={start}
        end={end}
        words={{
          mute: t("call.mute"),
          deafen: t("call.voice.deafen"),
          cameraOff: t("call.cameraOff"),
          share: hasAgent ? t("call.shareWithAgents") : t("call.shareOn"),
          captions: t("call.captions"),
          hand: t("call.raiseHand"),
          record: t("call.record"),
          stopRecording: t("call.stopRecording"),
          invite: t("call.invite"),
          leave: t("call.leave"),
        }}
        muted={!micOn}
        onMute={calls.toggleMic}
        afterMic={compact ? undefined : <MicPanel />}
        deafened={deafened}
        onDeafen={compact ? undefined : calls.toggleDeafen}
        cameraOff={!cameraOn}
        onCamera={calls.toggleCamera}
        afterCamera={compact || !cameraSupported() ? undefined : <CameraPanel />}
        sharing={compact ? undefined : screenOn}
        onShare={compact || !screenShareSupported() ? undefined : calls.toggleScreen}
        captions={hasAgent && !compact ? captionsOn : undefined}
        onCaptions={hasAgent && !compact ? calls.toggleCaptions : undefined}
        hand={handUp}
        onHand={calls.toggleHand}
        recording={compact ? undefined : record.state}
        onRecord={compact ? undefined : record.onRecord}
        onInvite={compact ? undefined : () => setInviting(true)}
        onLeave={() => calls.leave()}
        connecting={connecting}
      />
      {record.dialog}
      {inviting && callId && channelId && (
        <InviteDialog
          callId={callId}
          channelId={channelId}
          present={present}
          open={inviting}
          onOpenChange={setInviting}
        />
      )}
    </>
  );
}

/** A phone-wide stage shows this many tiles at most: the one speaking and raised hands first, a "+N" tile for the rest. */
const NARROW_CAP = 6;
/** Under this width the stage is a phone's: square tiles (`fitSquares`), at most `NARROW_CAP`. */
const NARROW_STAGE = 520;
/** A tile never gets narrower than this on a wide stage: past it, the tiles scroll. */
const TILE_MIN = 160;

/**
 * The call's tiles as big as the stage allows: as many columns of 16:9 tiles as make them biggest, centred, growing with
 * the window. A phone-wide stage has square tiles, the most relevant first, and a "+N" tile that opens who is in it.
 * `strip`: under an agent's live work, or with one of them as the stage's `main` tile, a row of small ones (face, name,
 * ring and hand, no chip).
 *
 * One list in one box for all of it: the main tile leaves the row by its place alone (calls.css). A tile drawn anew
 * would open its camera or its agent's screen again, seconds of a face each time it moves.
 */
function CallTiles({
  channelId,
  onMore,
  plain,
  strip,
  main,
}: {
  channelId: string;
  onMore?: () => void;
  plain: boolean;
  strip: boolean;
  main: string | null;
}) {
  const { t } = useTranslation();
  const name = useCallName();
  const { members, joining } = useStageMembers(channelId);
  const spokeAt = useCallState((s) => s.spokeAt);
  const meId = useOrg().me.user.id;
  const me = `u:${meId}`;
  const back = useVoiceBackOn();
  const box = useRef<HTMLElement>(null);
  const [room, setRoom] = useState<{ width: number; height: number; gap: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || strip) return;
    const measure = () =>
      setRoom({
        width: el.clientWidth,
        height: el.clientHeight,
        gap: Number.parseFloat(getComputedStyle(el).columnGap) || 0,
      });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [strip]);
  const narrow = !strip && room !== null && room.width > 0 && room.width < NARROW_STAGE;
  const all = narrow
    ? raisedHands(members).concat(
        speakerOrder(
          members.filter((m) => m.hand === null),
          spokeAt,
          me,
        ),
      )
    : members;
  const tiles = [...all.map((m) => ({ m, joining: false })), ...joining.map((m) => ({ m, joining: true }))];
  const { shown, more } = narrow ? capTiles(tiles, NARROW_CAP) : { shown: tiles, more: [] };
  const count = shown.length + (more.length ? 1 : 0);
  // Unmeasured (not laid out yet, or nowhere to lay out), the stylesheet's own columns hold.
  const fit =
    !strip &&
    room &&
    room.width > 0 &&
    room.height > 0 &&
    (narrow
      ? fitSquares(room, count, room.gap)
      : fitTiles(room, count, { ratio: 16 / 9, gap: room.gap, minWidth: TILE_MIN }));
  return (
    <section
      ref={box}
      className={strip ? "call-stage__strip" : "call-grid"}
      aria-label={strip ? t("call.work.people") : undefined}
      data-call-tiles
      data-shape={narrow ? "square" : undefined}
      data-fit={fit ? "" : undefined}
      style={fit ? tileFitStyle(fit, room.gap) : undefined}
    >
      {shown.map(({ m, joining: waits }) => (
        <CallTile
          key={m.identity}
          member={m}
          me={m.kind === "person" && m.id === meId}
          joining={waits}
          voiceBackOn={back}
          plain={plain}
          small={strip && m.identity !== main}
          main={m.identity === main}
        />
      ))}
      {more.length > 0 && (
        <div className="call-tile-slot call-more-tile">
          <AvatarStack>
            {more.slice(0, 3).map(({ m }) => (
              <ActorAvatar key={m.identity} actor={{ type: m.kind, id: m.id }} name={name(m.kind, m.id)} size="sm" />
            ))}
          </AvatarStack>
          <Button size="sm" aria-label={t("call.page.more", { count: more.length })} onClick={onMore}>
            +{more.length}
          </Button>
        </div>
      )}
    </section>
  );
}

/** An agent's live file on the stage; Open the file goes back to the conversation, the file beside it. */
function StageWork({ channelId, work }: { channelId: string; work: CallWork }) {
  const openConversation = useOpenConversation();
  return (
    <FilePanelContext.Provider value={(fileId) => openConversation(channelId, fileId)}>
      <Suspense fallback={<div className="call-work" />}>
        <CallWorkView work={work} />
      </Suspense>
    </FilePanelContext.Provider>
  );
}

/**
 * The screen shared in the call that takes the main place (mine too): the newest someone asked for, else the newest an
 * agent opened by itself. Held across renders so an earlier one keeps its place.
 */
function useSharedScreen(channelId: string): CallMember | null {
  const { org } = useOrg();
  const call = useChannelCall(org.id, channelId);
  const { members } = useStageMembers(channelId);
  // Only a server that says so makes a screen unasked: a person's own, or an older server's, says nothing.
  const unasked = new Set(
    call?.participants.filter((p) => p.screenAsked === false).map((p) => callIdentity(p.kind, p.id)),
  );
  const all = useRef<string[]>([]);
  const asked = useRef<string[]>([]);
  all.current = screenOrder(all.current, members);
  asked.current = screenOrder(
    asked.current,
    members.filter((m) => !unasked.has(m.identity)),
  );
  const newest = asked.current.at(-1) ?? all.current.at(-1);
  return members.find((m) => m.identity === newest) ?? null;
}

/** The agent whose computer this person is in control of from this call, if any. */
export function useDriving(channelId: string): string | null {
  const { org, me } = useOrg();
  const held = useChannelCall(org.id, channelId)?.participants.find((p) => p.controlledBy === me.user.id);
  return held?.kind === "agent" ? held.id : null;
}

/**
 * The call on its page: every tile as big as the room allows, captions under them, the controls at the foot. A tile the
 * person pinned (a click on it) takes the main place, the rest a strip under it. Else an agent's live file takes the
 * stage while it works on it; so does a screen shared in the call (`useSharedScreen`). The computer this person is in
 * control of takes it over all of these, until they hand it back.
 */
export function CallStage({
  channelId,
  onMore,
  controls = true,
}: {
  channelId: string;
  onMore?: () => void;
  /** False: the stage alone, as the recording view films it. */
  controls?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const work = useStageWork(useStageLinger(useChannelCall(org.id, channelId)));
  const screen = useSharedScreen(channelId);
  const { members } = useStageMembers(channelId);
  const [pinned, setPinned] = useState<string | null>(null);
  const [stageEl, setStageEl] = useState<HTMLElement | null>(null);
  const pin = useMemo(
    () => ({ pinned, toggle: (identity: string) => setPinned((now) => (now === identity ? null : identity)) }),
    [pinned],
  );
  const driving = useDriving(channelId);
  const driven = members.find((m) => driving && m.identity === callIdentity("agent", driving) && m.screenOn);
  // Pinned and still in the call (one who left lets the stage go back to itself).
  const chosen = driven ?? members.find((m) => m.identity === pinned) ?? null;
  const shownWork = chosen ? null : work;
  const main = chosen ?? (work ? null : screen);
  const stage = (
    <section
      ref={setStageEl}
      className="call-stage"
      aria-label={t("call.stage")}
      data-work={shownWork ? "" : undefined}
    >
      <CallDrop />
      {controls && <MicTroubleNotice />}
      <div className="call-stage__room" data-main={main ? "" : undefined}>
        {shownWork && <StageWork channelId={channelId} work={shownWork} />}
        <CallTiles
          channelId={channelId}
          onMore={onMore}
          plain={!controls}
          strip={Boolean(main ?? shownWork)}
          main={main?.identity ?? null}
        />
      </div>
      <CallCaptions stage={controls ? stageEl : null} />
      {controls && <CallControls />}
    </section>
  );
  // The recording view films the call as it goes: nothing there is pinned.
  return (
    <CallSeat>{controls ? <StagePin.Provider value={driven ? null : pin}>{stage}</StagePin.Provider> : stage}</CallSeat>
  );
}
