import {
  type DesktopViewState,
  useMutePersonInCall,
  useQuietAgentInCall,
  useRemoveAgentFromCall,
  useRemovePersonFromCall,
  useStopAgentScreenInCall,
} from "@agenteschat/client";
import { callAiSilent } from "@agenteschat/client/lib/call-ai";
import { NAME_WAIT_MS } from "@agenteschat/client/lib/call-card";
import { gazeToward } from "@agenteschat/client/lib/call-faces";
import { raisedHands, type TileFit } from "@agenteschat/client/lib/call-grid";
import { isAtWork } from "@agenteschat/client/lib/call-room";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { ConversationSeat } from "@agenteschat/client/lib/seat-context";
import {
  type AgentState,
  Button,
  CallTileSky,
  HandFace,
  CallTile as KitCallTile,
  MoreMenu,
  playAgentReaction,
  Skeleton,
  useDelayed,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import {
  type CSSProperties,
  createContext,
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { useOpenAgentPanel } from "@/components/agent-panel-context";
import { MenuEntries } from "@/components/DesktopMenus";
import { useOrg } from "@/components/org-context";
import { ProfileTrigger } from "@/components/ProfileCard";
import { useDirectory } from "@/hooks/useDirectory";
import { contextMenuHandler, type MenuEntry, tidy } from "@/lib/context-menu";
import { lookOf } from "@/lib/look";
import { useToast } from "@/lib/toast";
import { CallAiNotice } from "./CallAi";
import { useCallState, useCalls } from "./CallProvider";
import { MemberCamera } from "./MemberCamera";
import { useOfficeView } from "./office";
import { useScreenControl } from "./screen-control";
import { StageActs } from "./stage-work";
import { ZoomScreen } from "./ZoomScreen";

/** An agent's computer on its tile: the screen viewer loads only when an agent shares. */
const AgentScreen = lazy(() => import("./AgentScreen"));
/** Where a camera-off face looks while its hand is up: at the hand, up and to its right. */
const HAND_GAZE = [0.35, -0.35] as const;

/**
 * The tile pinned to the stage's main place by this person (a click on a tile, or its menu's Pin), as a meeting app's
 * pin: for them alone. Only the call's page gives one.
 */
export const StagePin = createContext<{ pinned: string | null; toggle: (identity: string) => void } | null>(null);

/**
 * Around the call's tiles: the screen the right hand shares there is the place it works in for this conversation
 * (`ConversationSeat`), never the viewer's own.
 */
export function CallSeat({ children }: { children: ReactNode }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const channelId = useCallState((s) => s.channelId) ?? "";
  const dm = useCallState((s) => s.kind === "dm");
  return (
    <ConversationSeat orgId={org.id} channelId={channelId} rightHandId={dir.agents.find(isRightHand)?.id} dm={dm}>
      {children}
    </ConversationSeat>
  );
}

/** The tiles' size and their rows' width, no wider than the fit's however much room is left beside them (calls.css). */
export const tileFitStyle = (fit: TileFit, gap: number) =>
  ({
    "--tile-w": `${fit.width}px`,
    "--tile-h": `${fit.height}px`,
    "--row-w": `${fit.columns * (fit.width + gap)}px`,
  }) as CSSProperties;

/** A participant's name as the workspace knows it. */
export function useCallName() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return (kind: "person" | "agent", id: string) =>
    kind === "agent"
      ? (dir.anyAgent(id)?.name ?? t("channel.unknownAgent"))
      : (dir.memberById.get(id)?.name ?? t("channel.unknownPerson"));
}

/** Whether a participant's name is still on its way: what shows it alone keeps its place with a bar meanwhile. */
export function useNaming(kind: "person" | "agent", id: string) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const unknown = !(kind === "agent" ? dir.anyAgent(id) : dir.memberById.get(id));
  const late = useDelayed(unknown, NAME_WAIT_MS);
  return unknown && !late;
}

/** A participant's name alone (a caption's, a row's), a bar in its place while it is on its way (`useNaming`). */
export function CallName({ kind, id }: { kind: "person" | "agent"; id: string }) {
  const name = useCallName()(kind, id);
  return useNaming(kind, id) ? <Skeleton width="8ch" style={{ display: "inline-block" }} /> : name;
}

