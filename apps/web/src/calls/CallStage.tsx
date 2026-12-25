import {
  type CallWork,
  useAgents,
  useCallsTakeGuests,
  useChannelCall,
  useChannelMembers,
  useChannels,
  useInviteAgentToCall,
  useInvitePersonToCall,
  useStageLinger,
} from "@agenteschat/client";
import { callAiFor } from "@agenteschat/client/lib/call-ai";
import { callIdentity, parseCallIdentity, voiceBackDate } from "@agenteschat/client/lib/call-card";
import { captionWaiting } from "@agenteschat/client/lib/call-faces";
import { capTiles, fitSquares, fitTiles, raisedHands, screenOrder } from "@agenteschat/client/lib/call-grid";
import { callInvitees, INVITE_BUSY_KEY } from "@agenteschat/client/lib/call-invite";
import { speakerOrder } from "@agenteschat/client/lib/call-room";
import { callSeats } from "@agenteschat/client/lib/call-seat";
import { type CallMember, type CaptionsAt, captionsFollow, roomIdentities } from "@agenteschat/client/lib/call-store";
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
  useScrollEdges,
} from "@agenteschat/ui";
import { matchesWords } from "@agenteschat/ui/search";
import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { FilePanelContext } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { type GripDock, PanelGrip } from "@/components/PanelGrip";
import { RecordingMark as VoiceBars } from "@/components/WorkingLine";
import { useDirectory } from "@/hooks/useDirectory";
import { STORAGE_KEYS } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { useCallAiBefore } from "./CallAi";
import { useCallState, useCalls } from "./CallProvider";
import { CallName, CallSeat, CallTile, StagePin, tileFitStyle, useCallName } from "./CallTile";
import { CameraPanel } from "./CameraPanel";
import { useIsGuest, useOpenConversation } from "./conversation";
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

/** Everyone's seat in the conversation's call and its line (`callSeats`), as this device and the server see them. */
export function useCallSeats(channelId: string) {
  const { org, me } = useOrg();
  const call = useChannelCall(org.id, channelId);
  const room = useCallState((s) => (s.channelId === channelId ? roomIdentities(s) : null));
  return useMemo(
    () => callSeats(call, room === null ? null : new Set(room.split(" ")), me.user.id),
    [call, room, me.user.id],
  );
}

/** The call's clock: a direct call's from its first pickup, "Ringing" until then; any other's from `since`. */
export function CallTime({ channelId, since }: { channelId: string; since: string | null }) {
  const { t } = useTranslation();
  const line = useCallSeats(channelId);
  return line.ringing ? (
    <span className="call-clock">{t("call.ringing")}</span>
  ) : (
    <CallClock since={line.since ?? since} />
  );
}

/** Someone with a seat in the call and nothing from the room yet. */
const seatMember = (identity: string, patch: Partial<CallMember> = {}): CallMember[] => {
  const who = parseCallIdentity(identity);
  if (!who) return [];
  return [
    {
      ...who,
      identity,
      speaking: false,
      micOn: true,
      cameraOn: false,
      screenOn: false,
      activity: who.kind === "agent" ? "listening" : null,
      voice: null,
      hand: null,
      quiet: false,
      ...patch,
    },
  ];
};

/**
 * Who shows on the stage: `members`, in the call as the room has them (an agent on its way back as reconnecting), and
 * `joining`, who it calls or waits for, never counted as in it.
 */
