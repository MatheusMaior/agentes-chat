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
import { capTiles, fitSquares, fitTiles, raisedHands } from "@agenteschat/client/lib/call-grid";
import { callInvitees } from "@agenteschat/client/lib/call-invite";
import { myCaptionPending, speakerOrder } from "@agenteschat/client/lib/call-room";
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
import { type CSSProperties, lazy, type ReactNode, Suspense, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { LoadingList } from "@/components/Loading";
import { FilePanelContext } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { RecordingMark as VoiceBars } from "@/components/WorkingLine";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { useCallState, useCalls } from "./CallProvider";
import { CallTile, useCallName } from "./CallTile";
import { CameraPanel } from "./CameraPanel";
import { useOpenConversation } from "./conversation";
import { cameraSupported, screenShareSupported } from "./media";
import { useRecordControl } from "./recording";
import { useStageWork } from "./stage-work";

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
  const { org } = useOrg();
  const members = useCallState((s) => s.members);
  const call = useChannelCall(org.id, channelId);
  return useMemo(() => {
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
  }, [members, call]);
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

/**
 * The captions under the tiles: each line the speaker's face, name and words, the newest at the bottom. A long call's
 * lines scroll in their box, which fades at a cut edge and follows the newest unless the person scrolled up to read.
 */
export function CallCaptions() {
  const { t } = useTranslation();
  const name = useCallName();
  const captions = useCallState((s) => s.captions);
  const on = useCallState((s) => s.captionsOn);
  const me = useOrg().me.user.id;
  const box = useRef<HTMLElement>(null);
  const pinned = useRef(true);
  // My own words on their way: my face and the voice's bars while I speak, until the hearing writes them (agents
  // hear). Bars, not a loader: nothing is loading, I am speaking.
  const mySpeech = useCallState((s) => s.mySpeech);
  const heard = useCallState((s) => s.members.some((m) => m.kind === "agent"));
  const waiting = on && heard && mySpeech.since !== null && (mySpeech.captionAt ?? 0) < mySpeech.since;
  const now = useNow(waiting && !mySpeech.speaking ? 1000 : false);
  const pending = waiting && myCaptionPending(mySpeech, now);
  const shown = on && (captions.length > 0 || pending);
  // A box that just appeared (captions turned back on) opens on the newest line, whatever was scrolled before.
  useLayoutEffect(() => {
    if (shown) pinned.current = true;
  }, [shown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows each new or growing line, and the box appearing
  useLayoutEffect(() => {
    const el = box.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [captions, shown, pending]);
  if (!shown) return null;
  return (
    <ScrollArea
      as="section"
      ref={box}
      className="call-captions"
      aria-label={t("call.captions")}
      aria-live="polite"
      onScroll={(e) => {
        pinned.current = nearBottom(e.currentTarget);
      }}
    >
      {captions.map((c) => {
        const who = parseCallIdentity(c.speaker);
        if (!who) return null;
        const whoName = name(who.kind, who.id);
        return (
          <p key={c.id} className="call-captions__line ac-iconline" data-final={c.final || undefined}>
            <ActorAvatar actor={{ type: who.kind, id: who.id }} name={whoName} size="xs" />
            <span className="call-captions__words">
              <b>{who.kind === "person" && who.id === me ? t("call.you") : whoName}</b> {c.text}
            </span>
          </p>
        );
      })}
      {pending && (
        <p className="call-captions__line ac-iconline" data-pending>
          <ActorAvatar actor={{ type: "person", id: me }} name={name("person", me)} size="xs" />
          <span className="call-captions__words">
            <b>{t("call.you")}</b>
            <VoiceBars />
            <span className="ac-visually-hidden">{t("call.captionPending")}</span>
          </span>
        </p>
      )}
    </ScrollArea>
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

/** The kit's call bar on this tab's call: mic, camera, screen, captions (with an agent in it), invite, leave. */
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
  const s = useCallState((x) => x);
  const me = useOrg().me.user.id;
  const [inviting, setInviting] = useState(false);
  const record = useRecordControl();
  if (!calls || !s.callId) return null;
  const hasAgent = s.members.some((m) => m.kind === "agent");
  const present = new Set(s.members.filter((m) => m.kind === "agent").map((m) => m.id));
  const meId = `u:${me}`;
  const handUp = s.members.some((m) => m.identity === meId && m.hand !== null);
  return (
    <>
      <KitCallControls
        size={compact ? "sm" : "md"}
        start={start}
        end={end}
        words={{
          mute: t("call.mute"),
          cameraOff: t("call.cameraOff"),
          share: hasAgent ? t("call.shareWithAgents") : t("call.shareOn"),
          captions: t("call.captions"),
          hand: t("call.raiseHand"),
          record: t("call.record"),
          stopRecording: t("call.stopRecording"),
          invite: t("call.invite"),
          leave: t("call.leave"),
        }}
        muted={!s.micOn}
        onMute={calls.toggleMic}
        cameraOff={!s.cameraOn}
        onCamera={calls.toggleCamera}
        afterCamera={compact || !cameraSupported() ? undefined : <CameraPanel />}
        sharing={compact ? undefined : s.screenOn}
        onShare={compact || !screenShareSupported() ? undefined : calls.toggleScreen}
        captions={hasAgent && !compact ? s.captionsOn : undefined}
        onCaptions={hasAgent && !compact ? calls.toggleCaptions : undefined}
        hand={handUp}
        onHand={calls.toggleHand}
        recording={compact ? undefined : record.state}
        onRecord={compact ? undefined : record.onRecord}
        onInvite={compact ? undefined : () => setInviting(true)}
        onLeave={() => calls.leave()}
        leaving={s.status === "connecting"}
      />
      {record.dialog}
      {inviting && s.channelId && (
        <InviteDialog
          callId={s.callId}
          channelId={s.channelId}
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
 */
function CallGrid({ channelId, onMore, plain }: { channelId: string; onMore?: () => void; plain: boolean }) {
  const { t } = useTranslation();
  const name = useCallName();
  const { members, joining } = useStageMembers(channelId);
  const spokeAt = useCallState((s) => s.spokeAt);
  const meId = useOrg().me.user.id;
  const me = `u:${meId}`;
  const back = useVoiceBackOn();
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ width: number; height: number; gap: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const px = (v: string) => Number.parseFloat(v) || 0;
      setRoom({
        width: el.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight),
        height: el.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom),
        gap: px(cs.columnGap),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = room !== null && room.width > 0 && room.width < NARROW_STAGE;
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
    room &&
    room.width > 0 &&
    room.height > 0 &&
    (narrow
      ? fitSquares(room, count, room.gap)
      : fitTiles(room, count, { ratio: 16 / 9, gap: room.gap, minWidth: TILE_MIN }));
  return (
    <div
      ref={box}
      className="call-grid"
      data-call-tiles
      data-shape={narrow ? "square" : undefined}
      data-fit={fit ? "" : undefined}
      style={
        fit
          ? ({
              gridTemplateColumns: `repeat(${fit.columns}, ${fit.width}px)`,
              gridAutoRows: `${fit.height}px`,
            } as CSSProperties)
          : undefined
      }
    >
      {shown.map(({ m, joining: waits }) => (
        <CallTile
          key={m.identity}
          member={m}
          me={m.kind === "person" && m.id === meId}
          joining={waits}
          voiceBackOn={back}
          plain={plain}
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
    </div>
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

/** Under an agent's live work, the people in a strip of small tiles: face, name, ring and hand, no chip. */
function WorkStrip({ channelId, plain }: { channelId: string; plain: boolean }) {
  const { t } = useTranslation();
  const { members, joining } = useStageMembers(channelId);
  const me = useOrg().me.user.id;
  const back = useVoiceBackOn();
  return (
    <section className="call-stage__strip" data-call-tiles aria-label={t("call.work.people")}>
      {members.map((m) => (
        <CallTile
          key={m.identity}
          member={m}
          me={m.kind === "person" && m.id === me}
          voiceBackOn={back}
          small
          plain={plain}
        />
      ))}
      {joining.map((m) => (
        <CallTile key={m.identity} member={m} joining voiceBackOn={back} small plain={plain} />
      ))}
    </section>
  );
}

/**
 * The call on its page: every tile as big as the room allows, captions under them, the controls at the foot. An agent's
 * live file takes the stage while it works on it, the people a strip under it.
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
  const status = useCallState((s) => s.status);
  const { org } = useOrg();
  const work = useStageWork(useStageLinger(useChannelCall(org.id, channelId)));
  return (
    <section className="call-stage" aria-label={t("call.stage")} data-work={work ? "" : undefined}>
      {status === "connecting" && (
        <p className="call-stage__status" role="status">
          {t("call.connecting")}
        </p>
      )}
      <CallDrop />
      <div className="call-stage__room">
        {work ? (
          <>
            <StageWork channelId={channelId} work={work} />
            <WorkStrip channelId={channelId} plain={!controls} />
          </>
        ) : (
          <CallGrid channelId={channelId} onMore={onMore} plain={!controls} />
        )}
      </div>
      <CallCaptions />
      {controls && <CallControls />}
    </section>
  );
}