const FACE_STATE: Record<NonNullable<CallMember["activity"]>, AgentState> = {
  listening: "idle",
  addressed: "idle",
  thinking: "thinking",
  working: "thinking",
  speaking: "writing",
};

/**
 * What can be done to someone in the call from their tile, by its right click and its ⋯: an agent stopped from
 * speaking (or let speak), its camera off or on and its screen off for everyone, muted for me, its profile, taken out
 * of the call; a person muted for me, their profile, taken out by owners and admins; my own hand. Only what the server
 * would allow shows. `takeScreen`: takes control of the computer its tile shows. Null for someone still being called,
 * except a guest I can take out: only that and their profile.
 */
export function useTileMenu(
  member: CallMember,
  name: string,
  profile: RefObject<HTMLSpanElement | null>,
  takeScreen: (() => void) | null = null,
) {
  const { t } = useTranslation();
  const calls = useCalls();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const navigate = useNavigate();
  const openPanel = useOpenAgentPanel();
  const callId = useCallState((s) => s.callId) ?? "";
  const callOrg = useCallState((s) => s.orgId) ?? org.id;
  const silenced = useCallState((s) => s.silenced.includes(member.identity));
  const quiet = useQuietAgentInCall(callOrg, callId);
  const removeAgent = useRemoveAgentFromCall(callOrg, callId);
  const removePerson = useRemovePersonFromCall(callOrg, callId);
  const mutePerson = useMutePersonInCall(callOrg, callId);
  const stopScreen = useStopAgentScreenInCall(callOrg, callId);
  const guest = useCallState((s) => s.guest);
  const host = member.kind === "person" && can(org, "manage_members");
  // Whoever is in the direct conversation takes out a guest of its call; a guest takes out nobody of theirs.
  const removes = member.kind === "agent" ? !guest : host || (member.guest === true && !guest);
  const pin = useContext(StagePin);
  const failed = (error: unknown) => toast.show(errorText(t, error));
  const mine = member.kind === "person" && member.id === me.user.id;
  if (member.waits && !(member.guest && removes)) return null;
  return (): MenuEntry[] => {
    if (!calls) return [];
    const head: MenuEntry[] = [
      { kind: "header", label: name },
      ...(member.guest ? ([{ kind: "header", label: t("call.guestMark"), plain: true }] satisfies MenuEntry[]) : []),
    ];
    const pinEntry: MenuEntry[] = pin
      ? [
          {
            kind: "item",
            id: "pin",
            label: pin.pinned === member.identity ? t("call.tile.unpin") : t("call.tile.pin"),
            icon: "pin",
            run: () => pin.toggle(member.identity),
          },
        ]
      : [];
    const agent = member.kind === "agent" ? dir.anyAgent(member.id) : undefined;
    const talks = member.kind === "agent" && agent?.canTalk !== false;
    const viewProfile: MenuEntry = {
      kind: "item",
      id: "profile",
      label: t("profile.viewProfile"),
      icon: member.kind === "agent" ? "agent" : "person",
      run: () =>
        member.kind === "agent"
          ? openPanel
            ? openPanel(member.id)
            : void navigate({ to: "/org/$orgId/agents/$agentId", params: { orgId: org.id, agentId: member.id } })
          : profile.current?.querySelector("button")?.click(),
    };
    if (mine) {
      return [
        ...head,
        {
          kind: "item",
          id: "hand",
          label: member.hand !== null ? t("call.tile.lowerHand") : t("call.raiseHand"),
          icon: "hand",
          run: calls.toggleHand,
        },
        ...pinEntry,
        viewProfile,
      ];
    }
    const removeEntry: MenuEntry = {
      kind: "item",
      id: "remove",
      label: t("call.tile.remove"),
      icon: "leave",
      danger: true,
      run: () => (member.kind === "agent" ? removeAgent : removePerson).mutate(member.id, { onError: failed }),
    };
    if (member.waits) return [...head, viewProfile, { kind: "separator" }, removeEntry];
    return tidy([
      ...head,
      ...(takeScreen
        ? ([
            { kind: "item", id: "control", label: t("desktop.takeover"), icon: "person", run: takeScreen },
          ] satisfies MenuEntry[])
        : []),
      ...(talks
        ? ([
            {
              kind: "item",
              id: "quiet",
              label: member.quiet ? t("call.tile.letSpeak") : t("call.tile.stopSpeaking"),
              icon: member.quiet ? "sound" : "stop",
              run: () => quiet.mutate({ agentId: member.id, quiet: !member.quiet }, { onError: failed }),
            },
          ] satisfies MenuEntry[])
        : []),
      ...(member.kind === "agent"
        ? ([
            {
              kind: "item",
              id: "camera",
              label: member.cameraOn ? t("call.cameraOffFor", { name }) : t("call.cameraOnFor", { name }),
              icon: member.cameraOn ? "cameraOff" : "camera",
              run: () => calls.setAgentCamera(member.id, !member.cameraOn),
            },
          ] satisfies MenuEntry[])
        : []),
      // Whatever its computer is doing, one that froze too: the screen leaves the call, not the computer.
      ...(member.kind === "agent" && member.screenOn
        ? ([
            {
              kind: "item",
              id: "screen",
              label: t("call.tile.stopScreen", { name }),
              icon: "screenShare",
              run: () => stopScreen.mutate(member.id, { onError: failed }),
            },
          ] satisfies MenuEntry[])
        : []),
      ...(host && member.micOn
        ? ([
            {
              kind: "item",
              id: "mute",
              label: t("call.tile.muteForAll"),
              icon: "micOff",
              run: () => mutePerson.mutate(member.id, { onError: failed }),
            },
          ] satisfies MenuEntry[])
        : []),
      ...pinEntry,
      {
        kind: "item",
        id: "silence",
        label: silenced ? t("call.tile.unmuteForMe") : t("call.tile.muteForMe"),
        icon: silenced ? "sound" : "mute",
        run: () => calls.silence(member.identity, !silenced),
      },
      viewProfile,
      { kind: "separator" },
      ...(removes && (talks || member.kind === "person") ? [removeEntry] : []),
    ]);
  };
}