export function useStageMembers(channelId: string): { members: CallMember[]; joining: CallMember[] } {
  const { org, me } = useOrg();
  const roomMembers = useCallState((s) => s.members);
  const connecting = useCallState((s) => s.status === "connecting" && s.channelId === channelId);
  const micOn = useCallState((s) => s.micOn);
  const call = useChannelCall(org.id, channelId);
  const { seats } = useCallSeats(channelId);
  return useMemo(() => {
    const members: CallMember[] = [];
    const joining: CallMember[] = [];
    const inRoom = new Set(roomMembers.map((m) => m.identity));
    const mine = callIdentity("person", me.user.id);
    // While my device connects the room says nothing yet: me and who the call says is in it hold their tiles, never a
    // blank stage that fills in later.
    if (connecting && !inRoom.has(mine)) members.push(...seatMember(mine, { micOn }));
    const add = (identity: string, m: CallMember | null) => {
      const seat = seats.get(identity) ?? "in";
      if (seat === "calling" || seat === "connecting") joining.push(...seatMember(identity, { waits: seat }));
      else if (seat === "back")
        members.push(...(m ? [{ ...m, reconnecting: true }] : seatMember(identity, { reconnecting: true })));
      else if (m) members.push(m);
      else if (connecting) members.push(...seatMember(identity));
    };
    for (const m of roomMembers) add(m.identity, m);
    for (const identity of seats.keys()) if (identity !== mine && !inRoom.has(identity)) add(identity, null);
    return { members: withSeats(members, call, me.user.id), joining: withSeats(joining, call, me.user.id) };
  }, [roomMembers, connecting, micOn, me.user.id, call, seats]);
}

/**
 * What the call alone says of who is in it: its agents' voice time (the media's word for it may lag or be missing) and
 * their AI, and which people are guests, being called too.
 */
function withSeats(members: CallMember[], call: ReturnType<typeof useChannelCall>, meId: string): CallMember[] {
  const seats = new Map((call?.participants ?? []).map((p) => [callIdentity(p.kind, p.id), p]));
  return members.map((m) => {
    const seat = seats.get(m.identity);
    if (!seat) return m;
    if (m.kind === "person") return seat.guest ? { ...m, guest: true } : m;
    return m.waits ? m : { ...m, voice: seat.voice ?? m.voice, ai: callAiFor(seat.ai, meId) };
  });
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
 * up to read (`captionsFollow`). `stage`: the stage its top edge sizes it on. `film`: as the recording view films it,
 * with nobody there to scroll: only captions that fit whole, the newest first in the page so the box fills from its
 * foot (recording-view.css).
 */
export function CallCaptions({ stage, film = false }: { stage: HTMLElement | null; film?: boolean }) {
  const { t } = useTranslation();
  const name = useCallName();
  const captions = useCallState((s) => s.captions);
  const on = useCallState((s) => s.captionsOn);
  const me = useOrg().me.user.id;
  const box = useRef<HTMLElement>(null);
  const at = useRef<CaptionsAt>({ follows: true, top: 0 });
  const shown = on && captions.length > 0;
  const toNewest = (el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    at.current = { follows: true, top: el.scrollTop };
  };
  // A box that just appeared (captions turned back on) opens on the newest line, whatever was scrolled before.
  useLayoutEffect(() => {
    if (shown) at.current = { follows: true, top: 0 };
  }, [shown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows each new or growing line, and the box appearing
  useLayoutEffect(() => {
    const el = box.current;
    if (el && at.current.follows) toNewest(el);
  }, [captions, shown]);
  // Dragged shorter, or its lines wrapped again, a box keeps its first line and loses its last with no scroll told of.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `toNewest` reads only refs
  useLayoutEffect(() => {
    const el = box.current;
    if (!shown || !el || typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => {
      if (at.current.follows) toNewest(el);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [shown]);
  if (!shown) return null;
  const lines = captions.map((c) => {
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
            <span className="call-captions__text"> {c.text}</span>
          )}
        </span>
      </p>
    );
  });
  if (film)
    return (
      <div className="call-captions-box">
        <section className="call-captions" aria-label={t("call.captions")}>
          {lines.reverse()}
        </section>
      </div>
    );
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
          at.current = captionsFollow(at.current, e.currentTarget);
        }}
      >
        {lines}
      </ScrollArea>
    </div>
  );
}

/**
 * Invite: the conversation's people and the workspace's agents not in the call yet, under one search, each the kit's
 * list row (a face, a name, a role or "Not in this channel yet"). A person rings on every device of theirs; an agent
 * joins. While one is asked, every row is off and the asked one shows the kit's loader after its words, where nothing
 * moves. Who is in the call already, or on their way, comes last, off, with why: left out, they would read as missing.
 * The server checks who may call whom.
 */
