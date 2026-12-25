import { type LiveConsult, type RunConsultation, TYPING_LINGER_MS, typingIn } from "@agenteschat/client";
import { barAsking, consultDetails, lineStep } from "@agenteschat/client/lib/activity";
import { handoffAsk } from "@agenteschat/client/lib/agent-work";
import {
  type ComponentProps,
  type ComponentRef,
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { LivePause } from "@/agent/live";
import { useReducedMotion } from "@/ui";
import { usePresenceOf } from "../../status/hooks";
import { AskBar } from "../asks";
import { TypingLine, WorkingLine } from "../LiveRows";
import { LINE_FADES_MS, LINE_GONE_MS, type LineFace, type LineLeft, lineLeft } from "../line-leaves";
import { type LiveTyping, useLiveTyping } from "../live";
import { workingEntries } from "../logic";
import { ReturnLine, useReturnsHere } from "../Returns";
import type { ValueStore } from "./hooks";

/**
 * The questions and hand-offs out from here, for the line above the composer and the header's pill, with what the
 * workspace's presence says of the other agent: its step, what it waits on, or what waits on me (its work for me, when
 * that work is the hand-off's run, says so before the list does). Read where they are drawn: the presence list changes
 * with any agent in the workspace, and the whole conversation was drawn again with each change.
 */
export function useLineConsults(consults: LiveConsult[], consultData: RunConsultation[] | undefined) {
  const { t } = useTranslation();
  const presence = usePresenceOf();
  return useMemo(
    () =>
      consults.map((x) => ({
        ...x,
        ...consultDetails(
          x,
          consultData ?? [],
          (id, run) => handoffAsk(presence.agent(id)?.work, run),
          (id) => lineStep(t, presence.agent(id)?.status?.status),
        ),
      })),
    [consults, consultData, presence, t],
  );
}

/** The requests' line above the composer (`AskBar`), with the work going on here as the working line tells it. */
export const LineAskBar = memo(function LineAskBar({
  consults,
  consultData,
  ...bar
}: Omit<ComponentProps<typeof AskBar>, "consults"> & {
  consults: LiveConsult[];
  consultData: RunConsultation[] | undefined;
}) {
  return <AskBar {...bar} consults={useLineConsults(consults, consultData)} />;
});

/**
 * Who works here (`WorkingLine`): the conversation's last line, or above the composer while there is no conversation
 * yet. On its own: the workspace's presence redraws this line, never the conversation.
 */
export const LiveWorkingLine = memo(function LiveWorkingLine({
  consults,
  consultData,
  ...line
}: Omit<ComponentProps<typeof WorkingLine>, "consults"> & {
  consults: LiveConsult[];
  consultData: RunConsultation[] | undefined;
}) {
  const lineConsults = useLineConsults(consults, consultData);
  // At the list's end, out of sight while the person reads more than a screen above it: its faces and rings hold still.
  const away = useFooterAway();
  return (
    <LivePause paused={away}>
      <WorkingLine {...line} consults={lineConsults} />
    </LivePause>
  );
});

/**
 * Who types or records here, in this conversation or this thread (never me), as on the web: the line above the
 * composer (`TypingLine`), apart from the agents' working line. On its own: someone typing redraws this line alone.
 * Someone stays `TYPING_LINGER_MS` past their last frame, so a pause doesn't make it blink; their message ends it.
 */
export const LiveTypingLine = memo(function LiveTypingLine({
  typing,
  meId,
  threadId,
}: {
  typing: LiveTyping;
  meId: string | null;
  threadId: string | null;
}) {
  const typingNow = useLiveTyping(typing);
  const typers = useMemo(
    () => typingIn(typingNow, typing.channelId, Date.now() - TYPING_LINGER_MS, meId ?? undefined, threadId),
    [typingNow, typing.channelId, meId, threadId],
  );
  return <TypingLine typing={typers} />;
});

export type WorkLine = ComponentProps<typeof LiveWorkingLine>;

/**
 * Whether the person reads more than a screen above the list's end (`FollowEnd`'s `far`), for the line at that end:
 * none outside the list (the line above the composer, while there is no conversation yet, always shows).
 */
export const FooterAwayContext = createContext<ValueStore<boolean> | null>(null);

const noAway = () => () => undefined;
const notAway = () => false;

function useFooterAway(): boolean {
  const store = useContext(FooterAwayContext);
  return useSyncExternalStore(store?.subscribe ?? noAway, store?.get ?? notAway, store?.get ?? notAway);
}

/** The working line the conversation ends with, as the screen has it now: null while it has none to show. */
export const WorkLineContext = createContext<WorkLine | null>(null);

/** What the line at the list's end needs of the list as it leaves (`WorkFooter`), handed down by the list. */
export interface LineEnd {
  /** Whose face leads the line, for the reply that takes its place. */
  face: LineFace;
  /** The list's whole length now (pt). */
  length: () => number;
  /** `run`, with the rows' whole height, each time it changes, in the step that draws them. What it returns stops it. */
  onRows: (run: (total: number) => void) => () => void;
  /** Takes a list that rests at its end down over this much room there, then runs `there` (`passRoom`). */
  pass: (room: number, there: () => void) => () => void;
}
export const LineEndContext = createContext<LineEnd | null>(null);

const FADES = {
  transitionProperty: "opacity" as const,
  transitionDuration: LINE_FADES_MS,
  transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1),
};

