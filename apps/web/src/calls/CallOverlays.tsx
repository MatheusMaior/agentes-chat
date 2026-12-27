import { useChannelCall, useControlTakenOver, useDms } from "@agenteschat/client";
import { fitTiles } from "@agenteschat/client/lib/call-grid";
import {
  clampMini,
  MINI_CHROME,
  MINI_GAP,
  type MiniBox,
  miniFit,
  miniGrip,
  miniMax,
  miniStart,
  miniTileCount,
  resizeMini,
  snapMini,
} from "@agenteschat/client/lib/call-mini";
import { speakerOrder } from "@agenteschat/client/lib/call-room";
import { Avatar, agentGradient, Button, Dialog, DialogBody, DialogFooter } from "@agenteschat/ui";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { useRingTitle } from "@/lib/ring-title";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { useCallShown, useCallState, useCalls } from "./CallProvider";
import { CallControls, CallDrop, CallTime, useStageMembers } from "./CallStage";
import { CallSeat, CallTile, tileFitStyle, useCallName } from "./CallTile";
import { useConversationName, useIsDm, useIsGuest, useOpenCall } from "./conversation";
import { usePopOut } from "./pop-out";
import { RecordingBadge } from "./recording";
import { ringCameToThem } from "./ring-window";

/**
 * The call's faces in a small window: whoever speaks first, then who spoke last, as many as its size holds (`count`
 * when the window says), each a whole 16:9 face as big as the room under the bar allows.
 */
function MiniTiles({
  size,
  count,
  plain = false,
}: {
  size: { w: number; h: number };
  count?: number;
  plain?: boolean;
}) {
  const { members, joining } = useStageMembers(useCallState((s) => s.channelId) ?? "");
  const spokeAt = useCallState((s) => s.spokeAt);
  const me = `u:${useOrg().me.user.id}`;
  const shown = speakerOrder([...members, ...joining], spokeAt, me).slice(0, count ?? miniTileCount(size).count);
  if (shown.length === 0) return null;
  const fit = fitTiles({ width: size.w - MINI_CHROME.w, height: size.h - MINI_CHROME.h }, shown.length, {
    ratio: 16 / 9,
    gap: MINI_GAP,
  });
  return (
    <CallSeat>
      <div className="call-mini__tiles" data-call-tiles style={tileFitStyle(fit, MINI_GAP)}>
        {shown.map((m) => (
          <CallTile key={m.identity} member={m} me={m.identity === me} plain={plain} />
        ))}
      </div>
    </CallSeat>
  );
}

/**
 * The small window's bar: where the call is and how long on two short lines at its start, the mic, the camera and the
 * hand as one group in its middle, Leave at its end, every control the same size.
 */
function MiniBar() {
  const { t } = useTranslation();
  const channelId = useCallState((x) => x.channelId);
  const status = useCallState((x) => x.status);
  const startedAt = useCallState((x) => x.startedAt);
  const place = useConversationName()(channelId);
  return (
    <CallControls
      compact
      start={
        <span className="call-mini__who">
          <b title={place}>{place}</b>
          <span className="call-mini__time">
            {status === "connected" ? (
              <CallTime channelId={channelId ?? ""} since={startedAt} />
            ) : status === "reconnecting" ? (
              <CallDrop inline />
            ) : status === "lost" ? null : (
              <span className="call-clock">{t("call.connecting")}</span>
            )}
            {/* Its dot alone: the word and its time would wrap to a third line the bar has no room for. */}
            <RecordingBadge channelId={channelId} size="dot" />
          </span>
        </span>
      }
    />
  );
}

/**
 * What went wrong, on a plate over the foot of the faces. The call didn't come back: the words with Try again. Nobody
 * hears my microphone: the words alone, with Back to the call for the microphones to pick from.
 */
function MiniTrouble() {
  const { t } = useTranslation();
  const lost = useCallState((x) => x.status === "lost");
  const trouble = useCallState((x) => (x.status === "connected" ? x.micTrouble : null));
  if (!lost && !trouble) return null;
  return (
    <div className="call-mini__trouble">
      {trouble ? <p role="alert">{t(`call.micTrouble.${trouble}`)}</p> : <CallDrop inline />}
    </div>
  );
}

