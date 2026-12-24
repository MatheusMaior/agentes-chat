import { useCallsTakeGuests, useChannelCall } from "@agenteschat/client";
import { seatedIn } from "@agenteschat/client/lib/call-seat";
import type { CallProblem } from "@agenteschat/client/lib/call-store";
import { AvatarStack, Button, CloseButton } from "@agenteschat/ui";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";
import { CallControls, CallDrop, CallTime, useCallSeats, useStageMembers } from "./CallStage";
import { useCallName } from "./CallTile";
import { useConversationName, useIsDm, useOpenCall } from "./conversation";
import { RecordingBadge } from "./recording";
import { MicTroubleNotice } from "./VoicePanel";

const PROBLEM_KEY = {
  mic_blocked: "call.problem.micBlocked",
  no_webrtc: "call.problem.noWebrtc",
  connect: "call.problem.connect",
  unavailable: "call.problem.off",
  service: "call.problem.service",
} as const satisfies Record<CallProblem, string>;

/** "Call with Ada" in a DM, the channel's name elsewhere. */
function useCallTitle(channelId: string) {
  const { t } = useTranslation();
  const name = useConversationName()(channelId);
  return useIsDm()(channelId) ? t("call.withName", { name }) : name;
}

/** Why the call didn't start or the mic is off, with its one way out. */
function CallProblemNotice({ problem, channelId }: { problem: CallProblem; channelId: string }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const inCall = useCallState((s) => s.callId !== null);
  if (!calls) return null;
  const action =
    problem === "no_webrtc" ? (
      <Button size="sm" asChild>
        <a href={window.location.href} target="_blank" rel="noreferrer">
          {t("call.problem.openBrowser")}
        </a>
      </Button>
    ) : problem === "unavailable" ? null : (
      <Button size="sm" onClick={() => (inCall ? calls.retryMic() : void calls.start(channelId))}>
        {t("call.problem.tryAgain")}
      </Button>
    );
  return (
    <div className="call-notice" role="alert">
      <p>{t(PROBLEM_KEY[problem])}</p>
      <div className="call-notice__acts">
        {action}
        <CloseButton onClick={calls.clearEnded} />
      </div>
    </div>
  );
}

/** The call in a compact bar over the conversation: who, how long, who is in it, my controls, open it, leave. */
/** Faces the call bar shows before "+N". */
const STRIP_FACES = 5;

/** Who is in the call, overlapping as every group of faces does, each named on hover and to a screen reader. */
export function StripFaces({
  faces,
}: {
  faces: { key: string; kind: "person" | "agent"; id: string; speaking?: boolean }[];
}) {
  const name = useCallName();
  if (faces.length === 0) return null;
  const more = faces.length - STRIP_FACES;
  return (
    <AvatarStack className="call-strip__faces">
      {faces.slice(0, STRIP_FACES).map((f) => (
        <ActorAvatar
          key={f.key}
          actor={{ type: f.kind, id: f.id }}
          name={name(f.kind, f.id)}
          title={name(f.kind, f.id)}
          labelled
          size="xs"
          speaking={f.speaking}
        />
      ))}
      {more > 0 && <span className="ac-avatar-stack__more">+{more}</span>}
    </AvatarStack>
  );
}

function CallStrip({ title, channelId }: { title: string; channelId: string }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const openCall = useOpenCall();
  const startedAt = useCallState((s) => s.startedAt);
  const status = useCallState((s) => s.status);
  const { members } = useStageMembers(channelId);
  const { ringing } = useCallSeats(channelId);
  if (!calls) return null;
  const count = members.length;
  // The conversation's header above already names it: the bar says how many are in the call. While it connects or
  // rings nobody else is known to be there, so the bar says that alone, with the faces the call says are there.
  return (
    <section className="call-strip" aria-label={title} data-channel={channelId}>
      <span className="call-strip__who">
        {count > 0 && status !== "connecting" && !ringing ? <b>{t("call.people", { count })}</b> : null}
        {status === "connected" ? (
          <CallTime channelId={channelId} since={startedAt} />
        ) : status === "connecting" ? (
          <span className="call-clock">{t("call.connecting")}</span>
        ) : (
          <CallDrop inline />
        )}
        <RecordingBadge channelId={channelId} size="sm" />
        <StripFaces
          faces={members.map((m) => ({
            key: m.identity,
            kind: m.kind,
            id: m.id,
            speaking: m.speaking || m.activity === "speaking",
          }))}
        />
      </span>
      <span className="call-strip__acts">
        <CallControls
          compact
          end={
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={"expand"}
              aria-label={t("call.expand")}
              title={t("call.expand")}
              onClick={() => openCall(channelId)}
            />
          }
        />
      </span>
    </section>
  );
}