/** Where this face looks: toward the tile of whom it looks at, straight out at me, or nowhere. */
function useGaze(self: HTMLElement | null, target: string | null | undefined, myIdentity: string) {
  const [gaze, setGaze] = useState<[number, number] | null>(null);
  useLayoutEffect(() => {
    if (!self || !target) return setGaze(null);
    if (target === myIdentity) return setGaze([0, 0]);
    const other = self
      .closest("[data-call-tiles]")
      ?.querySelector<HTMLElement>(`[data-call-identity="${CSS.escape(target)}"]`);
    setGaze(other ? gazeToward(self.getBoundingClientRect(), other.getBoundingClientRect()) : null);
  }, [self, target, myIdentity]);
  return gaze;
}

export interface CallTileProps {
  member: CallMember;
  /** This device's own tile. */
  me?: boolean;
  /** "January 1": when a capped voice comes back, said in the muted mark's tip. */
  voiceBackOn?: string;
  /** No menu: a window of its own, where the page's menus don't reach. */
  plain?: boolean;
  /** A small tile in the strip under live work: the face, the name, the ring and the hand, no chip but `ai`'s and "Ringing". */
  small?: boolean;
  /** The stage's main tile: as big as its room holds, a shared screen in its own shape. */
  main?: boolean;
  /** An agent's shared screen has its picture up on this tile (it keeps it through a drop), or no longer (the tile gone too). */
  onScreenLive?: (identity: string, live: boolean) => void;
}