/** The window's own ways out, quiet in its top corner over the faces: pop it out, back to the call. */
function MiniCorner({ onPopOut, back }: { onPopOut?: () => void; back: { label: string; run: () => void } }) {
  const { t } = useTranslation();
  return (
    <div className="call-mini__corner ac-call-plate">
      {onPopOut && (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="external"
          aria-label={t("call.popOut")}
          title={t("call.popOut")}
          onClick={onPopOut}
        />
      )}
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon="expand"
        aria-label={back.label}
        title={back.label}
        onClick={back.run}
      />
    </div>
  );
}

/** Back to the call's own page. */
function useBackToCall() {
  const { t } = useTranslation();
  const channelId = useCallState((s) => s.channelId);
  const openCall = useOpenCall();
  return { label: t("call.back"), run: () => channelId && openCall(channelId) };
}

const view = () => ({ width: window.innerWidth, height: window.innerHeight });

function savedBox(): MiniBox {
  try {
    const raw = JSON.parse(storage.get(STORAGE_KEYS.callMini) ?? "null") as Partial<MiniBox> | null;
    if (raw && [raw.x, raw.y, raw.w, raw.h].every((n) => typeof n === "number" && Number.isFinite(n)))
      return clampMini(raw as MiniBox, view());
  } catch {}
  return miniStart(view());
}

/**
 * The call over the pages while the person reads elsewhere: dragged anywhere by its body and, let go, pulled to the
 * nearer side (into a corner near the top or the bottom); resized from the corner facing the page's middle, showing
 * more faces as it grows. Where it was left is kept for the next call.
 */
function FloatingMini({ onPopOut }: { onPopOut?: () => void }) {
  const { t } = useTranslation();
  const back = useBackToCall();
  const channelId = useCallState((s) => s.channelId);
  const place = useConversationName()(channelId);
  const guest = useCallState((s) => s.guest);
  const { members, joining } = useStageMembers(channelId ?? "");
  const people = members.length + joining.length;
  const [box, setBox] = useState(savedBox);
  const [moving, setMoving] = useState(false);
  const gesture = useRef<{ kind: "move" | "size"; x: number; y: number; from: MiniBox; at: MiniBox } | null>(null);
  const el = useRef<HTMLElement>(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  // Its height follows its faces, whatever the grip asked for: the box as it shows, kept whole on the page.
  const fitOf = (b: MiniBox) => miniFit(b.w, b.h, people, miniMax(view()).h);
  const placed = (b: MiniBox) => clampMini({ ...b, h: fitOf(b).h }, view());
  const shown = placed(box);
  const fitted = fitOf(box);
  const latest = useRef(placed);
  latest.current = placed;
  useEffect(() => {
    const fit = () => setBox((b) => snapMini(latest.current(b), view()));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const begin = (kind: "move" | "size") => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if (kind === "move" && e.target instanceof Element && e.target.closest("button, a, input, [role='menu']")) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    gesture.current = { kind, x: e.clientX, y: e.clientY, from: shown, at: shown };
    setMoving(true);
  };
  // Dragged, the window follows the pointer on the compositor (a transform), with nothing drawn again: a render per
  // pointer move of its tiles and cameras made the whole page stutter. Resized, its tiles relayout once a frame.
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (g.kind === "move") {
      g.at = clampMini({ ...g.from, x: g.from.x + dx, y: g.from.y + dy }, view());
      if (el.current) el.current.style.transform = `translate(${g.at.x - g.from.x}px, ${g.at.y - g.from.y}px)`;
      return;
    }
    // The grip asks for a size; the height then fits the rows of faces it comes nearest to, the far sides kept.
    const sized = resizeMini(g.from, dx, dy, view());
    const h = fitOf(sized).h;
    g.at = { ...sized, h, y: miniGrip(g.from, view()).top ? g.from.y + g.from.h - h : g.from.y };
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => setBox(g.at));
  };
  const end = () => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    cancelAnimationFrame(frame.current);
    const node = el.current;
    const next = snapMini(placed(g.at), view());
    if (node && g.kind === "move") {
      // Where it was let go, as its own place, before it glides to the side.
      node.style.left = `${g.at.x}px`;
      node.style.top = `${g.at.y}px`;
      node.style.transform = "";
      node.getBoundingClientRect();
      // Written here too: React skips a side that snaps back to its old value, which would keep the spot let go.
      delete node.dataset.moving;
      node.style.left = `${next.x}px`;
      node.style.top = `${next.y}px`;
    }
    setMoving(false);
    storage.set(STORAGE_KEYS.callMini, JSON.stringify(next));
    setBox(next);
  };
  const grip = miniGrip(shown, view());
  return (
    <aside
      ref={el}
      className="call-mini"
      aria-label={guest ? place : t("call.withName", { name: place })}
      data-moving={moving || undefined}
      style={{ left: shown.x, top: shown.y, width: shown.w, height: shown.h }}
      onPointerDown={begin("move")}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <MiniTiles size={shown} count={fitted.shown} plain />
      <MiniCorner onPopOut={onPopOut} back={back} />
      <MiniTrouble />
      <MiniBar />
      <span
        className="call-mini__grip"
        data-left={grip.left || undefined}
        data-top={grip.top || undefined}
        aria-hidden="true"
        onPointerDown={(e) => {
          e.stopPropagation();
          begin("size")(e);
        }}
      />
    </aside>
  );
}