function InviteDialog({
  callId,
  channelId,
  open,
  onOpenChange,
}: {
  callId: string;
  channelId: string;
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
  const guests = useCallsTakeGuests(org.id);
  const { seats } = useCallSeats(channelId);
  const inviteAgent = useInviteAgentToCall(org.id, callId);
  const invitePerson = useInvitePersonToCall(org.id, callId);
  const [query, setQuery] = useState("");
  const cantAnswer = useCallAiBefore();
  const pending = inviteAgent.isPending || invitePerson.isPending;
  const choices = callInvitees({
    me: me.user.id,
    people: dir.members,
    agents: (agents.data ?? []).filter((a) => a.listed !== false),
    members: members.data,
    mayAdd: channel?.can?.manage === true,
    dm: call?.kind === "dm",
    guests,
    seats,
  });
  const people = choices.people.filter((p) => matchesWords(p.name, query));
  const shownAgents = choices.agents.filter((a) => matchesWords(`${a.name} ${a.role}`, query));
  const here = [
    ...choices.here.people
      .filter((p) => matchesWords(p.name, query))
      .map((p) => ({ kind: "person" as const, id: p.userId, name: p.name, busy: p.busy })),
    ...choices.here.agents
      .filter((a) => matchesWords(`${a.name} ${a.role}`, query))
      .map((a) => ({ kind: "agent" as const, id: a.id, name: a.name, busy: a.busy })),
  ];
  const none = choices.people.length + choices.agents.length === 0;
  const failed = [members, agents].find((q) => q.isError && !q.data);
  const unread = failed && <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />;
  const done = { onSuccess: () => onOpenChange(false), onError: (error: unknown) => toast.show(errorText(t, error)) };
  const headed = [people, shownAgents, here].filter((group) => group.length > 0).length > 1;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("call.inviteTitle")} closeLabel={t("common.close")}>
      {agents.isLoading || members.isLoading ? (
        <DialogBody>
          <LoadingList count={3} />
        </DialogBody>
      ) : unread && (none || failed === members) ? (
        // With the members unread, nothing says who an invitation would add to the channel.
        <DialogBody>{unread}</DialogBody>
      ) : (
        <Locked when={pending}>
          <DialogSearchList
            search={!none}
            query={query}
            onQueryChange={setQuery}
            searchLabel={t("call.inviteSearch")}
            searchPlaceholder={t("call.inviteSearch")}
            listLabel={t("call.inviteTitle")}
            isEmpty={!unread && people.length + shownAgents.length + here.length === 0}
            emptyText={none ? t("call.inviteNone") : t("call.inviteEmpty", { q: query.trim() })}
          >
            <div className="call-invite">
              {headed && people.length > 0 && (
                <h3 className="ac-eyebrow call-invite__group">{t("call.invitePeople")}</h3>
              )}
              {people.map((p) => (
                <MediaRowButton
                  key={p.userId}
                  face={<PersonAvatar id={p.userId} name={p.name} size="sm" />}
                  name={p.name}
                  meta={p.guest ? t("call.inviteGuest") : p.joins ? t("call.inviteJoins") : undefined}
                  busy={invitePerson.isPending && invitePerson.variables === p.userId}
                  onClick={() => invitePerson.mutate(p.userId, done)}
                />
              ))}
              {headed && shownAgents.length > 0 && (
                <h3 className="ac-eyebrow call-invite__group">{t("call.inviteAgents")}</h3>
              )}
              {shownAgents.map((a) => (
                <MediaRowButton
                  key={a.id}
                  face={<AgentAvatar agentId={a.id} name={a.name} size="sm" />}
                  name={a.name}
                  meta={cantAnswer(a.id) ?? (a.role || undefined)}
                  busy={inviteAgent.isPending && inviteAgent.variables === a.id}
                  onClick={() => inviteAgent.mutate(a.id, done)}
                />
              ))}
              {headed && here.length > 0 && <h3 className="ac-eyebrow call-invite__group">{t("call.page.inCall")}</h3>}
              {here.map((m) => (
                <MediaRowButton
                  key={`${m.kind}:${m.id}`}
                  face={<ActorAvatar actor={{ type: m.kind, id: m.id }} name={m.name} size="sm" />}
                  name={m.name}
                  meta={t(INVITE_BUSY_KEY[m.busy])}
                  disabled
                />
              ))}
              {unread}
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
  const guest = useCallState((x) => x.guest);
  // One still being called too, so the bar keeps its controls as they pick up.
  const { seats } = useCallSeats(channelId ?? "");
  const hasAgent = [...seats.keys()].some((id) => parseCallIdentity(id)?.kind === "agent");
  const handUp = useCallState((x) => x.members.some((m) => m.identity === meId && m.hand !== null));
  const [inviting, setInviting] = useState(false);
  const record = useRecordControl();
  const connecting = status === "connecting";
  if (!calls || (!callId && !connecting)) return null;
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
        onInvite={compact || guest ? undefined : () => setInviting(true)}
        onLeave={() => calls.leave()}
        connecting={connecting}
      />
      {record.dialog}
      {inviting && callId && channelId && (
        <InviteDialog callId={callId} channelId={channelId} open={inviting} onOpenChange={setInviting} />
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
/** A strip's tile: this tall while they all fit, then narrower down to this, and only then does the strip scroll. */
const STRIP_TILE_H = 108;
const STRIP_TILE_MIN = 128;

/**
 * The call's tiles as big as the stage allows: as many columns of 16:9 tiles as make them biggest, centred, growing with
 * the window. A phone-wide stage has square tiles, the most relevant first, and a "+N" tile that opens who is in it.
 * `strip`: under an agent's live work, or with one of them as the stage's `main` tile, a row of small ones (face, name,
 * ring and hand, no chip). `beside`: that strip is a column's worth of room next to it, all of them in sight.
 *
 * One list in one box for all of it: the main tile leaves the row by its place alone (calls.css). A tile drawn anew
 * would open its camera or its agent's screen again, seconds of a face each time it moves.
 */
function CallTiles({
  channelId,
  onMore,
  plain,
  strip,
  beside,
  main,
  onScreenLive,
}: {
  channelId: string;
  onMore?: () => void;
  plain: boolean;
  strip: boolean;
  beside: boolean;
  main: string | null;
  onScreenLive: (identity: string, live: boolean) => void;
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
    if (!el) return;
    const measure = () => {
      const css = getComputedStyle(el);
      const px = (value: string) => Number.parseFloat(value) || 0;
      setRoom({
        // The strip runs out over the stage's padding by its own; the grid's padding is what centres its rows.
        width: el.clientWidth - (strip ? px(css.paddingLeft) + px(css.paddingRight) : 0),
        height: el.clientHeight,
        gap: px(css.columnGap),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [strip]);
  const narrow = !strip && room !== null && room.width > 0 && room.width < NARROW_STAGE;
  // An agent's screen opens on its tile and takes the main place from there: it is never among the "+N".
  const opens = (m: CallMember) => m.kind === "agent" && m.screenOn;
  const rest = members.filter((m) => !opens(m));
  const all = narrow
    ? [
        ...members.filter(opens),
        ...raisedHands(rest),
        ...speakerOrder(
          rest.filter((m) => m.hand === null),
          spokeAt,
          me,
        ),
      ]
    : members;
  const tiles = [...all, ...joining];
  const { shown, more } = narrow ? capTiles(tiles, NARROW_CAP) : { shown: tiles, more: [] };
  const count = shown.length + (more.length ? 1 : 0);
  useScrollEdges(box, [count, strip], "x");
  // Unmeasured (not laid out yet, or nowhere to lay out), the stylesheet's own columns hold.
  const fit =
    !strip &&
    room &&
    room.width > 0 &&
    room.height > 0 &&
    (narrow
      ? fitSquares(room, count, room.gap)
      : fitTiles(room, count, { ratio: 16 / 9, gap: room.gap, minWidth: TILE_MIN }));
  const small = shown.filter((m) => m.identity !== main).length;
  const stripW =
    strip && room && room.width > 0 && small > 0
      ? beside
        ? fitTiles(room, small, { ratio: 16 / 9, gap: room.gap }).width
        : fitTiles({ width: room.width, height: STRIP_TILE_H }, small, {
            ratio: 16 / 9,
            gap: room.gap,
            minWidth: STRIP_TILE_MIN,
            minColumns: small,
          }).width
      : 0;
  return (
    <section
      ref={box}
      className={strip ? "call-stage__strip" : "call-grid"}
      aria-label={strip ? t("call.work.people") : undefined}
      data-call-tiles
      data-shape={narrow ? "square" : undefined}
      data-fit={fit ? "" : undefined}
      style={
        fit
          ? tileFitStyle(fit, room.gap)
          : stripW > 0
            ? ({ "--strip-tile-w": `${stripW}px` } as CSSProperties)
            : undefined
      }
    >
      {shown.map((m) => (
        <CallTile
          key={m.identity}
          member={m}
          me={m.kind === "person" && m.id === meId}
          voiceBackOn={back}
          plain={plain}
          small={strip && m.identity !== main}
          main={m.identity === main}
          onScreenLive={onScreenLive}
        />
      ))}
      {more.length > 0 && (
        <div className="call-tile-slot call-more-tile">
          <AvatarStack>
            {more.slice(0, 3).map((m) => (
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

/** An agent's live file on the stage; Open the file goes back to the conversation, the file beside it (a guest: its page). */
function StageWork({ channelId, work }: { channelId: string; work: CallWork }) {
  const openConversation = useOpenConversation();
  const guest = useIsGuest()(channelId);
  return (
    <FilePanelContext.Provider value={guest ? null : (fileId) => openConversation(channelId, fileId)}>
      <Suspense fallback={<div className="call-work" />}>
        <CallWorkView work={work} />
      </Suspense>
    </FilePanelContext.Provider>
  );
}

/**
 * The screen shared in the call that takes the main place (mine too): the newest someone asked for, else the newest an
 * agent opened by itself. Held across renders so an earlier one keeps its place. `live`: the agents whose screen has
 * its picture up; one still on its way waits on its own tile, or the big place would swap to a face.
 */
function useSharedScreen(channelId: string, live: readonly string[]): CallMember | null {
  const { org } = useOrg();
  const call = useChannelCall(org.id, channelId);
  const stage = useStageMembers(channelId).members;
  const members = stage.map((m) =>
    m.kind === "agent" && m.screenOn && !live.includes(m.identity) ? { ...m, screenOn: false } : m,
  );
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
  return stage.find((m) => m.identity === newest) ?? null;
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
  /**
   * False: the stage alone, as the recording view films it. A screen or a file there has the film's whole height, with
   * the people and the captions beside it: under it, they would leave its words too small to read.
   */
  controls?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const work = useStageWork(useStageLinger(useChannelCall(org.id, channelId)));
  const [live, setLive] = useState<readonly string[]>([]);
  const onScreenLive = useCallback(
    (identity: string, up: boolean) =>
      setLive((now) =>
        now.includes(identity) === up ? now : up ? [...now, identity] : now.filter((id) => id !== identity),
      ),
    [],
  );
  const screen = useSharedScreen(channelId, live);
  const captionsOn = useCallState((s) => s.captionsOn);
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
  const beside = !controls && Boolean(main ?? shownWork);
  const stage = (
    <section
      ref={setStageEl}
      className="call-stage"
      aria-label={t("call.stage")}
      data-work={shownWork ? "" : undefined}
      data-beside={beside ? "" : undefined}
      data-captions={beside && captionsOn ? "" : undefined}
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
          beside={beside}
          main={main?.identity ?? null}
          onScreenLive={onScreenLive}
        />
      </div>
      <CallCaptions stage={controls ? stageEl : null} film={!controls} />
      {controls && <CallControls />}
    </section>
  );
  // The recording view films the call as it goes: nothing there is pinned.
  return (
    <CallSeat>{controls ? <StagePin.Provider value={driven ? null : pin}>{stage}</StagePin.Provider> : stage}</CallSeat>
  );
}
