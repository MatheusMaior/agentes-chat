import {
  type DesktopViewState,
  useMutePersonInCall,
  useQuietAgentInCall,
  useRemoveAgentFromCall,
  useRemovePersonFromCall,
} from "@agenteschat/client";
import { gazeToward } from "@agenteschat/client/lib/call-faces";
import { raisedHands } from "@agenteschat/client/lib/call-grid";
import { isAtWork } from "@agenteschat/client/lib/call-room";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { cameraSceneName } from "@agenteschat/client/lib/camera";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import {
  AgentCamera,
  type AgentState,
  CallTileSky,
  cameraSceneMeta,
  HandFace,
  CallTile as KitCallTile,
  MoreMenu,
  playAgentReaction,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { lazy, type RefObject, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { recorderHandle } from "@/recorder/handle";
import { useCallState, useCalls } from "./CallProvider";
import { useOfficeView } from "./office";

/** An agent's computer on its tile: the screen viewer loads only when an agent shares. */
const AgentScreen = lazy(() => import("./AgentScreen"));
/** Where a camera-off face looks while its hand is up: at the hand, up and to its right. */
const HAND_GAZE = [0.35, -0.35] as const;
/** A reaction older than this doesn't play on a camera that shows only now (turned on, scrolled to). */
const REACTION_FRESH_MS = 3000;

/** A small number per agent, so two cameras never move in step. */
const seedOf = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 997;
  return h / 97;
};

/** A participant's name as the workspace knows it. */
export function useCallName() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return (kind: "person" | "agent", id: string) =>
    (kind === "agent" ? dir.anyAgent(id)?.name : dir.memberById.get(id)?.name) ?? t("channel.unknownPerson");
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
 * speaking (or let speak), its camera off or on for everyone, muted for me, its profile, taken out of the call; a person muted for me, their profile, taken
 * out by owners and admins; my own hand. Only what the server would allow shows.
 */
export function useTileMenu(member: CallMember, name: string, profile: RefObject<HTMLSpanElement | null>) {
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
  const host = member.kind === "person" && can(org, "manage_members");
  const failed = (error: unknown) => toast.show(errorText(t, error));
  const mine = member.kind === "person" && member.id === me.user.id;
  return (): MenuEntry[] => {
    if (!calls) return [];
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
        { kind: "header", label: name },
        {
          kind: "item",
          id: "hand",
          label: member.hand !== null ? t("call.tile.lowerHand") : t("call.raiseHand"),
          icon: "hand",
          run: calls.toggleHand,
        },
        viewProfile,
      ];
    }
    return tidy([
      { kind: "header", label: name },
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
      {
        kind: "item",
        id: "silence",
        label: silenced ? t("call.tile.unmuteForMe") : t("call.tile.muteForMe"),
        icon: silenced ? "sound" : "mute",
        run: () => calls.silence(member.identity, !silenced),
      },
      viewProfile,
      { kind: "separator" },
      ...(talks
        ? ([
            {
              kind: "item",
              id: "remove",
              label: t("call.tile.remove"),
              icon: "leave",
              danger: true,
              run: () => removeAgent.mutate(member.id, { onError: failed }),
            },
          ] satisfies MenuEntry[])
        : host
          ? ([
              {
                kind: "item",
                id: "remove",
                label: t("call.tile.remove"),
                icon: "leave",
                danger: true,
                run: () => removePerson.mutate(member.id, { onError: failed }),
              },
            ] satisfies MenuEntry[])
          : []),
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
  /** An agent waiting for a free voice ("{name} will join in a moment"), or a person the call rings ("Ringing"). */
  joining?: boolean;
  /** "January 1": when a capped voice comes back, said in the muted mark's tip. */
  voiceBackOn?: string;
  /** No menu: a window of its own, where the page's menus don't reach. */
  plain?: boolean;
  /** A small tile in the strip under live work: the face, the name, the ring and the hand, no chip. */
  small?: boolean;
}

/** One person or agent in the call, on the kit's tile: camera or live face, name, an agent's state, muted marks. */
export function CallTile({
  member,
  me = false,
  joining = false,
  voiceBackOn = "",
  plain = false,
  small = false,
}: CallTileProps) {
  const { t } = useTranslation();
  const calls = useCalls();
  const { org, me: account } = useOrg();
  const dir = useDirectory(org.id);
  const name = useCallName()(member.kind, member.id);
  const face = useCallState((s) => s.faces[member.identity]);
  const status = useCallState((s) => s.status);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const gaze = useGaze(box, face?.gaze, `u:${account.user.id}`);
  const video = useRef<HTMLVideoElement>(null);
  const showVideo = member.kind === "person" && (member.screenOn || member.cameraOn);
  const source = member.screenOn ? "screen" : "camera";
  useEffect(() => {
    const el = video.current;
    if (!showVideo || !el || !calls) return;
    return calls.attachVideo(member.identity, source, el);
  }, [calls, member.identity, showVideo, source]);
  // An agent's screen shows while it opens and once live; one this person may not watch leaves the face.
  const [screenView, setScreenView] = useState<DesktopViewState>("connecting");
  // The recording view has no session to open an agent's computer with: it films the agent's face, with its chip.
  const agentScreen = member.kind === "agent" && member.screenOn && !joining && !recorderHandle();
  const showScreen = agentScreen && (screenView === "connecting" || screenView === "live");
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
  const state = joining
    ? "joining"
    : isAtWork(member.activity)
      ? (member.activity as "thinking" | "working")
      : member.activity === "speaking"
        ? "speaking"
        : member.kind === "agent"
          ? "listening"
          : undefined;
  // Speaking shows as the ring and listening is the rest state: only what the face can't say gets words.
  const chip = joining
    ? member.kind === "person"
      ? t("call.ringing")
      : t("call.joiningSoon", { name })
    : state === "thinking"
      ? t("call.chip.thinking")
      : state === "working"
        ? t("call.chip.working")
        : member.screenOn
          ? t("call.sharing", { name: me ? t("call.you") : name })
          : undefined;
  const muted =
    member.voice === "capped"
      ? t("call.capped", { name, date: voiceBackOn })
      : member.quiet
        ? t("call.quiet", { name })
        : member.kind === "person" && !member.micOn && !joining
          ? t("call.micOff")
          : undefined;
  const level = calls?.level(member.identity);
  const profile = useRef<HTMLSpanElement>(null);
  const menu = useTileMenu(member, name, profile);
  const silenced = useCallState((s) => s.silenced.includes(member.identity));
  // An agent's camera is on unless someone turned it off: its room (this call's, else its own) with its face in it.
  // Its shared screen takes the tile over it.
  const camera = member.kind === "agent" && member.cameraOn && !joining && !agentScreen;
  const scene = cameraSceneMeta(member.scene) ?? cameraSceneMeta(agent?.cameraScene);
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
  const faceGaze: readonly [number, number] | null =
    handUp && member.activity !== "speaking" && member.activity !== "thinking" ? HAND_GAZE : gaze;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the right click's menu; the tile's ⋯ is the keyboard way
    <div
      ref={setBox}
      className="call-tile-slot"
      data-call-identity={member.identity}
      data-own-menu={joining || plain ? undefined : ""}
      onContextMenu={joining || plain ? undefined : contextMenuHandler(menu)}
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
        state={state}
        chip={small ? undefined : chip}
        speaking={speaking}
        color={member.kind === "agent" ? color : undefined}
        muted={muted}
        camera={member.cameraOn && !joining ? t("call.roster.camera") : undefined}
        dropped={
          status === "reconnecting"
            ? { words: t("call.reconnecting"), trying: true }
            : status === "lost"
              ? { words: t("call.drop.lost"), trying: false }
              : undefined
        }
        silenced={silenced ? t("call.tile.mutedForYou") : undefined}
        hand={hand}
        handPlace={handPlace || undefined}
        handColor={member.kind === "agent" ? color : undefined}
        actions={
          joining || plain ? undefined : (
            <MoreMenu label={t("call.tile.actions", { name })} align="end">
              <MenuEntries entries={menu().filter((e) => e.kind !== "header")} />
            </MoreMenu>
          )
        }
        backdrop={
          // Under its camera the sky would draw for nobody.
          member.kind === "agent" && !camera ? <CallTileSky color={color} state={state} level={level} /> : undefined
        }
        video={
          showVideo ? (
            <video ref={video} autoPlay playsInline muted />
          ) : agentScreen ? (
            <Suspense fallback={null}>
              <AgentScreen agentId={member.id} name={name} onView={setScreenView} />
            </Suspense>
          ) : camera ? (
            <AgentCamera
              scene={scene?.id ?? "office"}
              color={color}
              eyes={lookOf(agent)?.eyes}
              seed={seedOf(member.id)}
              mode={
                member.activity === "thinking" ? "thinking" : member.activity === "speaking" ? "speaking" : "listening"
              }
              level={level}
              gaze={gaze}
              handUp={handUp}
              office={office}
              nodKey={face?.nodKey}
              nodAmp={face?.nodAmp}
              reaction={face?.reaction && Date.now() - face.reaction.at < REACTION_FRESH_MS ? face.reaction : null}
              label={t("call.cameraOf", { name, scene: cameraSceneName(t, scene?.id) })}
            />
          ) : undefined
        }
        // Mounted while it can't show too, so it keeps trying; the face stays in front until it does.
        videoHidden={agentScreen && !showScreen}
        face={
          member.kind === "agent" ? (
            <HandFace up={handUp} color={color}>
              <AgentAvatar
                agentId={member.id}
                name={name}
                size="fill"
                framed={false}
                state={joining ? "waiting" : member.activity ? FACE_STATE[member.activity] : "idle"}
                reactionKey={reactionKey}
                level={level}
                gaze={faceGaze}
                expression={face && face.happyUntil > Date.now() ? "happy" : undefined}
              />
            </HandFace>
          ) : (
            <PersonAvatar id={member.id} name={name} size="fill" />
          )
        }
      />
    </div>
  );
}