/** `win`'s size, again as it is resized (`on`: while it matters). */
function useWindowSize(on: boolean, win: Window = window) {
  const [size, setSize] = useState({ w: win.innerWidth, h: win.innerHeight });
  useEffect(() => {
    if (!on) return;
    const fit = () => setSize({ w: win.innerWidth, h: win.innerHeight });
    fit();
    win.addEventListener("resize", fit);
    return () => win.removeEventListener("resize", fit);
  }, [on, win]);
  return size;
}

/** The call alone in a window of its own (the browser's call window): its faces and its bar fill it. */
function PoppedOut({ win }: { win: Window }) {
  const back = useBackToCall();
  const size = useWindowSize(true, win);
  return createPortal(
    <div className="call-mini call-mini--window">
      <MiniTiles size={size} plain />
      <MiniCorner back={back} />
      <MiniTrouble />
      <MiniBar />
    </div>,
    win.document.body,
  );
}

/**
 * The call while the person is away from it: in a window of its own once popped out (or by itself when they switch
 * tabs, where the browser offers it), the desktop app's window floating small and on top, or a small window over the
 * pages away from its conversation.
 */
function MiniCall() {
  const { t } = useTranslation();
  const calls = useCalls();
  const callId = useCallState((x) => x.callId);
  const channelId = useCallState((x) => x.channelId);
  const inCall = Boolean(calls && callId && channelId);
  const pop = usePopOut(inCall);
  const shownHere = useCallShown(channelId);
  const size = useWindowSize(pop.floating);
  if (!calls || !inCall) return null;
  if (pop.win) return <PoppedOut win={pop.win} />;
  if (pop.floating) {
    return (
      <div className="call-mini call-mini--window call-mini--float">
        <MiniTiles size={size} plain />
        <MiniCorner back={{ label: t("call.backToApp"), run: pop.close }} />
        <MiniTrouble />
        <MiniBar />
      </div>
    );
  }
  if (shownHere) return null;
  return <FloatingMini onPopOut={pop.kind ? () => void pop.open().catch(() => {}) : undefined} />;
}

/**
 * A call ringing me: the caller's face ringing (on its agent's sky), who and where (why, when an agent calls), then Decline (red, on the left) and
 * Answer (on the right), the two halves of the row at any width and in any language. Esc or a press outside silences
 * it on this device, the press only where the person was here already (`ringCameToThem`): only Decline declines. In a
 * workspace not on screen, by the names the ring brought.
 */
