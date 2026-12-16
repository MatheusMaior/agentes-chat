import { useAgents, useChannelCall, useInviteAgentToCall } from "@agenteschat/client";
import { callIdentity, parseCallIdentity, voiceBackDate } from "@agenteschat/client/lib/call-card";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { nearBottom } from "@agenteschat/client/lib/chat";
import { errorText } from "@agenteschat/client/lib/errors";
import { dateFormat } from "@agenteschat/client/lib/format";
import { taskClock } from "@agenteschat/client/lib/task-manager";
import {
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
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AgentAvatar } from "@/components/AgentAvatar";
import { LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useCallState, useCalls } from "./CallProvider";
import { CallTile, useCallName } from "./CallTile";
import { screenShareSupported } from "./media";

/** "January 1": when voice comes back, in the reader's language. */
export function useVoiceBackOn(): string {
  const { i18n } = useTranslation();
  return useMemo(
    () =>
      dateFormat(i18n.language, { month: "long", day: "numeric", timeZone: "UTC" }).format(voiceBackDate(new Date())),
    [i18n.language],
  );
}

/** Who shows on the stage: the room's people and agents, then agents still waiting for a voice. */
export function useStageMembers(channelId: string): { members: CallMember[]; joining: CallMember[] } {
  const { org } = useOrg();
  const members = useCallState((s) => s.members);
  const call = useChannelCall(org.id, channelId);
  return useMemo(() => {
    const inRoom = new Set(members.map((m) => m.identity));
    const joining = (call?.participants ?? [])
      .filter((p) => p.kind === "agent" && p.state === "joining" && !inRoom.has(callIdentity("agent", p.id)))
      .map<CallMember>((p) => ({
        identity: callIdentity("agent", p.id),
        kind: "agent",
        id: p.id,
        speaking: false,
        micOn: false,
        cameraOn: false,
        screenOn: false,
        activity: null,
        voice: p.voice,
      }));
    return { members, joining };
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
    </ScrollArea>
  );
}

/**
 * Invite an agent: the workspace's agents not in the call yet, with a search, each the kit's list row (its face, its
 * name and role) as in "Pick agents". A row invites; while it does, every row is off and the inviting one shows the
 * kit's loader after its words, where nothing moves. The server checks who may call which.
 */
function InviteAgentDialog({
  callId,
  present,
  open,
  onOpenChange,
}: {
  callId: string;
  present: Set<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const agents = useAgents(org.id);
  const invite = useInviteAgentToCall(org.id, callId);
  const [query, setQuery] = useState("");
  const choices = (agents.data ?? []).filter((a) => a.listed !== false && !present.has(a.id));
  const shown = choices.filter((a) => matchesWords(`${a.name} ${a.role}`, query));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("call.invite")} closeLabel={t("common.close")}>
      {agents.isLoading ? (
        <DialogBody>
          <LoadingList count={3} />
        </DialogBody>
      ) : (
        <Locked when={invite.isPending}>
          <DialogSearchList
            search={choices.length > 0}
            query={query}
            onQueryChange={setQuery}
            searchLabel={t("agentPicker.search")}
            searchPlaceholder={t("agentPicker.search")}
            listLabel={t("agentPicker.list")}
            isEmpty={shown.length === 0}
            emptyText={choices.length === 0 ? t("call.inviteNone") : t("agentPicker.empty", { q: query.trim() })}
          >
            <div className="call-invite">
              {shown.map((a) => (
                <MediaRowButton
                  key={a.id}
                  face={<AgentAvatar agentId={a.id} name={a.name} size="sm" />}
                  name={a.name}
                  meta={a.role || undefined}
                  busy={invite.isPending && invite.variables === a.id}
                  onClick={() =>
                    invite.mutate(a.id, {
                      onSuccess: () => onOpenChange(false),
                      onError: (error) => toast.show(errorText(t, error)),
                    })
                  }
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
  const [inviting, setInviting] = useState(false);
  if (!calls || !s.callId) return null;
  const hasAgent = s.members.some((m) => m.kind === "agent");
  const present = new Set(s.members.filter((m) => m.kind === "agent").map((m) => m.id));
  return (
    <>
      <KitCallControls
        size={compact ? "sm" : "md"}
        start={start}
        end={end}
        words={{
          mute: t("call.mute"),
          cameraOff: t("call.cameraOff"),
          share: t("call.shareOn"),
          captions: t("call.captions"),
          invite: t("call.invite"),
          leave: t("call.leave"),
        }}
        muted={!s.micOn}
        onMute={calls.toggleMic}
        cameraOff={compact ? undefined : !s.cameraOn}
        onCamera={compact ? undefined : calls.toggleCamera}
        sharing={compact ? undefined : s.screenOn}
        onShare={compact || !screenShareSupported() ? undefined : calls.toggleScreen}
        captions={hasAgent ? s.captionsOn : undefined}
        onCaptions={hasAgent ? calls.toggleCaptions : undefined}
        onInvite={compact ? undefined : () => setInviting(true)}
        onLeave={() => calls.leave()}
        leaving={s.status === "connecting"}
      />
      {inviting && <InviteAgentDialog callId={s.callId} present={present} open={inviting} onOpenChange={setInviting} />}
    </>
  );
}

/** The call open in its conversation: every tile, captions over them, the controls under them. */
export function CallStage({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { members, joining } = useStageMembers(channelId);
  const status = useCallState((s) => s.status);
  const me = useOrg().me.user.id;
  const back = useVoiceBackOn();
  const count = members.length + joining.length;
  return (
    <section className="call-stage" aria-label={t("call.stage")} data-count={Math.min(count, 9)}>
      {status === "connecting" && (
        <p className="call-stage__status" role="status">
          {t("call.connecting")}
        </p>
      )}
      <CallDrop />
      <div className="call-stage__tiles" data-call-tiles>
        {members.map((m) => (
          <CallTile key={m.identity} member={m} me={m.kind === "person" && m.id === me} voiceBackOn={back} />
        ))}
        {joining.map((m) => (
          <CallTile key={m.identity} member={m} joining voiceBackOn={back} />
        ))}
      </div>
      <CallCaptions />
      <CallControls />
    </section>
  );
}
