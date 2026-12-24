import type { DesktopMode, DesktopOpenWhy, DesktopViewState, Edition, Machine } from "@agenteschat/client";
import {
  ApiError,
  askControlWords,
  captchaSolvingSince,
  DESKTOP_CLOSE,
  DESKTOP_SLOW_MS,
  desktopCloseState,
  desktopMode,
  desktopOpenFailed,
  desktopRetryMs,
  desktopSocketUrl,
  desktopStatusState,
  desktopSwitch,
  PERSON_POINTER_MS,
  personPointerFrame,
  useBrowserHandoffMutations,
  useCaptchaFor,
  useDesktopStatus,
} from "@agenteschat/client";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { quoteExcerpt } from "@agenteschat/client/lib/reply";
import { screenId } from "@agenteschat/client/lib/seat";
import { useSeat } from "@agenteschat/client/lib/seat-context";
import { Button, cx, Icon } from "@agenteschat/ui";
import type RFB from "@novnc/novnc";
import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useDirectory } from "@/hooks/useDirectory";
import { matchesNow, TOUCH, useMatchMedia } from "@/hooks/useMatchMedia";
import { holdReload } from "@/lib/app-version";
import { heldPicture, holdImage, holdPicture, liveCanvas, pictureOf, showsPicture } from "@/lib/canvas";
import { useSaid } from "@/lib/toast";
import { SocketFactoryContext, useDesktopPointer } from "@/realtime/context";
import { withAgentFace } from "../AgentAvatar";
import { AgentCursor } from "../browser/AgentCursor";
import { Cover } from "../browser/Cover";
import { AskActions, HandBackFoot, TakeOnPicture, useAskControl } from "../computer/control";
import { CantShowCover, ScreenNotice } from "../computer/covers";
import { Egress } from "../computer/Egress";
import { DialogFoot, DialogHead, FullButton, useDialogHead, useSayFailed } from "../computer/head";
import { useOrg } from "../org-context";
import { colorOf } from "../Sky";
import { DesktopLink } from "./link";
import { desktopEncoding, networkInfo } from "./quality";
import { useScreenKeys } from "./screen-keys";
import "../browser/browser.css";
import "./desktop.css";

/** Its state settles: live, or only a person's own step changes it. */
const SETTLED: DesktopViewState[] = ["live", "forbidden", "unavailable", "outdated", "ended", "noRoom"];

/**
 * "Live" waits for the screen's first picture: one that just started is black for a few seconds, until its desktop
 * draws. How often it's looked at, and how long at most before it's shown as it is (a screen black for good). The
 * cover over the screen takes the person's clicks until then: looked at often, it lifts as the picture comes.
 */
const PICTURE_POLL_MS = 50;
const PICTURE_WAIT_MS = 10_000;
/**
 * Handing back opens the screen again as a watcher, on a new socket or the same one switched. Its last picture stays
 * over the new connection, dimmed under "Devolvendo ao…", until that one draws (`holdPicture`), so the hand back never
 * shows the cold "Abrindo…" and the head says watching as soon as the server does. Taking control holds the picture
 * too, under "Assumindo o controle…" for as long as control takes to open: noVNC drops keys, clicks and pastes until
 * its connection opens, so the picture must never look ready meanwhile. Once it opens, the picture stays clear until
 * control draws, and the pointer goes through it: a first click waits for nothing more than a first key. The page's
 * last picture comes over the same way when the dialog switches from it to the screen (`DialogHeadSlots.picture`).
 */
/** A stream that changes mode in place and hasn't this long after the mode changed opens again in the new one. */
const SWITCH_WAIT_MS = 3_000;
/** A browser card's screen (`preview`) opens again this many times after drops, then the card shows frames. */
const PREVIEW_RETRIES = 3;
/**
 * A browser card's screen as it last showed, per screen (`screenId`): the card moves under the run's newest message as the run
 * waits, writes and replies, each move a new card, and the next one opens over this picture (as a hand back does)
 * instead of the cold "Abrindo…" cover. Only this recent: an older picture would show a page long gone.
 */
const cardScreens = new Map<string, { src: string; at: number }>();
const CARD_SCREEN_KEPT_MS = 60_000;
const keptCardScreen = (screen: string) => {
  const kept = cardScreens.get(screen);
  return kept && Date.now() - kept.at < CARD_SCREEN_KEPT_MS ? kept.src : null;
};