function RingDialog() {
  const { t } = useTranslation();
  const calls = useCalls();
  const name = useCallName();
  const place = useConversationName();
  const openCall = useOpenCall();
  const isDmOf = useIsDm();
  const isGuest = useIsGuest();
  const { org } = useOrg();
  const dms = useDms(org.id);
  const dir = useDirectory(org.id);
  const ring = calls?.ringing ?? null;
  const elsewhere = ring !== null && ring.orgId !== org.id;
  const known = Boolean(ring && place(ring.channelId));
  const refetchDms = dms.refetch;
  // A DM someone opened just to call me isn't in my list yet: read the list again, so Answer opens it by its name.
  useEffect(() => {
    if (ring && !elsewhere && !known) void refetchDms();
  }, [ring, elsewhere, known, refetchDms]);
  const who = ring ? ring.from.name || name(ring.from.kind, ring.from.id) : "";
  const title = ring ? t("call.ring.title", { name: who }) : null;
  useRingTitle(title);
  if (!calls || !ring || !title) return null;
  // A channel's ring says so (someone invited me to its call); one from a server from before is a DM's.
  const isDm = ring.kind ? ring.kind === "dm" : isDmOf(ring.channelId ?? "") || !known;
  const where = elsewhere
    ? t("call.ring.place", { place: ring.orgName })
    : !ring.channelId || isGuest(ring.channelId)
      ? t("call.guestName")
      : isDm || !known
        ? t("call.ring.dm")
        : t("call.ring.place", { place: place(ring.channelId) });
  const agent = ring.from.kind === "agent";
  // One of a workspace not on screen has the look its ring brought.
  const look = agent ? lookOf(dir.anyAgent(ring.from.id) ?? ring.from) : undefined;
  // An agent's reason takes the place of where, but for a workspace not on screen.
  const placed = !ring.why || elsewhere ? where : null;
  const said = [ring.why, placed].filter(Boolean);
  const [top, bottom] = agentGradient(look?.color ?? "sky");
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && calls.silenceRing()}
      ignoreOutside={ringCameToThem}
      title={title}
      description={said.join(". ")}
      size="sm"
      bare
    >
      <div className="call-ring">
        <div
          className="call-ring__face ac-ring-out"
          data-agent={agent || undefined}
          style={agent ? { background: `linear-gradient(${top}, ${bottom})` } : undefined}
        >
          {agent ? (
            <AgentAvatar agentId={ring.from.id} appearance={look} name={who} size="fill" framed={false} state="idle" />
          ) : elsewhere ? (
            <Avatar kind="person" name={who} imageUrl={ring.from.image} size="xl" />
          ) : (
            <PersonAvatar id={ring.from.id} name={who} size="xl" />
          )}
        </div>
        {/* The title and description again, seen: the dialog's own are for screen readers (`bare`). */}
        <div className="call-ring__words" aria-hidden="true">
          <b>{title}</b>
          {ring.why && <p>{ring.why}</p>}
          {placed && <span>{placed}</span>}
        </div>
      </div>
      <div className="call-ring__acts">
        <Button variant="danger" icon="leave" onClick={calls.decline}>
          {t("call.ring.decline")}
        </Button>
        <Button
          variant="primary"
          icon="call"
          onClick={() => void calls.answer((orgId, channelId) => openCall(channelId, orgId))}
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

/** Says who has control of an agent's computer now to whoever had it, once it was taken over from them in the call. */
function TakenOver() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const name = useCallName();
  const callId = useCallState((s) => s.callId);
  const channelId = useCallState((s) => s.channelId);
  const call = useChannelCall(org.id, callId ? channelId : null);
  useControlTakenOver(call, me.user.id, (agentId, userId) =>
    toast.show(t("call.control.takenOver", { person: name("person", userId), agent: name("agent", agentId) })),
  );
  return null;
}

/** Why a call I was a guest in ended: nothing else can say it, as its conversation, which does for the others, isn't mine. */
function GuestEnded() {
  const { t } = useTranslation();
  const toast = useToast();
  const ended = useCallState((s) => (s.guest && s.ended !== "left" ? s.ended : null));
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once, as it ends.
  useEffect(() => {
    if (ended) toast.show(t(`call.ended.${ended}`), "info");
  }, [ended]);
  return null;
}

/** Everything a call shows over the pages: the small window, a call ringing me, Still here?. */
export function CallOverlays() {
  const calls = useCalls();
  if (!calls) return null;
  return (
    <>
      <TakenOver />
      <GuestEnded />
      <MiniCall />
      <RingDialog />
      <StillHere />
    </>
  );
}