/**
 * The list's footer: who works here, and at rest who comes back when. It redraws with the work going on (through
 * `WorkLineContext`), the list never does. A line whose work is over keeps its place until the list counts what came
 * for it, and fades out there, over it; with nothing to take its place, the list comes down over its room first
 * (`line-leaves.ts`).
 */
function WorkFooter() {
  const line = useContext(WorkLineContext);
  const end = useContext(LineEndContext);
  const reduced = useReducedMotion();
  const away = useFooterAway();
  const box = useRef<ComponentRef<typeof View>>(null);
  const under = useRef<ComponentRef<typeof View>>(null);
  // Who the line speaks for, as it counts them itself (`WorkingLine`): long work whose card is further up too.
  const entries = line ? workingEntries([...(line.works ?? []), ...line.runs], line.consults, String) : [];
  const works = entries.length > 0;
  // The line as it last had work: what shows while it leaves.
  const last = useRef(line);
  if (works) last.current = line;
  const [stays, setStays] = useState(works);
  const [left, setLeft] = useState<LineLeft | null>(null);
  if (stays !== works && (works || !line)) setStays(works);
  if (left && (works || !line)) setLeft(null);
  const shown = works ? line : stays ? last.current : null;
  const leaving = shown !== null && !works;

  // One that asks another agent shows that one's face, at the work it was asked.
  const leads = works && !barAsking(entries) ? (entries[0]?.id ?? null) : null;
  useLayoutEffect(() => end?.face.shows(leads), [end, leads]);

  // Before the list's own effects of this same commit, where it counts the rows that came: they are told from there,
  // and the line gives up its place in the commit that draws them.
  useLayoutEffect(() => {
    if (!leaving) return;
    if (!end) {
      setStays(false);
      return;
    }
    let height = 0;
    box.current?.measure((_x, _y, _width, h) => {
      height = h;
    });
    const length = end.length();
    let rows: number | undefined;
    const off = end.onRows((total) => {
      rows ??= total - (end.length() - length);
      const risen = total - rows;
      setLeft((was) => lineLeft(height, risen, was, reduced));
    });
    let on = true;
    queueMicrotask(() => {
      if (on && rows === undefined) setLeft((was) => lineLeft(height, 0, was, reduced));
    });
    return () => {
      on = false;
      off();
    };
  }, [leaving, end, reduced]);

  const room = left?.room ?? 0;
  useLayoutEffect(() => {
    if (room === 0 || !end) return;
    // A return at rest takes the line's place, and part of its room.
    let rest = 0;
    under.current?.measure((_x, _y, _width, h) => {
      rest = h;
    });
    return end.pass(room - rest, () => setLeft((at) => at && { ...at, room: 0 }));
  }, [room, end]);

  const faded = left !== null && room === 0;
  useEffect(() => {
    if (!faded) return;
    const gone = setTimeout(() => {
      setStays(false);
      setLeft(null);
    }, LINE_GONE_MS);
    return () => clearTimeout(gone);
  }, [faded]);

  return (
    <View collapsable={false} style={room > 0 ? { minHeight: room } : null}>
      {/* First, so what leaves it fades out where it stood as the line comes in. */}
      <View ref={under} collapsable={false}>
        {shown && !left ? null : <LivePause paused={away}>{line?.rest}</LivePause>}
      </View>
      {shown ? (
        <Animated.View
          ref={box}
          collapsable={false}
          pointerEvents={left ? "none" : "auto"}
          aria-hidden={left !== null}
          style={[reduced ? null : FADES, left ? [styles.leaves, { top: -left.risen }] : styles.stands]}
        >
          <LiveWorkingLine {...shown} rest={null} fades={false} />
        </Animated.View>
      ) : null}
    </View>
  );
}

/** One element for the screen's whole life: a new footer each time would redraw the list with every step of work. */
export const WORK_FOOTER = <WorkFooter />;

const styles = StyleSheet.create({
  stands: { opacity: 1 },
  // Where it stood, out of the list's length: over the rows that came past it.
  leaves: { position: "absolute", left: 0, right: 0, opacity: 0 },
});

/** The returns agents set here, at rest in the working line's place (`ReturnLine`), read where they are drawn. */
export function HereReturns({
  channelId,
  threadId,
  onOpen,
  style,
}: {
  channelId: string;
  threadId: string | null;
  onOpen: () => void;
  style?: ComponentProps<typeof ReturnLine>["style"];
}) {
  const returns = useReturnsHere(channelId, threadId);
  return returns.length > 0 ? <ReturnLine returns={returns} onOpen={onOpen} style={style} /> : null;
}