/**
 * What a conversation shows about its call (ADR 0297): a bar while this tab is in it, whose Open goes to the call's own
 * page; someone else's call to join; why the last one ended, when that needs saying; a problem with its way out.
 * Nothing while no call goes on (the header's call button starts one), nor while calls are off for the workspace.
 * `voice`: the call's own page, which offers to start one.
 */
export function ConversationCall({ channelId, voice = false }: { channelId: string; voice?: boolean }) {
  const { t } = useTranslation();
  const openCall = useOpenCall();
  const { org, me } = useOrg();
  const calls = useCalls();
  const mine = useCallState((s) => s.channelId === channelId);
  const problem = useCallState((x) => x.problem);
  const here = useCallState((x) => x.callId !== null || x.status === "connecting");
  const endedWhy = useCallState((x) => x.ended);
  const unanswered = useCallState((x) => x.noAnswer);
  // Call again is what the line is for: a guest nobody can ring any more isn't named.
  const takesGuests = useCallsTakeGuests(org.id);
  const noAnswer = unanswered?.guest && !takesGuests ? null : unanswered;
  const name = useCallName();
  const live = useChannelCall(org.id, channelId, Boolean(calls?.available));
  const title = useCallTitle(channelId);
  const markShown = calls?.markShown;
  useEffect(() => markShown?.(channelId), [markShown, channelId]);
  if (!calls || (!calls.available && !mine)) return null;
  if (mine && problem) return <CallProblemNotice problem={problem} channelId={channelId} />;
  if (mine && here)
    return (
      <>
        <CallStrip title={title} channelId={channelId} />
        <MicTroubleNotice />
      </>
    );
  const join = (guestId?: string) => {
    openCall(channelId);
    void calls.start(channelId, guestId);
  };
  // Why it ended here, when that needs saying: moved to another device or taken out, always; ended for quiet or for
  // everyone, unless a call goes on here now. Never my own leaving: a call still going shows to join, with who is in it.
  const ended =
    mine && (endedWhy === "moved" || endedWhy === "removed" || ((endedWhy === "idle" || endedWhy === "ended") && !live))
      ? endedWhy
      : null;
  if (ended) {
    return (
      <div className="call-notice" role="status">
        <p>
          {noAnswer ? t("call.ended.noAnswer", { name: name(noAnswer.kind, noAnswer.id) }) : t(`call.ended.${ended}`)}
        </p>
        <div className="call-notice__acts">
          <Button size="sm" icon={"call"} onClick={() => join(noAnswer?.guest && noAnswer.id)}>
            {t(ended === "moved" ? "call.ended.joinHere" : "call.ended.again")}
          </Button>
          <CloseButton onClick={calls.clearEnded} />
        </div>
      </div>
    );
  }
  // Lodi in a meeting elsewhere: nobody joins that call from here, and its card in the conversation says it all.
  const outside = Boolean(live?.meetingId);
  if (!voice && (!live || outside)) return null;
  return (
    <section className="call-strip" aria-label={title}>
      <span className="call-strip__who">
        <b>{t(outside ? "callMeeting.busy" : live ? "call.inProgress" : "call.nobody")}</b>
        {live && <CallTime channelId={channelId} since={live.startedAt} />}
        {live && <RecordingBadge channelId={channelId} size="sm" />}
        <StripFaces faces={live ? seatedIn(live, me.user.id) : []} />
      </span>
      <span className="call-strip__acts">
        {!outside && (
          <Button size="sm" variant="primary" icon={"call"} onClick={() => join()}>
            {live ? t("call.join") : t("call.start")}
          </Button>
        )}
      </span>
    </section>
  );
}