/** One person or agent in the call, on the kit's tile: camera or live face, name, an agent's state, muted marks. */
export function CallTile({
  member,
  me = false,
  voiceBackOn = "",
  plain = false,
  small = false,
  main = false,
  onScreenLive,
}: CallTileProps) {
  const { t } = useTranslation();
  const calls = useCalls();
  /** Not in the call yet: nothing on the tile looks as if they could hear. */
  const joining = member.waits !== undefined;
  const { org, me: account } = useOrg();
  const dir = useDirectory(org.id);
  const driverName = useCallName();
  const name = driverName(member.kind, member.id);
  const naming = useNaming(member.kind, member.id);
  const face = useCallState((s) => s.faces[member.identity]);
  const status = useCallState((s) => s.status);
  // What only I can know of my own tile: my camera sends nothing, or my connection is poor.
  const myTrouble = useCallState((s) =>
    !me ? null : s.cameraStuck && s.cameraOn ? "cameraStuck" : s.poorLink ? "poorLink" : null,
  );
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  // Its AI can't answer anyone here: it follows nobody, and nothing says it thinks.
  const silent = !joining && callAiSilent(member.ai);
  const gaze = useGaze(box, silent ? null : face?.gaze, `u:${account.user.id}`);
  const video = useRef<HTMLVideoElement>(null);
  const showVideo = member.kind === "person" && (member.screenOn || member.cameraOn);
  const source = member.screenOn ? "screen" : "camera";
  useEffect(() => {
    const el = video.current;
    if (!showVideo || !el || !calls) return;
    return calls.attachVideo(member.identity, source, el);
  }, [calls, member.identity, showVideo, source]);
  // An agent's screen shows once its picture is live: while it opens (waking its computer can take a while) its camera
  // or face stays, never a dark tile. One this person may not watch leaves the face.
  const [screenView, setScreenView] = useState<DesktopViewState>("connecting");
  const agentScreen = member.kind === "agent" && member.screenOn && !joining;
  const showScreen = agentScreen && screenView === "live";
  // Shared again later, it opens anew: never live from the time before.
  useEffect(() => {
    if (!agentScreen) setScreenView("connecting");
  }, [agentScreen]);
  // Connecting says nothing: a screen on its way isn't up yet, and one that dropped is coming back.
  const screenUp = !agentScreen ? false : screenView === "connecting" ? null : screenView === "live";
  useEffect(() => {
    if (screenUp !== null) onScreenLive?.(member.identity, screenUp);
  }, [screenUp, onScreenLive, member.identity]);
  useEffect(() => () => onScreenLive?.(member.identity, false), [onScreenLive, member.identity]);
  const control = useScreenControl(member, { on: showScreen && !plain, main });
  const sharing = showScreen || (showVideo && source === "screen");
  // The shared screen's width over its height, once its picture says it.
  const [shape, setShape] = useState<number | null>(null);
  // Zoomed in where it is big enough to be read, for this person alone. In control, the presses and the wheel are the
  // computer's.
  const [zoomed, setZoomed] = useState(false);
  const zoom = {
    on: main && sharing && !plain && !control.mine,
    label: `${name}, ${t("call.roster.screen")}`,
    shape,
    onZoomed: setZoomed,
  };
  const readShape = (el: HTMLVideoElement) => {
    if (el.videoWidth && el.videoHeight) setShape(el.videoWidth / el.videoHeight);
  };
  const reactionKey = `call:${member.identity}`;
  const nod = face?.nodKey ?? 0;
  const amp = face?.nodAmp;
  useEffect(() => {
    if (nod > 0) playAgentReaction(reactionKey, "nod", amp);
  }, [nod, amp, reactionKey]);
  const pre = face?.speak === "pre";
  useEffect(() => {
    if (pre) playAgentReaction(reactionKey, "inhale");
  }, [pre, reactionKey]);
  const agent = member.kind === "agent" ? dir.anyAgent(member.id) : undefined;
  const color = lookOf(agent)?.color ?? "sky";
  const speaking = member.speaking || member.activity === "speaking";
  const state = member.waits
    ? member.waits === "calling"
      ? "ringing"
      : "connecting"
    : isAtWork(member.activity) && !silent
      ? (member.activity as "thinking" | "working")
      : member.activity === "speaking"
        ? "speaking"
        : member.kind === "agent"
          ? "listening"
          : undefined;
  // Speaking shows as the ring and listening is the rest state: only what the face can't say gets words.
  const chip = member.waits
    ? t(member.waits === "calling" ? "call.ringing" : "call.connecting")
    : myTrouble
      ? t(`call.tile.${myTrouble}`)
      : state === "thinking"
        ? t("call.chip.thinking")
        : state === "working"
          ? t("call.chip.working")
          : sharing
            ? t("call.roster.screen")
            : // One this person can't watch is said neither to open nor to be shared.
              agentScreen && screenView === "connecting"
              ? t("devices.screen.opening")
              : undefined;
  const muted =
    member.voice === "capped"
      ? t("call.capped", { name, date: voiceBackOn })
      : member.quiet
        ? t("call.quiet", { name })
        : (member.kind === "person" && !member.micOn && !joining) || (silent && !speaking)
          ? t("call.micOff")
          : undefined;
  const level = calls?.level(member.identity);
  const profile = useRef<HTMLSpanElement>(null);
  const menu = useTileMenu(member, name, profile, control.take);
  const silenced = useCallState((s) => s.silenced.includes(member.identity));
  // An agent's camera is on unless someone turned it off: its room (this call's, else its own) with its face in it.
  // Its shared screen takes the tile over it while the screen shows; one that can't show leaves the camera, never a
  // tile that looks as if the camera went off.
  const camera = member.kind === "agent" && member.cameraOn && !joining && !showScreen;
  const office = useOfficeView(member.identity);
  // Its raised hand's place in the line of hands, for its mark; its face looks at the hand while it waits.
  const handUp = member.hand !== null;
  const handPlace = useCallState((s) => raisedHands(s.members).findIndex((m) => m.identity === member.identity) + 1);
  const shown = me ? t("call.you") : name;
  const hand = handUp
    ? handPlace
      ? t("call.tile.handPlace", { name: shown, place: handPlace })
      : t("call.tile.handRaised", { name: shown })
    : undefined;
  const films = !useContext(StageActs);
  const screen = agentScreen ? (
    <Suspense fallback={null}>
      <AgentScreen
        agentId={member.id}
        name={name}
        driving={control.mine}
        by={control.by}
        forgets={films}
        onView={setScreenView}
        onShape={setShape}
      />
    </Suspense>
  ) : null;
  const agentCamera = camera ? (
    <MemberCamera member={member} name={name} agent={agent} face={face} level={level} gaze={gaze} office={office} />
  ) : null;
  const faceGaze: readonly [number, number] | null =
    handUp && member.activity !== "speaking" && member.activity !== "thinking" ? HAND_GAZE : gaze;
  const onMenu = plain || !menu ? undefined : contextMenuHandler(menu);
  const pin = useContext(StagePin);
  // In control, a press on the picture and every key are the computer's. One that zooms takes its own presses: the
  // tile's menu lets it go.
  const pickable = pin && !joining && !plain && !control.mine && !zoom.on;
  const inControl = control.mine
    ? t(control.shared ? "call.control.shared" : "call.control.alone")
    : control.by === account.user.id
      ? t("browser.live.inControl")
      : control.by
        ? t("desktop.sub.hidden", { person: driverName("person", control.by) })
        : undefined;
  // One button in one place: taking control turns it into Hand back, where the pointer and the focus already are.
  const act = control.handBack ?? (main && control.take ? { label: t("desktop.takeover"), run: control.take } : null);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the right click's menu; the tile's ⋯ is the keyboard way
    <div
      ref={setBox}
      className="call-tile-slot"
      data-call-identity={member.identity}
      data-own-menu={onMenu && ""}
      data-pinned={pin?.pinned === member.identity ? "" : undefined}
      data-main={main || undefined}
      data-sharing={sharing || undefined}
      data-act={act ? "" : undefined}
      style={shape ? ({ "--screen-shape": shape } as CSSProperties) : undefined}
      onContextMenu={onMenu}
      // An agent's screen is noVNC's canvas, which stops every right click on it: the tile's menu is taken before it.
      onContextMenuCapture={
        onMenu && agentScreen && !control.mine
          ? (e) => {
              if (e.target instanceof Element && e.target.closest(".call-agent-screen")) onMenu(e);
            }
          : undefined
      }
    >
      {member.kind === "person" && !plain && (
        // Where a person's profile card opens from the menu's "View profile": the tile's foot.
        <span ref={profile} className="call-tile-slot__profile">
          <ProfileTrigger actor={{ type: "person", id: member.id }} label={t("profile.of", { name })} decorative>
            <span />
          </ProfileTrigger>
        </span>
      )}
      <KitCallTile
        name={me ? t("call.you") : name}
        naming={naming && !me}
        state={state}
        chip={small && !joining ? undefined : chip}
        notice={
          member.ai && !joining ? (
            <CallAiNotice agentId={member.id} name={name} ai={member.ai} plain={plain} />
          ) : undefined
        }
        control={inControl}
        controlFace={
          control.by ? <PersonAvatar id={control.by} name={driverName("person", control.by)} size="xs" /> : undefined
        }
        footAction={
          act && (
            <Button
              size="sm"
              variant={control.mine ? "primary" : "default"}
              icon={control.mine ? "check" : "person"}
              loading={control.pending}
              onClick={act.run}
            >
              {act.label}
            </Button>
          )
        }
        speaking={speaking}
        color={member.kind === "agent" ? color : undefined}
        muted={muted}
        camera={member.cameraOn && !joining ? t("call.roster.camera") : undefined}
        dropped={
          member.waits === "calling"
            ? undefined
            : status === "connecting" || member.waits
              ? { words: t("call.connecting"), trying: true }
              : // A drop of mine: my own tile says so, and the call's line says Reconnecting for the rest. Someone else's
                // is on their tile.
                !me
                ? member.reconnecting
                  ? { words: t("call.reconnecting"), trying: true }
                  : undefined
                : status === "reconnecting"
                  ? { words: t("call.reconnecting"), trying: true }
                  : status === "lost"
                    ? { words: t("call.drop.lost"), trying: false }
                    : undefined
        }
        weak={member.weak && !member.reconnecting ? t("call.tile.weakLink", { name }) : undefined}
        silenced={silenced ? t("call.tile.mutedForYou") : undefined}
        hand={hand}
        handPlace={handPlace || undefined}
        handColor={member.kind === "agent" ? color : undefined}
        pick={
          pickable
            ? {
                label:
                  pin.pinned === member.identity
                    ? t("call.tile.unpinName", { name: shown })
                    : t("call.tile.pinName", { name: shown }),
                pressed: pin.pinned === member.identity,
                onPick: () => pin.toggle(member.identity),
              }
            : undefined
        }
        actions={
          plain || !menu || control.mine ? undefined : (
            <MoreMenu label={t("call.tile.actions", { name })} align="end">
              <MenuEntries entries={menu().filter((e) => e.kind !== "header" || e.plain)} />
            </MoreMenu>
          )
        }
        backdrop={
          // Under its camera the sky would draw for nobody.
          member.kind === "agent" && !camera ? <CallTileSky color={color} state={state} level={level} /> : undefined
        }
        video={
          showVideo ? (
            // Around a camera and a small tile too, off: a video in another box is a new one, black until it plays.
            <ZoomScreen {...zoom}>
              <video
                ref={video}
                autoPlay
                playsInline
                muted
                data-screen={source === "screen" || undefined}
                // The media sends it at its full size (`layerFor`).
                data-zoomed={zoomed || undefined}
                // On its first picture, and as the shared window changes size.
                onLoadedMetadata={(e) => readShape(e.currentTarget)}
                onResize={(e) => readShape(e.currentTarget)}
              />
            </ZoomScreen>
          ) : agentScreen || camera ? (
            // Its screen stays mounted (laid out, out of sight) while it can't show, so it keeps trying; the camera
            // stays in front until it does. Always this one box, whichever shows: a screen mounted again connects again.
            <div className="call-tile-stack">
              {agentCamera}
              {screen && (
                <div className="call-tile-stack__screen" data-behind={!showScreen || undefined}>
                  <ZoomScreen {...zoom}>{screen}</ZoomScreen>
                </div>
              )}
            </div>
          ) : undefined
        }
        // Mounted while it can't show too, so it keeps trying; the face stays in front until it does.
        videoHidden={agentScreen && !showScreen && !camera}
        foot={sharing ? "under" : "over"}
        face={
          member.kind === "agent" ? (
            <HandFace up={handUp} color={color}>
              <AgentAvatar
                agentId={member.id}
                name={name}
                size="fill"
                framed={false}
                state={member.activity && !silent ? FACE_STATE[member.activity] : "idle"}
                reactionKey={reactionKey}
                level={level}
                gaze={faceGaze}
                expression={face && face.happyUntil > Date.now() ? "happy" : undefined}
              />
            </HandFace>
          ) : (
            <PersonAvatar id={member.id} name={name} size="fill" {...(naming ? { initials: "" } : {})} />
          )
        }
      />
    </div>
  );
}