/**
 * An agent's screen, live (ADR 0058), as the computer dialog's stage: noVNC on a socket of its own, which
 * starts a screen that isn't running. Watching is view-only at quality 3; in control (the screen's own
 * handoff is this person's) it takes the pointer and the keys at quality 6, with the person's own copy and
 * paste (`useScreenKeys`). While someone else is in control the screen stays hidden; it opens again by itself
 * after drops, restarts and hand backs. Its sub-line and actions go in the dialog's head.
 *
 * `preview`: the browser card's view of the screen its browser runs on (ADR 0058 §7): watching only, the whole
 * screen in the card, no question, notice or control, and no wait of its own on a screen it can't show: its state
 * goes to `onView`, and the card shows its browser's frames instead.
 *
 * `tile`: a call's tile (ADR 0298), the card's view of it (`preview`) but while this person is in control there: then
 * the screen alone takes their pointer and keys, the tile has Hand back, and a drop keeps the last picture under
 * "Reconnecting…". Taking and handing back switch `preview` on the one view, so its picture stays through both.
 */
export function DesktopView({
  agentId,
  name,
  computer,
  edition,
  machine,
  canTakeOver,
  working = false,
  onTakeBrowser,
  onSettled,
  onHeld,
  preview = false,
  wake = !preview,
  forgets = false,
  onView,
  tile = false,
  cursor,
}: {
  agentId: string;
  name: string;
  /** The computer's name ("O Mac mini já mostra o máximo de telas…"). */
  computer: string;
  edition: Edition;
  /** The agent's computer, for the fix of a screen that can't show (its admins and whoever paired it). */
  machine: Machine | null;
  /** Take control may show: no hold, pause or request waiting (the server still decides who may). */
  canTakeOver: boolean;
  working?: boolean;
  /** Whoever may take over the agent's browser but not its screen takes the browser instead. */
  onTakeBrowser?: () => void;
  /** The person handed back or said it couldn't be done. */
  onSettled?: () => void;
  /** Whether the held cover shows (the agent held and its screen not running), for the dialog's own pause line. */
  onHeld?: (held: boolean) => void;
  /** A browser card's view: watch only, never started by it (ADR 0058 §7). */
  preview?: boolean;
  /**
   * It opens the computer, waking one in standby (a preview never does by default): an agent showing its screen in a
   * call, where nobody else would wake it.
   */
  wake?: boolean;
  /** Never opens over the last picture this page had of the screen (`cardScreens`), nor leaves one. */
  forgets?: boolean;
  /** What it shows, on every change (the card goes back to frames on one it can't show). */
  onView?: (state: DesktopViewState) => void;
  /** On a call's tile. */
  tile?: boolean;
  /** Over the screen in place of the agent's cursor (null: none): who is in control of it from the call. */
  cursor?: ReactNode;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const head = useDialogHead();
  const sayFailed = useSayFailed();
  const createSocket = useContext(SocketFactoryContext);
  const actions = useBrowserHandoffMutations(org.id);
  const g = agentGrammar(name);
  const color = colorOf(dir.agentById.get(agentId));
  // The right hand's shared place when the view is inside one of it (the dialog opened for it).
  const seat = useSeat(agentId);
  const shownScreen = screenId(agentId, seat);
  const [view, setView] = useState<DesktopViewState>(() =>
    preview && !forgets && keptCardScreen(shownScreen) ? "live" : "connecting",
  );
  // A card's screen opening over the picture the card before it left (`cardScreens`): no hand back is going on.
  const resumed = useRef(false);
  const pointer = useDesktopPointer(agentId);
  // The agent's automatic verification: its cursor says so while it solves (on the card, the dialog and in a call).
  const solving = captchaSolvingSince(useCaptchaFor({ agentId }));
  const [round, setRound] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  // Why it hasn't opened yet (the last failed try), whether it took long, since when it opens, and Tentar de novo's count.
  const [why, setWhy] = useState<DesktopOpenWhy | null>(null);
  const [slow, setSlow] = useState(false);
  const since = useRef(Date.now());
  const [fresh, setFresh] = useState(0);
  // Control opening over the last picture it watched, or watching again over the last one in control.
  const [taking, setTaking] = useState(false);
  const [returning, setReturning] = useState(false);
  const [backNote, setBackNote] = useState("");
  const screenRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);
  const keysRef = useRef<HTMLTextAreaElement>(null);
  const touch = useMatchMedia(TOUCH);
  const [typing, setTyping] = useState(false);
  const attempts = useRef(0);
  // Nothing says when a screen is handed back: asked often while it may change any moment.
  const [poll, setPoll] = useState(5_000);
  const status = useDesktopStatus(org.id, agentId, { poll: preview && !wake ? 30_000 : poll, wake });
  // Access lost: React Query keeps the last good status, which would still say who may watch.
  const lost = status.error instanceof ApiError && status.error.status === 403;
  const s = lost ? undefined : status.data;
  const blocked: DesktopViewState | null = s
    ? desktopStatusState(s, me.user.id)
    : status.error instanceof ApiError && status.error.status === 403
      ? "forbidden"
      : status.isError
        ? "unavailable"
        : "connecting";
  const mode = s && !preview ? desktopMode(s, me.user.id) : "watch";
  // The mode as a connection ends: a hand back keeps its picture (`holdPicture`).
  const modeNow = useRef(mode);
  modeNow.current = mode;
  const inControl = mode === "control";
  // The screen's socket, and the mode it opened in.
  const linkRef = useRef<DesktopLink | null>(null);
  const openedIn = useRef(mode);
  // The mode of noVNC's session now, which the server's switch changes.
  const [screenMode, setScreenMode] = useState<DesktopMode | null>(null);
  const connect = blocked === null && !gaveUp;
  const { refetch } = status;
  const didntWork = () => sayFailed(t("browser.live.actionFailed"));
  // What the clipboard just did, in the line under the screen in place of its words.
  const { said, say, unsay } = useSaid();
  const copied = () => say(t("desktop.clipboard.copied", g));
  const copyFailed = () => say(t("browser.live.actionFailed"), true);
  // What the computer copied when the browser kept it out of the person's clipboard: the line under the screen
  // offers it until they copy it, copy again or hand back.
  const [got, setGot] = useState<string | null>(null);
  const copyGot = (text: string) =>
    navigator.clipboard?.writeText(text).then(() => {
      setGot(null);
      copied();
    }, copyFailed) ?? copyFailed();
  const copiedThere = useScreenKeys({
    field: keysRef,
    screen: screenRef,
    rfb: rfbRef,
    active: inControl,
    onRefused: (why) =>
      say(why === "tooLong" ? t("desktop.clipboard.tooLong", g) : t("desktop.clipboard.textOnly", g), true),
    onCopied: (text, written) => {
      setGot(written ? null : text);
      // The newest copy speaks: what is offered to copy isn't hidden behind an older word.
      if (written) copied();
      else unsay();
    },
  });
  // Leaving the page in control asks first: outside full screen Ctrl+W closes the tab, which in a terminal there
  // means "delete a word", and the agent would wait for control to come back.
  useEffect(() => {
    if (!inControl) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    const release = holdReload();
    return () => {
      window.removeEventListener("beforeunload", ask);
      release();
    };
  }, [inControl]);

  // A changed state may let it open again (a screen switched on, a computer back).
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when what blocks it changes
  useEffect(() => setGaveUp(false), [blocked]);

  // A socket opens in the mode of the moment. When the mode changes, one whose stream changes mode in place (its
  // first frame said so) stays: the server switches it, and noVNC starts again on it (ADR 0058 §17). Any other opens
  // again in the new mode, and so does one the server didn't switch in time.
  useEffect(() => {
    const link = linkRef.current;
    if (link && !link.mode && openedIn.current !== mode) setRound((r) => r + 1);
  }, [mode]);
  useEffect(() => {
    if (!connect || !linkRef.current?.mode || screenMode === null || screenMode === mode) return;
    const late = setTimeout(() => setRound((r) => r + 1), SWITCH_WAIT_MS);
    return () => clearTimeout(late);
  }, [connect, mode, screenMode]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new `round` opens the screen again
  useEffect(() => {
    const el = screenRef.current;
    if (!el) return;
    if (!connect) {
      // A card's picture from the card before it waits out the status's first answer.
      if (!resumed.current) heldPicture(el)?.remove();
      setTaking(false);
      setReturning(false);
      return;
    }
    // While it retries, the cover keeps saying why; a picture held over a hand back stays under "Devolvendo ao…", and
    // over control opening under "Assumindo o controle…"; anything else is a fresh start.
    const holding = heldPicture(el) !== null;
    setTaking(holding && modeNow.current === "control");
    setReturning(holding && modeNow.current !== "control" && !resumed.current);
    setView((v) => (holding || v === "offline" || v === "busy" || v === "paused" || v === "held" ? v : "connecting"));
    let cancelled = false;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let looking: ReturnType<typeof setInterval> | undefined;
    let link: DesktopLink | null = null;
    let rfb: RFB | null = null;
    let session: DesktopMode = modeNow.current;
    const network = networkInfo();
    const adjustEncoding = () => {
      if (!rfb) return;
      const encoding = desktopEncoding(session === "control", network);
      rfb.qualityLevel = encoding.quality;
      rfb.compressionLevel = encoding.compression;
    };
    network?.addEventListener("change", adjustEncoding);
    void import("@novnc/novnc").then(
      ({ default: Rfb }) => {
        if (cancelled) return;
        // The mode of the moment, which may have changed while noVNC loaded.
        const opening = modeNow.current;
        const socket = createSocket(
          desktopSocketUrl(
            window.location,
            preview
              ? { orgId: org.id, agentId, mode: "watch", preview: true, seat }
              : { orgId: org.id, agentId, mode: opening, switches: true, seat },
          ),
        ) as unknown as WebSocket;
        const opened = new DesktopLink(socket);
        link = opened;
        linkRef.current = opened;
        openedIn.current = opening;
        // noVNC takes its channel's `on*` handlers: the close code comes through a listener of our own.
        socket.addEventListener("close", (e: CloseEvent) => {
          closed = true;
          clearInterval(looking);
          // A close that arrives after the next connection took over (watching turned control) leaves that one be.
          if (rfbRef.current === rfb) rfbRef.current = null;
          if (cancelled) return;
          setTaking(false);
          const next = desktopCloseState(e.code, e.reason, { preview });
          // A card's screen that keeps dropping says so, and the card shows the frames.
          const spent = preview && next.retry !== "never" && attempts.current >= PREVIEW_RETRIES;
          // The full screen says why under its cover, and stops trying by itself once it has opened for long.
          const failed = preview ? null : desktopOpenFailed(e.code, e.reason, since.current);
          if (failed) setWhy(failed.why);
          // Control ended (handed back): it opens again as a watcher over the picture it had; any other close says why.
          const kept =
            tile &&
            session === "control" &&
            e.code !== DESKTOP_CLOSE.controlEnded &&
            next.retry !== "never" &&
            holdPicture(el);
          if (kept) setView(next.state);
          else if (e.code !== DESKTOP_CLOSE.controlEnded || !holdPicture(el)) {
            heldPicture(el)?.remove();
            resumed.current = false;
            setReturning(false);
            setView(spent ? "offline" : next.state);
          }
          // What changed shows at once (someone took control); a state that blocks it stops the retry.
          void refetch();
          if (next.retry === "never" || spent || failed?.gaveUp) return setGaveUp(true);
          // "now" still waits a moment: the new state (control handed back) usually changes the mode first.
          const delay = next.retry === "now" ? 250 : desktopRetryMs(attempts.current);
          attempts.current++;
          timer = setTimeout(() => setRound((r) => r + 1), delay);
        });
        /** noVNC on the socket's next session, in `m`. */
        const start = (m: DesktopMode) => {
          const control = m === "control";
          session = m;
          setScreenMode(m);
          const next = new Rfb(el, opened.channel(), { shared: true });
          next.viewOnly = !control;
          const encoding = desktopEncoding(control, network);
          next.qualityLevel = encoding.quality;
          next.compressionLevel = encoding.compression;
          next.scaleViewport = true;
          next.resizeSession = false;
          // The person's keys go to the field over the screen (`useScreenKeys`), never to noVNC's canvas.
          next.focusOnClick = false;
          next.background = "transparent";
          next.addEventListener("connect", () => {
            attempts.current = 0;
            // Taking control puts the person's keys on the screen at once (a phone's keyboard waits for its button).
            if (control && !matchesNow(TOUCH)) keysRef.current?.focus({ preventScroll: true });
            // noVNC takes input now: a picture held over it loses its cover and lets clicks through.
            if (!cancelled) setTaking(false);
            const since = Date.now();
            const look = () => {
              const canvas = liveCanvas(el);
              if (canvas && !showsPicture(canvas) && Date.now() - since < PICTURE_WAIT_MS) return;
              clearInterval(looking);
              heldPicture(el)?.remove();
              resumed.current = false;
              if (cancelled) return;
              setReturning(false);
              setView("live");
            };
            clearInterval(looking);
            looking = setInterval(look, PICTURE_POLL_MS);
            look();
          });
          next.addEventListener("clipboard", (e) => copiedThere((e as CustomEvent<{ text: string }>).detail.text));
          rfb = next;
          rfbRef.current = next;
        };
        // The server switched the stream (taken, handed back): noVNC starts again on this socket over the picture it
        // showed, as a new socket would in the new mode.
        opened.onSwitch = (m) => {
          clearInterval(looking);
          const held = holdPicture(el);
          if (rfbRef.current === rfb) rfbRef.current = null;
          rfb?.disconnect();
          setTaking(held && m === "control");
          setReturning(held && m !== "control");
          if (!held) setView("connecting");
          start(m);
          void refetch();
        };
        start(opening);
      },
      () => {
        if (cancelled) return;
        cancelled = true;
        setView("ended");
        setGaveUp(true);
      },
    );
    const end = () => {
      cancelled = true;
      network?.removeEventListener("change", adjustEncoding);
      clearTimeout(timer);
      clearInterval(looking);
      if (rfbRef.current === rfb) rfbRef.current = null;
      if (linkRef.current === link) linkRef.current = null;
      if (closed) return;
      closed = true;
      // Handed back or taken: the picture stays over the connection that replaces this one.
      if ((session === "control") !== (modeNow.current === "control")) holdPicture(el);
      if (rfb) rfb.disconnect();
      else link?.socket.close();
    };
    // A browser that keeps the page for its Back button can keep its sockets open there for minutes: a viewer
    // nobody sees, holding the screen up and counted as watching. It goes with the page; coming back opens it again.
    const leave = (e: PageTransitionEvent) => {
      if (e.persisted) end();
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      end();
    };
  }, [connect, round, org.id, agentId, seat, createSocket, refetch, copiedThere, preview, tile]);
  // A card's screen opens over the one the agent's card before it left, and leaves its own for the next. A layout
  // effect: the picture is in place before the opening effect looks for one, and before anything paints.
  useLayoutEffect(() => {
    const el = screenRef.current;
    if (!el || !preview || forgets) return;
    // Handed back on a call's tile, the screen is still up: its own picture is the newer one.
    const src = liveCanvas(el) ? null : keptCardScreen(shownScreen);
    if (src) {
      holdImage(el, src);
      resumed.current = true;
    }
    return () => {
      // Still under the one it opened over: that one stays as it was kept.
      const last = heldPicture(el) ? null : pictureOf(el);
      if (!last) return;
      // Pictures past their minute go: one per screen ever watched would otherwise stay for the tab's whole life.
      for (const [id, kept] of cardScreens) if (Date.now() - kept.at >= CARD_SCREEN_KEPT_MS) cardScreens.delete(id);
      cardScreens.set(shownScreen, { src: last, at: Date.now() });
    };
  }, [preview, forgets, shownScreen]);
  // The page's last picture, when the dialog switches from it to the screen, waits here dimmed for the screen's
  // first one; going, the screen leaves its own for the page. Layout effects: the one leaving writes it before the one
  // coming reads it, and nothing paints in between.
  const kept = head?.picture;
  useLayoutEffect(() => {
    const el = screenRef.current;
    if (!el || !kept) return;
    if (kept.current && kept.current.control !== (modeNow.current === "control")) {
      holdImage(el, kept.current.src);
      setView("live");
    }
    kept.current = null;
    return () => {
      const src = pictureOf(el);
      kept.current = src ? { src, control: modeNow.current === "control" } : null;
    };
  }, [kept]);
  useEffect(() => {
    const back = (e: PageTransitionEvent) => {
      if (e.persisted) setRound((r) => r + 1);
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);
  useEffect(() => {
    if (inControl) return;
    setGot(null);
    unsay();
    // Its field goes with control, and a field removed while focused may get no blur.
    setTyping(false);
  }, [inControl, unsay]);
  // In control, full screen starting or ending gives the keys back to the computer: a click on the full-screen
  // button leaves the browser's focus on it, where Space would toggle it and Esc would reach nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: full screen's changes move the keys too
  useEffect(() => {
    if (inControl && !touch) keysRef.current?.focus({ preventScroll: true });
  }, [head?.full, inControl, touch]);

  const shown: DesktopViewState = blocked ?? view;
  const live = shown === "live";
  // Each stretch without the screen starts its clock: what it says, and when it gives up, count from there.
  useEffect(() => {
    if (live) setWhy(null);
    else since.current = Date.now();
  }, [live]);
  const opening = !preview && !gaveUp && (shown === "connecting" || shown === "offline");
  // biome-ignore lint/correctness/useExhaustiveDependencies: Tentar de novo (`fresh`) starts the wait again
  useEffect(() => {
    setSlow(false);
    if (!opening) return;
    const timer = setTimeout(() => setSlow(true), DESKTOP_SLOW_MS);
    return () => clearTimeout(timer);
  }, [opening, fresh]);
  // What the opening cover says under its words: the last try's cause, or that it takes long (a computer the status
  // says isn't answering says that).
  const cause: DesktopOpenWhy | null = why ?? (slow ? (shown === "offline" ? "offline" : "slow") : null);
  // Handing back or taking, the last picture stays in sight under what is happening: never a cold cover.
  const switching = actions.done.isPending || actions.takeover.isPending || taking || returning;
  const offer = !preview && live && !inControl && !switching && !head?.full && !s?.controllerUserId && canTakeOver;
  // Only the browser is theirs to drive here: the button and the question say so, and why.
  const words = askControlWords(s, Boolean(onTakeBrowser), Boolean(working));
  const { mayTake, browserOnly } = words;
  const takeLabel = t(browserOnly ? "desktop.takeBrowser" : "desktop.takeover");
  const whyBrowser = browserOnly && words.help ? t(words.help, g) : undefined;
  const switchingTo = desktopSwitch({
    taking: taking || actions.takeover.isPending,
    returning: returning || actions.done.isPending,
    mode,
    session: screenMode,
  });
  // Idle: Take control is on the picture, and a click there takes it.
  const take = () => (s?.canControl ? takeover() : onTakeBrowser?.());
  const onPicture = offer && mayTake && !working;
  const ask = useAskControl(offer, onPicture && take);
  const settled = SETTLED.includes(shown);
  // A cover only a person's own step changes (`SETTLED`): the window's foot keeps no line under it.
  const final = settled && !live;
  // Hidden for its agent's other work alone, it comes back as that ends.
  const rests = settled && s?.reason !== "busy_elsewhere";
  useEffect(() => setPoll(rests ? 30_000 : 5_000), [rests]);
  const held = shown === "held";
  useEffect(() => onHeld?.(held), [held, onHeld]);
  // Before paint: a card that leaves a refused view for its frames never shows this view's cover first.
  useLayoutEffect(() => onView?.(shown), [shown, onView]);
  const handoff = s?.handoff ?? null;
  const asked = inControl && handoff?.kind === "ask" ? handoff.instructions : null;
  // Until the screen's state says who (right after a 4409), someone.
  const controllerName =
    (s?.controllerUserId ? dir.memberById.get(s.controllerUserId)?.name : undefined) ?? t("channel.unknownPerson");

  // One new socket: no longer given up opens it; otherwise a new round does.
  const retry = () => {
    attempts.current = 0;
    since.current = Date.now();
    setWhy(null);
    setFresh((n) => n + 1);
    setView("connecting");
    if (gaveUp) setGaveUp(false);
    else setRound((r) => r + 1);
    void refetch();
  };
  const takeover = () =>
    actions.takeover.mutate(
      { agentId, screen: "desktop" },
      {
        onError: (err) =>
          sayFailed(
            (err as { status?: number }).status === 409 ? t("browser.card.busy") : t("browser.live.actionFailed"),
          ),
      },
    );
  const finish = () => {
    if (!handoff || actions.failed.isPending) return;
    head?.setFull(false);
    const words = backNote.trim();
    actions.done.mutate(words ? { handoffId: handoff.id, note: words } : handoff.id, {
      onSuccess: () => {
        setBackNote("");
        onSettled?.();
      },
      onError: didntWork,
    });
  };
  const giveUp = () => {
    if (!handoff || actions.done.isPending) return;
    const words = backNote.trim();
    actions.failed.mutate(
      { handoffId: handoff.id, ...(words ? { note: words } : {}) },
      {
        onSuccess: () => {
          setBackNote("");
          onSettled?.();
        },
        onError: didntWork,
      },
    );
  };

  // In control from a call, the others see where this person points (`personPointerFrame`): the last place always goes.
  const shares = inControl && Boolean(handoff?.callId);
  const pointed = useRef<{ at: number; last?: ReturnType<typeof setTimeout> }>({ at: 0 });
  useEffect(() => () => clearTimeout(pointed.current.last), []);
  const point = (e: ReactPointerEvent, act: "move" | "click") => {
    const box = screenRef.current && liveCanvas(screenRef.current)?.getBoundingClientRect();
    if (!shares || !box?.width || !box.height) return;
    const frame = personPointerFrame((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height, act);
    const send = () => {
      pointed.current.at = Date.now();
      const link = linkRef.current;
      if (link?.socket.readyState === 1 && (link.mode ?? openedIn.current) === "control") link.socket.send(frame);
    };
    clearTimeout(pointed.current.last);
    const wait = act === "click" ? 0 : pointed.current.at + PERSON_POINTER_MS - Date.now();
    if (wait <= 0) send();
    else pointed.current.last = setTimeout(send, wait);
  };

  const handBackLabel = handoff?.kind === "ask" ? t("browser.inCard.done") : t("browser.inCard.handBack");
  // Over a cover the head says nothing the cover says (opening, the pause, why not): only who holds the screen.
  const sub = inControl
    ? asked
      ? t("desktop.sub.controlAsked", g)
      : t("desktop.sub.control", g)
    : shown === "hidden"
      ? t("desktop.sub.hidden", { person: controllerName })
      : live
        ? (head?.watching ?? t("agentComputer.sub.watching"))
        : "";
  const retrying = <span>{t("desktop.state.retrying")}</span>;
  const again = (
    <Button size="sm" icon="refresh" onClick={retry}>
      {t("desktop.retry")}
    </Button>
  );
  const cantShow = (
    <CantShowCover
      edition={edition}
      machine={machine}
      computer={computer}
      name={name}
      reason={shown === "outdated" ? "runner_outdated" : (s?.reason ?? null)}
      detail={s?.detail ?? null}
      color={color}
      onRetry={retry}
    />
  );
  const openLine = cause ? <span>{t(`desktop.open.${cause}` as const, { computer })}</span> : null;
  // Opening, then the cause and Tentar de novo once a try failed or it took long; stopped, the cause stays.
  const openingCover = (help?: ReactNode) =>
    gaveUp ? (
      <Cover color={color} icon="alert" text={t("desktop.open.gaveUp", g)} help={openLine} action={again} />
    ) : (
      <Cover
        color={color}
        sky
        spinner
        text={t("agentComputer.state.opening", g)}
        help={openLine ?? help}
        action={cause ? again : undefined}
      />
    );
  const cover: Record<Exclude<DesktopViewState, "live">, ReactNode> = {
    connecting: openingCover(),
    hidden: <Cover color={color} icon="eyeOff" text={t("browser.inCard.hiddenHelp", g)} />,
    offline: openingCover(retrying),
    busy: <Cover color={color} spinner text={t("desktop.state.busy")} help={retrying} />,
    noRoom: <Cover color={color} icon="alert" text={t("agentComputer.state.noRoom", { computer })} action={again} />,
    paused: (
      <Cover color={color} icon="pause" text={t("agentComputer.state.pausedPlain", { computer })} help={retrying} />
    ),
    held: (
      <Cover
        color={color}
        icon="pause"
        text={t("agentComputer.state.held", g)}
        help={t("agentComputer.state.heldHelp")}
      />
    ),
    forbidden: <Cover color={color} icon="lock" text={t("agentComputer.state.forbidden")} />,
    outdated: cantShow,
    unavailable: cantShow,
    ended:
      edition === "selfhost" ? (
        <Cover color={color} icon="dash" text={t("desktop.state.ended")} action={again} />
      ) : (
        cantShow
      ),
  };

  const reconnecting = gaveUp ? (
    <Cover color={color} icon="alert" text={t("desktop.open.gaveUp", g)} action={again} />
  ) : (
    <Cover clear color={color} spinner text={t("call.reconnecting")} />
  );
  const notes = said || got !== null;

  const watchActs = (
    <>
      {live && !s?.controllerUserId && canTakeOver && (s?.canControl || onTakeBrowser) && !onPicture && (
        <Button
          size="sm"
          icon="person"
          className="cmp-take"
          loading={actions.takeover.isPending}
          onClick={take}
          title={whyBrowser}
        >
          <span className="cmp-act-label">{takeLabel}</span>
        </Button>
      )}
    </>
  );

  return (
    <div
      className={cx("dsk", (preview || tile) && "dsk--card", inControl && "is-control", final && "is-final")}
      data-state={shown}
      data-control={inControl || undefined}
    >
      {!preview && (
        <DialogHead
          // The dock's line is the dialog's, without a second face beside the one it shows (ADR 0058 §19).
          sub={head?.full ? head.watching : withAgentFace(sub, name, agentId)}
          actions={
            <>
              {!inControl && watchActs}
              {(live || inControl || shown === "hidden") && <FullButton />}
            </>
          }
        />
      )}
      {asked && !tile && <p className="cmp-asked">“{asked}”</p>}
      <div
        className={preview || tile ? "dsk-stage" : "brw-ac__stage dsk-stage"}
        // A panel beside it never closes on the Esc typed here, nor on the one replayed to the screen's canvas.
        data-esc-own={inControl ? "" : undefined}
        {...ask.stage}
        onPointerMoveCapture={shares ? (e) => point(e, "move") : undefined}
        onPointerDownCapture={(e) => {
          point(e, "click");
          // noVNC cancels its own mousedown, so the field keeps the focus a click on the screen gives it.
          if (inControl && e.pointerType !== "touch") keysRef.current?.focus({ preventScroll: true });
          else ask.stage.onPointerDownCapture?.(e);
        }}
      >
        <div
          ref={screenRef}
          className={inControl ? "dsk-screen is-control" : "dsk-screen"}
          role="img"
          aria-label={t("agentComputer.screen", g)}
        >
          {/* Watching the agent work: its cursor shows where it goes (noVNC's picture has no pointer in it). */}
          {!inControl &&
            view === "live" &&
            (cursor === undefined ? (
              <AgentCursor agentId={agentId} name={name} color={color} pointer={pointer} solving={solving} />
            ) : (
              cursor
            ))}
        </div>
        {inControl && (
          <textarea
            ref={keysRef}
            className="dsk-keys"
            aria-label={t("desktop.keyboard.field", g)}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-gramm="false"
            onFocus={() => setTyping(true)}
            onBlur={() => setTyping(false)}
          />
        )}
        {shown !== "live" ? (
          // A card's view says only that it opens: the card itself says every other state, on its frames.
          tile && inControl ? (
            reconnecting
          ) : preview && shown !== "connecting" ? null : (
            cover[shown]
          )
        ) : switchingTo ? (
          <Cover
            clear
            color={color}
            spinner
            text={t(switchingTo === "taking" ? "desktop.taking" : "desktop.returning", g)}
          />
        ) : ask.asking ? (
          <Cover
            className="dsk-ask"
            clear
            color={color}
            icon={mayTake ? "person" : "eye"}
            text={t(words.title)}
            help={words.help ? t(words.help, g) : undefined}
            action={
              <AskActions
                onCancel={ask.cancel}
                take={
                  mayTake && (
                    <Button
                      size="sm"
                      variant="primary"
                      icon="person"
                      loading={actions.takeover.isPending}
                      onClick={take}
                    >
                      {takeLabel}
                    </Button>
                  )
                }
              />
            }
          />
        ) : (
          onPicture && (
            <TakeOnPicture label={takeLabel} title={whyBrowser} pending={actions.takeover.isPending} onTake={take} />
          )
        )}
      </div>
      {inControl && (!tile || touch || notes) && (
        <div className="dsk-line">
          {touch && (
            <Button
              size="sm"
              icon="keyboard"
              aria-pressed={typing}
              // The field keeps its focus, so the phone's keyboard stays up.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => (typing ? keysRef.current?.blur() : keysRef.current?.focus({ preventScroll: true }))}
            >
              {t("desktop.keyboard.label")}
            </Button>
          )}
          {said ? (
            <span
              key={said.at}
              className={cx("dsk-said ac-iconline", said.error && "is-error")}
              role={said.error ? "alert" : "status"}
            >
              <Icon name={said.error ? "alert" : "check"} size={14} />
              <span>{said.text}</span>
            </span>
          ) : got !== null ? (
            <span className="dsk-got" role="status">
              <span className="muted">{t("desktop.clipboard.got", g)}</span>
              <q>{quoteExcerpt(got, 120)}</q>
              <button
                type="button"
                className="ac-link"
                // The keys stay on the screen's field.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void copyGot(got)}
              >
                {t("desktop.clipboard.copy")}
              </button>
            </span>
          ) : null}
          {!tile && <Egress machine={machine} compact />}
        </div>
      )}
      {inControl && !tile && (
        <DialogFoot>
          <HandBackFoot
            title={t("browser.inCard.backTitle", g)}
            label={handBackLabel}
            grammar={g}
            note={backNote}
            onNote={setBackNote}
            pending={actions.done.isPending}
            locked={actions.failed.isPending}
            onBack={finish}
            other={
              asked
                ? { label: t("browser.inCard.couldnt"), loading: actions.failed.isPending, onClick: giveUp }
                : undefined
            }
          />
        </DialogFoot>
      )}
      {/* Watching, under the screen and the covers it opens from by itself, so the window's foot is as deep as its
          sides and the screen opens in place. The ⓘ (what may be checked in control) comes with control;
          full screen keeps no line. */}
      {!preview && !inControl && !final && !head?.full && <ScreenNotice name={name} machine={machine} />}
    </div>
  );
}
