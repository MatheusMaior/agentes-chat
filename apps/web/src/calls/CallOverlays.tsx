import { useDms } from "@agenteschat/client";
import { agentGradient, Button, Dialog, DialogBody, DialogFooter } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { useCallState, useCalls } from "./CallProvider";
import { CallControls, CallDrop } from "./CallStage";
import { CallTile, useCallName } from "./CallTile";
import { CallClock } from "./ConversationCall";
import { useConversationName, useIsDm, useOpenConversation } from "./conversation";

/** The call in a small window while the person reads elsewhere: the other side's face, mute, back, leave. */
function MiniCall() {
  const { t } = useTranslation();
  const calls = useCalls();
  const s = useCallState((x) => x);
  const open = useOpenConversation();
  const place = useConversationName()(s.channelId);
  if (!calls || !s.callId || !s.channelId || calls.shown.includes(s.channelId)) return null;
  const me = s.members.find((m) => m.kind === "person") ?? null;
  const other = s.members.find((m) => m.kind === "agent") ?? s.members.find((m) => m !== me) ?? me;
  return (
    <aside className="call-mini" aria-label={t("call.withName", { name: place })}>
      {other && (
        <div data-call-tiles>
          <CallTile member={other} />
        </div>
      )}
      <CallControls
        compact
        start={
          <span className="call-mini__who">
            <b>{place}</b>
            {s.status === "reconnecting" || s.status === "lost" ? (
              <CallDrop inline />
            ) : (
              <CallClock since={s.startedAt} />
            )}
          </span>
        }
        end={
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon={"expand"}
            aria-label={t("call.back")}
            title={t("call.back")}
            onClick={() => s.channelId && open(s.channelId)}
          />
        }
      />
    </aside>
  );
}

/**
 * A call ringing me: the caller's face ringing (on its agent's sky), who and where, then Decline (red, on the left) and
 * Answer (on the right), the two halves of the row at any width and in any language. Esc or a press outside declines.
 */
function RingDialog() {
  const { t } = useTranslation();
  const calls = useCalls();
  const name = useCallName();
  const place = useConversationName();
  const open = useOpenConversation();
  const isDmOf = useIsDm();
  const { org } = useOrg();
  const dms = useDms(org.id);
  const dir = useDirectory(org.id);
  const ring = calls?.ringing ?? null;
  const known = Boolean(ring && place(ring.channelId));
  const refetchDms = dms.refetch;
  // A DM someone opened just to call me isn't in my list yet: read the list again, so Answer opens it by its name.
  useEffect(() => {
    if (ring && !known) void refetchDms();
  }, [ring, known, refetchDms]);
  const navigate = useNavigate();
  if (!calls || !ring) return null;
  const who = name(ring.from.kind, ring.from.id);
  const isDm = isDmOf(ring.channelId) || !known;
  const title = t("call.ring.title", { name: who });
  const where = isDm ? t("call.ring.dm") : t("call.ring.place", { place: place(ring.channelId) });
  const agent = ring.from.kind === "agent";
  const [top, bottom] = agentGradient(lookOf(agent ? dir.anyAgent(ring.from.id) : undefined)?.color ?? "sky");
  // A ring is a DM's call: its DM opens by who calls, even one with no message yet, which no list has.
  const openRing = () =>
    known
      ? open(ring.channelId)
      : void navigate(
          ring.from.kind === "agent"
            ? { to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: ring.from.id } }
            : { to: "/org/$orgId/dm/person/$userId", params: { orgId: org.id, userId: ring.from.id } },
        );
  return (
    <Dialog open onOpenChange={(o) => !o && calls.decline()} title={title} size="sm" bare>
      <div className="call-ring">
        <div
          className="call-ring__face"
          data-agent={agent || undefined}
          style={agent ? { background: `linear-gradient(${top}, ${bottom})` } : undefined}
        >
          {agent ? (
            <AgentAvatar agentId={ring.from.id} name={who} size="fill" framed={false} state="idle" />
          ) : (
            <PersonAvatar id={ring.from.id} name={who} size="xl" />
          )}
        </div>
        {/* The title again, seen: the dialog's own is for screen readers (`bare`). */}
        <div className="call-ring__words">
          <b aria-hidden="true">{title}</b>
          <span>{where}</span>
        </div>
      </div>
      <div className="call-ring__acts">
        <Button variant="danger" icon="leave" onClick={calls.decline}>
          {t("call.ring.decline")}
        </Button>
        <Button
          variant="primary"
          icon="call"
          onClick={() => {
            openRing();
            void calls.answer();
          }}
        >
          {t("call.ring.answer")}
        </Button>
      </div>
    </Dialog>
  );
}

/** Alone and quiet for 4 minutes: "Still here?" with Stay; at 5 the call ends on its own. */
function StillHere() {
  const { t } = useTranslation();
  const calls = useCalls();
  const prompt = useCallState((s) => s.idle === "prompt" && s.callId !== null);
  if (!calls || !prompt) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && calls.stay()} title={t("call.stillHere.title")} size="sm">
      <DialogBody>
        <p>{t("call.stillHere.body")}</p>
      </DialogBody>
      <DialogFooter>
        <Button variant="danger" onClick={() => calls.leave()}>
          {t("call.leave")}
        </Button>
        <Button variant="primary" onClick={calls.stay}>
          {t("call.stillHere.stay")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Everything a call shows over the pages: the small window, a call ringing me, Still here?. */
export function CallOverlays() {
  const calls = useCalls();
  if (!calls) return null;
  return (
    <>
      <MiniCall />
      <RingDialog />
      <StillHere />
    </>
  );
}
