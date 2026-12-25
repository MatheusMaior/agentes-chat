import { elapsedClock, type LiveRun, type TypingWho, usesBrowser } from "@agenteschat/client";
import {
  type ActivityEntry,
  activitySentence,
  barAsking,
  barConsultTime,
  barElapsed,
  barFaces,
  barWords,
  bothAtIt,
  type ConsultLines,
  type ConsultWithDetails,
  consultLines,
  markFaced,
  someoneTypes,
} from "@agenteschat/client/lib/activity";
import type { WorkBelow } from "@agenteschat/client/lib/long-work";
import { barApp, barStep, type ToolLine } from "@agenteschat/client/lib/work";
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Platform,
  Text as RNText,
  type StyleProp,
  StyleSheet,
  type TextLayoutEvent,
  type TextStyle,
  View,
  type ViewStyle,
} from "react-native";
import Animated, {
  css,
  Easing,
  type EntryExitAnimationFunction,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useLivePaused } from "@/agent/live";
import { loopStyle } from "@/agent/loop";
import {
  CHROME_MAX_SCALE,
  FacePile,
  haptics,
  Icon,
  liquidHere,
  PixelStop,
  Pressable,
  TakesOver,
  Text,
  TOUCH,
  useReducedMotion,
  useTheme,
} from "@/ui";
import { ComposerBackdrop, FIELD_COLUMNS } from "@/ui/Composer";
import { composerGlass } from "@/ui/field-surface";
import { SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { OnGlass, Rises } from "@/ui/useFieldSurface";
import { AgentFace, AgentWho } from "../shared/Face";
import { useNow } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import {
  awayRun,
  CHAT_TEXT_MAX_SCALE,
  type LineDrawn,
  type LineWords,
  leavingWords,
  lineFit,
  markedParts,
  markName,
  nameInk,
  narrowDrawn,
  PAGE_FACE,
  PHRASE_FADE_MS,
  type PhraseTurn,
  pageNameOf,
  pageTimeOf,
  turnPhrase,
  workingEntries,
} from "./logic";
import { useIsPage, useRowLook } from "./look";
import { useRowDirectory } from "./row-data";
import { Sheen } from "./Sheen";
import { useCallLogo } from "./ToolCalls";
import { WebSites } from "./WebSites";

/** The runs at work in their browser, one per agent: each gets its browser card. */
export function browsingRuns(runs: LiveRun[]): LiveRun[] {
  const seen = new Set<string>();
  return runs.filter((r) => {
    if (r.status === "failed" || !usesBrowser(r) || seen.has(r.agentId)) return false;
    seen.add(r.agentId);
    return true;
  });
}

/**
 * The working line, saying what the web's working row says (ChannelPage `WorkingTail`, WorkingLine.tsx), one for the
 * agents at work here and the one thing that says so while their words wait for their replies (which show whole, once
 * posted). Only agents: people typing or recording are their own line above the composer (`TypingLine`). On the phone it is the conversation's last line,
 * under its last message and scrolling with it, as a reply on its way (above the composer only while there is no
 * conversation yet): a bare line on the conversation's ground, as wide as the composer whatever it says (no glass, no
 * shadow, no band behind it: the faces and the words say it);
 * the one at work leading in its aura, with the app it is in now as a mark on its face's corner (`barApp`); the others
 * at work a little over it one after another (`FacePile`), each in its own aura; one line with names in ink, crossfading whenever it changes
 * ("Theo e mais 2 estão trabalhando…"); the clock of a question that is out. One agent on its own: its face, its step after its name ("escrevendo…" while it writes) with
 * its time right after it ("16 s"), then "Parar" (the phone's one stop while the rows are out of view). One agent that
 * asked another or handed it work: two lines (`consultLines`), whoever does the work now and its time over its step,
 * whole ("Atlas · 12 s" over "Respondendo ao Theo"), its face a little larger, "Ver" opening the two agents' talk.
 * Only what it does now, with the sites it reads under it (`WebSites`): what it did is its reply's block once it posts.
 * On a page (`isPage`) it is the reply's own first line, before there are words: the face where the reply's will be,
 * on the page's margin and at its size, the name in the reply's size where the page names its speakers, light running
 * over what it does (`Sheen`). The reply lands in its place and nothing jumps.
 * Nothing moves with Reduce Motion or off screen.
 */
export function WorkingLine({
  runs,
  works = NO_WORKS,
  consults,
  onOpenBrowser,
  onSeeConsult,
  onSeeWork,
  stop,
  rest = null,
  fades = true,
  style,
}: {
  runs: LiveRun[];
  /** Long work whose card is further up (`worksBelow`): the line speaks for it as for a run. Its stop is the card's. */
  works?: readonly WorkBelow[];
  consults: ConsultWithDetails[];
  /** "Ver" on that work: goes to its card. */
  onSeeWork?: (anchorId: string) => void;
  /** "Ver" on a question or hand-off out from here: the two agents' talk (ADR 0095 addendum). */
  onSeeConsult?: (consultationId: string) => void;
  /** An agent in its browser: tapping the line opens its card in the conversation. */
  onOpenBrowser?: (agentId: string) => void;
  /**
   * "Parar", the word, last in the line: the runs here the person may stop. The line is the one place that stops
   * (the composer keeps only its send), so the state and its action read together.
   */
  stop?: { runs: LiveRun[]; onStop: (run: LiveRun) => void } | undefined;
  /** What the line holds while nobody works here: a return (`ReturnLine`). Work comes first. */
  rest?: ReactNode;
  /** Whether it fades out by itself as the work ends: not at the conversation's end, which takes it out (`WorkFooter`). */
  fades?: boolean;
  /**
   * Its room where it is drawn, only while it says something: in the conversation a turn's gap above it and the
   * field's sides, which move with the keyboard (an animated style).
   */
  style?: AnimatedViewStyle;
}) {
  const { t, i18n } = useTranslation();
  const dir = useRowDirectory();
  const { colors: c, scheme } = useTheme();
  const reduced = useReducedMotion();
  const page = useIsPage();
  const { names } = useRowLook();
  const said = useLineText();
  const piece = useLinePiece();
  const agentName = (id: string) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent");
  const atIt = works.length > 0 ? [...works, ...runs] : runs;
  const entries = workingEntries(atIt, consults, agentName);
  const asking = barAsking(entries);
  const agents = entries.filter((e) => e.type === "agent");
  const lead = agents[0];
  // The time is one agent's: with several at work the line can't say whose.
  const solo = agents.length === 1 ? lead : undefined;
  // One clock for the time and a question's clock, moving each second while one counts: a redraw in between (the
  // phrase turning, an event) reads the same second, so both step evenly; narrowing to one agent changes the pace, and a
  // new pace reads the clock afresh (`useNow`).
  const now = useNow(asking || solo ? 1000 : 60_000);
  if (entries.length === 0) return rest;
  // One agent's question or hand-off: two lines of their own, its face a little larger.
  const talk = consultLines(t, i18n.language, entries, now);
  const leadFace = page ? PAGE_FACE : talk ? TALK_FACE : LEAD_FACE;
  // The one agent it speaks for; a question it asks keeps its own phrase.
  const away = awayRun(entries, atIt);
  const work = away && works.find((w) => w.runId === away.runId);
  const step = away && lead && !lead.consult ? barStep(t, away, i18n.language, now) : null;
  const took = away && !talk ? barElapsed(t, entries, atIt, now) : null;
  // The app it is in now, as a mark on its face (`barApp`): only for the one agent the line speaks for.
  const app = away && step !== null ? barApp(away, now) : null;
  const awayWords = [`${markName(lead?.name ?? "")} ${step}`, took];
  const sentence =
    step !== null ? awayWords.filter(Boolean).join(" · ") : activitySentence(t, entries, markName, markFaced);
  const label = talk
    ? [talk.worker.name, talk.time, talk.step].filter(Boolean).join(", ")
    : markedParts(sentence)
        .map((p) => p.text)
        .join("");
  // A question at work keeps its clock; work handed off and a wait carry the lists' time ("22 min").
  const clock =
    !talk && asking && asking.kind !== "note" && !asking.wait && !asking.yours
      ? elapsedClock(now - asking.since)
      : null;
  const consultTime = talk ? null : barConsultTime(i18n.language, asking, now);
  const talkId = talk ? talk.id : asking?.id;
  const seeConsult = talkId && onSeeConsult ? () => onSeeConsult(talkId) : undefined;
  const see = seeConsult ?? (work && step !== null && onSeeWork ? () => onSeeWork(work.anchorId) : undefined);
  // "Ver" in the words' size: the two lines', or the one line's.
  const seeLine = talk ? TALK_LINE : (said.text.lineHeight ?? LINE_LINE);
  const pop = reduced ? undefined : FACE_POP;
  // The agents at work open the line with their faces. Whoever does the work leads, in its aura while it works: the
  // agent at work, or the one a question or hand-off went to (its own wait holds it still). The words name both and no
  // face repeats: the pile's faces after it are the others.
  const worker = talk ? talk.worker : asking ? { id: asking.to, name: asking.toName } : lead;
  const atWork = talk ? talk.atWork : asking ? !asking.yours && !asking.wait : Boolean(lead);
  const faces = talk ? [] : barFaces(entries).filter((e) => e !== lead);
  // An agent working in its browser: the line says so, and a tap opens its browser card in the conversation.
  const browsing = browsingRuns(runs)[0];
  const openBrowser = browsing && onOpenBrowser ? () => onOpenBrowser(browsing.agentId) : undefined;
  const stopHere = stop?.runs ?? [];
  // The one agent the line speaks for, its name in its own ink, as its name over its messages.
  const leadAgent = lead ? dir.agentById.get(lead.id) : undefined;
  const leadInk = leadAgent ? nameInk(agentLook(leadAgent).color, scheme === "dark") : undefined;
  return (
    <Animated.View style={[page ? null : styles.dock, style]}>
      <Animated.View
        // In and out on an ease-out, under 200 ms: the line is chrome that comes and goes many times a day.
        entering={reduced ? undefined : LINE_IN}
        exiting={reduced || !fades ? undefined : LINE_OUT}
        style={page ? styles.pageLine : styles.pill}
        accessibilityLiveRegion="polite"
      >
        {/* The agent at work leads, in its aura, the app it is in now on its corner; the others at work stand over it,
            and only the words move as they come and go. Its column is the field's "+" under it (`FIELD_COLUMNS`), the
            face in its middle. Sized for its aura (`auraSize`), the face keeps one frame as the aura comes and goes. */}
        {worker ? (
          <View style={page ? styles.pageLead : { paddingHorizontal: (FIELD_COLUMNS.button - leadFace) / 2 }}>
            <FacePile size={leadFace} ground={c.bg} atWork={[atWork, ...faces.map(() => true)]} entering={pop}>
              <View key={worker.id}>
                <AgentFace
                  agentId={worker.id}
                  size={leadFace}
                  framed
                  mode={atWork ? (asking ? "think" : "run") : "idle"}
                  auraSize={leadFace}
                />
                {app ? <AppBadge key={app.service ?? app.app} app={app} reduced={reduced} /> : null}
              </View>
              {faces.map((e) => (
                <AgentFace key={e.id} agentId={e.id} size={leadFace} framed mode="run" />
              ))}
            </FacePile>
          </View>
        ) : null}
        {/* The words, read as one (its "Ver" is a button of its own). An agent in its browser:
            tapping opens it live. */}
        <Pressable
          disabled={!browsing}
          onPress={openBrowser}
          accessible
          accessibilityRole={browsing ? "button" : "text"}
          accessibilityLabel={browsing ? `${label}. ${t("browser.watch.open")}` : label}
          style={({ pressed }) => [styles.wordsTap, pressed && styles.pressed]}
        >
          {talk ? (
            <TalkWords lines={talk} />
          ) : step !== null && lead ? (
            <AwayStep name={page && !names ? null : lead.name} ink={leadInk} step={step} />
          ) : (
            <TurningWords entries={entries} piece={piece} reduced={reduced} />
          )}
          {took ? (
            <Text variant={LINE_VARIANT} tone="faint" maxFontSizeMultiplier={said.cap} style={[styles.took, said.time]}>
              {page ? took : `· ${took}`}
            </Text>
          ) : null}
          {browsing ? (
            <View style={[styles.browser, { backgroundColor: c.raised }]}>
              <Icon name="globe" size={12} color={c.ink2} />
            </View>
          ) : null}
        </Pressable>
        {clock ? (
          <Text
            variant={LINE_VARIANT}
            tone="muted"
            accessibilityLabel={t("chat.consult.clock", { time: clock })}
            style={styles.clock}
          >
            {clock}
          </Text>
        ) : null}
        {consultTime ? (
          <Text variant={LINE_VARIANT} tone="faint" maxFontSizeMultiplier={said.cap} style={[styles.took, said.time]}>
            {page ? consultTime : `· ${consultTime}`}
          </Text>
        ) : null}
        {see ? (
          <Pressable
            onPress={see}
            accessibilityRole="button"
            // A word about 20 wide on its line: what its line leaves above and below and 12 at its sides make the 44
            // a finger needs.
            hitSlop={{ top: (TOUCH - seeLine) / 2, bottom: (TOUCH - seeLine) / 2, left: 12, right: 12 }}
            style={({ pressed }) => [styles.see, pressed && styles.pressed]}
          >
            <Text
              variant={talk ? "small" : LINE_VARIANT}
              tone="ink2"
              maxFontSizeMultiplier={said.cap}
              style={[styles.seeText, !talk && said.text]}
            >
              {t("run.strip.see")}
            </Text>
          </Pressable>
        ) : null}
        {/* "Parar" as a word, last: the one stop on screen while the rows are out of view (the row's tail has its own
            while it shows; the composer keeps only its send). */}
        {stop && stopHere.length > 0 ? (
          <LineStop
            runs={stopHere}
            onStop={stop.onStop}
            place="word"
            rule={!page}
            variant={talk ? "small" : LINE_VARIANT}
          />
        ) : null}
      </Animated.View>
      {away && step !== null ? <WebSites run={away} /> : null}
    </Animated.View>
  );
}

const NO_WORKS: readonly WorkBelow[] = [];

/** A style handed to an animated view (the line's sides, at rest narrower with the field's). */
type AnimatedViewStyle = ComponentProps<typeof Animated.View>["style"];

/**
 * The lines' words (who works, who types): 14 on 20, a step under the conversation's words. Android's `subhead` is
 * Material 3's body medium, 14/20; iOS's is 15/20, set at 14 here (`LINE_TEXT`).
 */
const LINE_VARIANT = "subhead";
/** The one line's words' line height. */
const LINE_LINE = 20;
const LINE_TEXT: TextStyle = os === "ios" ? { fontSize: 14, lineHeight: LINE_LINE, letterSpacing: -0.15 } : {};
const LINE_LOOK = { text: LINE_TEXT, time: LINE_TEXT, cap: CHROME_MAX_SCALE };

/**
 * The line's sizes: its words and its times, and how far the system's text size may grow them. Chrome's over the
 * composer and in bubbles; on a page the ones of the line that names a speaker (`PageHead`), which the reply takes.
 */
function useLineText(): { text: TextStyle; time: TextStyle; cap: number } {
  const page = useIsPage();
  const { text } = useRowLook();
  return page && text ? { text: pageNameOf(text), time: pageTimeOf(text), cap: CHAT_TEXT_MAX_SCALE } : LINE_LOOK;
}

/** An agent at work's face on the line, in points, its aura around it. */
const LEAD_FACE = 24;
/** The face beside two lines (an agent's question or hand-off): as tall as their 40 points, less its aura. */
const TALK_FACE = 28;
/** The two lines' words (small, 15 on 20). */
const TALK_LINE = 20;
/** The app's mark on its corner, in points, and the ring in the page's colour around it. */
const APP_MARK = 13;
const APP_RING = 1.5;

const LINE_EASE = Easing.bezier(0.23, 1, 0.32, 1);
const LINE_IN = FadeIn.duration(160).easing(LINE_EASE);
const LINE_OUT = FadeOut.duration(120).easing(LINE_EASE);

/**
 * The app an agent is in now (`barApp`), as a mark on its face's corner: the app's logo on a small tile ringed in the
 * page's colour, as the presence badge is, popping in when the app changes and staying through a burst of calls. Its
 * name is in the line beside it.
 */
function AppBadge({ app, reduced }: { app: ToolLine; reduced: boolean }) {
  const logoOf = useCallLogo();
  const { colors: c } = useTheme();
  return (
    <Animated.View
      entering={reduced ? undefined : FACE_POP}
      style={[styles.app, { backgroundColor: c.bg }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {logoOf(app, APP_MARK)}
    </Animated.View>
  );
}

/**
 * A face coming in: from 0.9 and fading, on the line's ease-out, never from nothing (a face growing out of
 * a point read as a pop, many times a day).
 */
const FACE_POP: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.9 }] },
    animations: {
      opacity: withTiming(1, { duration: 160, easing: LINE_EASE }),
      transform: [{ scale: withTiming(1, { duration: 160, easing: LINE_EASE }) }],
    },
  };
};

/**
 * "Parar": the square in the round end of the pill over the field (`DockPill`, while the working line is out of view),
 * or written out at the end of the working line (`place="word"`). One tap stops the agent, nothing asked, and "Parando…"
 * while it stops. 32 points drawn, a finger's target to the touch.
 */
export function LineStop({
  runs,
  onStop,
  rule = true,
  place = "line",
  variant = "caption",
}: {
  runs: LiveRun[];
  onStop: (run: LiveRun) => void;
  /** The word's size, the words' before it: the one line's (`LINE_VARIANT`), or the two lines' small. */
  variant?: "caption" | "subhead" | "small";
  /** The thin rule before it (left out after "Ver", which has its own). */
  rule?: boolean;
  /** `word`: "Parar" written out, at the end of the working line (one word for every run it stops). */
  place?: "line" | "word";
}) {
  const { t } = useTranslation();
  const dir = useRowDirectory();
  const c = useTheme().colors;
  const said = useLineText();
  if (runs.length === 0) return null;
  const nameOf = (run: LiveRun) => dir.agentById.get(run.agentId)?.name ?? t("channel.unknownAgent");
  // Right away, nothing asked: what it did stays and "Continuar" picks it up again.
  const stopNow = (run: LiveRun) => {
    haptics.firm();
    onStop(run);
  };
  if (place === "word") {
    const stopping = runs.some((r) => r.stopping);
    const live = runs.filter((r) => !r.stopping);
    return (
      <>
        {rule ? <View style={[styles.sep, { backgroundColor: c.line }]} /> : null}
        {stopping && live.length === 0 ? (
          <View style={styles.stopping} accessible accessibilityLabel={t("run.stopping")}>
            <ActivityIndicator size="small" color={c.muted} />
          </View>
        ) : (
          <Pressable
            onPress={() => {
              for (const r of live) stopNow(r);
            }}
            accessibilityRole="button"
            accessibilityLabel={live.map((r) => `${t("run.stop")} · ${nameOf(r)}`).join(", ")}
            // A 20-point word in a 28-point line: what its line leaves above and below makes the 44 a finger needs.
            hitSlop={{ top: (TOUCH - LINE_LINE) / 2, bottom: (TOUCH - LINE_LINE) / 2, left: 8, right: 8 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            {({ pressed }) => (
              <Text
                variant={variant}
                maxFontSizeMultiplier={said.cap}
                style={[styles.ink, variant === LINE_VARIANT && said.text, { color: pressed ? c.danger : c.ink }]}
              >
                {t("run.stop")}
              </Text>
            )}
          </Pressable>
        )}
      </>
    );
  }
  return (
    <>
      {rule ? <View style={[styles.sep, { backgroundColor: c.line }]} /> : null}
      {runs.map((r) =>
        r.stopping ? (
          <View
            key={r.runId}
            style={[styles.stopping, styles.stoppingInPill]}
            accessible
            accessibilityLabel={t("run.stopping")}
          >
            <ActivityIndicator size="small" color={c.muted} />
            <Text variant="subhead" tone="muted" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              {t("run.stopping")}
            </Text>
          </View>
        ) : (
          <Pressable
            key={r.runId}
            onPress={() => stopNow(r)}
            accessibilityRole="button"
            accessibilityLabel={`${t("run.stop")} · ${nameOf(r)}`}
            hitSlop={STOP_ROOM}
            style={({ pressed }) => [styles.stop, pressed && { backgroundColor: `${c.danger}1F` }]}
          >
            {({ pressed }) => <PixelStop size={13} color={pressed ? c.danger : c.ink2} />}
          </Pressable>
        ),
      )}
    </>
  );
}

type LinePiece = (text: string, style?: StyleProp<TextStyle>, onTextLayout?: (e: TextLayoutEvent) => void) => ReactNode;

/** A piece of the line, on one line, names in ink. */
function useLinePiece(): LinePiece {
  const { colors: c } = useTheme();
  const said = useLineText();
  return (text, style, onTextLayout) => (
    <Text
      variant={LINE_VARIANT}
      tone="muted"
      numberOfLines={1}
      maxFontSizeMultiplier={said.cap}
      style={[said.text, style]}
      onTextLayout={onTextLayout}
    >
      {markedParts(text).map((p, i) =>
        p.agentId ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
          <RNText key={i} style={{ color: c.ink }}>
            <AgentWho agentId={p.agentId} name={p.text} size={14} lead={i === 0} />
          </RNText>
        ) : p.bold ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
          <RNText key={i} style={[styles.ink, { color: c.ink }]}>
            {p.text}
          </RNText>
        ) : (
          p.text
        ),
      )}
    </Text>
  );
}

/**
 * People typing or recording here (never me), the web's line above the composer (`ActivityBar`, `data-typing`): the
 * dots (or each verb's own mark while both are at it) and the words, names in ink, no faces. Never inside the agents'
 * working line: that is theirs.
 */
export function TypingLine({ typing, style }: { typing: TypingWho[]; style?: StyleProp<ViewStyle> }) {
  const { t } = useTranslation();
  const dir = useRowDirectory();
  const theme = useTheme();
  const glass = composerGlass(liquidHere, theme);
  const Words = glass ? OnGlass : View;
  const c = theme.colors;
  const reduced = useReducedMotion();
  const piece = useLinePiece();
  const entries = workingEntries(
    [],
    [],
    () => "",
    typing,
    (id) => dir.memberById.get(id)?.name,
  );
  if (entries.length === 0) return null;
  return (
    <View style={[styles.dock, style]}>
      <Rises
        glass={glass}
        entering={LINE_IN}
        exiting={reduced ? undefined : LINE_OUT}
        style={glass ? styles.typingGlass : null}
        accessible
        accessibilityLiveRegion="polite"
        accessibilityLabel={activitySentence(t, entries)}
      >
        {glass ? <ComposerBackdrop radius={16} comes /> : null}
        <Words style={[styles.pill, glass ? styles.typingWords : styles.typingPill]}>
          {someoneTypes(entries) && !bothAtIt(entries) ? <TypingDots color={c.muted} /> : null}
          <TurningWords entries={entries} piece={piece} reduced={reduced} />
        </Words>
      </Rises>
    </View>
  );
}

/**
 * One agent's question or hand-off in two lines (`consultLines`): whoever does the work now in ink, its time after it
 * (kept whole while a long name ends in "…"), and under them its step, whole on its own line, amber while it waits on
 * the person reading. A new step fades in (a plain swap with Reduce Motion).
 */
function TalkWords({ lines }: { lines: ConsultLines }) {
  const { colors: c } = useTheme();
  return (
    <View style={styles.talk}>
      <View style={styles.talkTop}>
        <Text
          variant="small"
          tone="ink"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[styles.ink, styles.shrink]}
        >
          {lines.worker.name}
        </Text>
        {lines.time ? (
          <Text variant="small" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.talkTime}>
            {` · ${lines.time}`}
          </Text>
        ) : null}
      </View>
      <TakesOver key={lines.step}>
        <Text
          variant="small"
          tone="muted"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={lines.tone === "yours" ? { color: c.amberInk } : undefined}
        >
          {lines.step}
        </Text>
      </TakesOver>
    </View>
  );
}

/**
 * One agent at work, as the web's `BarStep`: its name in ink on one line, its width whatever the step says (up to half
 * the line, past which it ends in "…"), and its step ("Nina consultando o Email · …"), which gives way first when the
 * line is short of room, its time right after it; each new step fades in (a plain swap with Reduce Motion). The line's
 * label says the whole step. With no name (a page whose header says who is there) the step opens the line, with a
 * capital. On a page light runs over it.
 */
function AwayStep({
  name,
  ink,
  step,
}: {
  name: string | null;
  /** Its name's own ink (`nameInk`), as over its messages; the page's ink without one. */
  ink: string | undefined;
  step: string;
}) {
  const page = useIsPage();
  const { text, wallpaper } = useRowLook();
  const { i18n } = useTranslation();
  const said = useLineText();
  // Alone on its line it is the reply's own words on their way, a point under them.
  const alone = name === null && text ? { fontSize: text.fontSize - 1, lineHeight: text.lineHeight - 4 } : null;
  return (
    <View style={[styles.awayStep, page && styles.pageStep]}>
      {name === null ? null : (
        <Text
          variant={LINE_VARIANT}
          tone="ink"
          numberOfLines={1}
          maxFontSizeMultiplier={said.cap}
          style={[said.text, styles.ink, styles.awayName, ink && !page ? { color: ink } : null]}
        >
          {name}
        </Text>
      )}
      <View style={styles.barStep}>
        <Sheen on={page && !wallpaper}>
          {(lit) => (
            <TakesOver key={step}>
              <Text
                variant={LINE_VARIANT}
                tone={lit ? "ink" : "muted"}
                numberOfLines={1}
                maxFontSizeMultiplier={said.cap}
                style={alone ?? said.text}
              >
                {name === null ? step.charAt(0).toLocaleUpperCase(i18n.language) + step.slice(1) : step}
              </Text>
            </TakesOver>
          )}
        </Sheen>
      </View>
    </View>
  );
}

// The phrase turns as on the web (`.ac-turn`): the old one leaves upward while the new one comes up from below,
// crossfading, so some words always show; a short rise keeps both inside the pill.
const TURN = { duration: PHRASE_FADE_MS, easing: Easing.bezier(0.2, 0.7, 0.2, 1) };

/**
 * The phrase as it turns (`turnPhrase`): the one shown and, over it, the one leaving, the only two drawn. A phrase
 * keeps its key from coming in to leaving, so the words on screen are the ones that leave, at the widths they drew.
 * The first comes with the pill, and the words go with it at once; with Reduce Motion each phrase just takes the last
 * one's place.
 */
function TurningWords({ entries, piece, reduced }: { entries: ActivityEntry[]; piece: LinePiece; reduced: boolean }) {
  const { t } = useTranslation();
  const words = barWords(t, entries, markName, markFaced);
  const [shown, setShown] = useState<PhraseTurn>(() => ({ now: words, was: null, n: 0, since: Date.now() }));
  const [, wake] = useState(0);
  const next = turnPhrase(shown, words, Date.now());
  if (next.shown !== shown) setShown(next.shown);
  const leaving = leavingWords(next.shown, reduced, Date.now());
  useEffect(() => {
    if (next.wait === 0) return;
    const timer = setTimeout(() => wake((k) => k + 1), next.wait);
    return () => clearTimeout(timer);
  }, [next.wait]);
  return (
    <View style={styles.words}>
      {leaving ? <BarWords key={shown.n - 1} words={leaving} piece={piece} leaving /> : null}
      <BarWords key={shown.n} words={shown.now} piece={piece} enter={shown.n > 0 && !reduced} />
    </View>
  );
}

/**
 * The line's words in the pieces that give way in turn (`barWords`): the agents' and the " · " after them, then
 * who is typing, then who records (after their mark and faces), whose names alone end in "…". Each piece that can end
 * in "…" keeps to the width it drew (`lineFit`), so what follows comes right after it; the agents' words cut to a
 * sliver leave the line.
 */
function BarWords({
  words: [agents, sep, typers, typing, voiceSep, recorders, recording],
  piece,
  enter = false,
  leaving = false,
}: {
  words: LineWords;
  piece: LinePiece;
  /** Comes up from below. */
  enter?: boolean;
  /** Rises and fades over the phrase taking its place. */
  leaving?: boolean;
}) {
  const { colors: c } = useTheme();
  const [drawn, setDrawn] = useState<LineDrawn>({});
  // 0 below, 1 in place, 2 gone above.
  const at = useSharedValue(enter ? 0 : 1);
  useEffect(() => {
    at.value = withTiming(leaving ? 2 : 1, TURN);
  }, [leaving, at]);
  const turn = useAnimatedStyle(() => ({
    opacity: 1 - Math.abs(1 - at.value),
    transform: [{ translateY: 6 * (1 - at.value) }],
  }));
  const measure = (part: keyof LineDrawn) => (e: TextLayoutEvent) => {
    const width = e.nativeEvent.lines[0]?.width ?? 0;
    setDrawn((d) => narrowDrawn(d, part, width));
  };
  const fit = lineFit(drawn, Boolean(typing || recording));
  return (
    <Animated.View
      style={[styles.words, typing && recording ? styles.wrap : undefined, leaving && StyleSheet.absoluteFill, turn]}
    >
      {agents && fit.agents !== null ? (
        <View style={styles.agents}>
          {piece(agents, [styles.shrink, { maxWidth: fit.agents }], measure("agents"))}
          {sep ? piece(sep) : null}
        </View>
      ) : null}
      {typing && recording ? (
        <View style={[styles.group, styles.beforeMark, agents ? styles.afterWords : undefined]}>
          <TypingDots color={c.muted} />
          <View style={[styles.people, styles.giveWay]}>
            {piece(typers, [styles.shrink, { maxWidth: fit.typers }], measure("typers"))}
            {piece(typing)}
            {voiceSep ? piece(voiceSep) : null}
          </View>
        </View>
      ) : typing ? (
        <View style={styles.people}>
          {piece(typers, [styles.shrink, { maxWidth: fit.typers }], measure("typers"))}
          {piece(typing)}
        </View>
      ) : null}
      {recording ? (
        <View style={[styles.group, agents && !typing ? styles.afterWords : undefined]}>
          <RecordingBars color={c.muted} />
          <View style={[styles.people, styles.giveWay]}>
            {piece(recorders, [styles.shrink, { maxWidth: fit.recorders }], measure("recorders"))}
            {piece(recording)}
          </View>
        </View>
      ) : null}
    </Animated.View>
  );
}

/** One round of the typing dots and of the recording bars. */
const MARK_ROUND_MS = 1200;
/** A bar at rest: a third of its height. */
const BAR_LOW = 0.34;
/** A bar's round: tallest at 40% of it, low again by 80% (the web's `.ac-typing__bars`). */
const BAR_ROUND = css.keyframes({
  0: { transform: [{ scaleY: BAR_LOW }] },
  0.4: { transform: [{ scaleY: 1 }] },
  0.8: { transform: [{ scaleY: BAR_LOW }] },
  1: { transform: [{ scaleY: BAR_LOW }] },
});
/** A dot's round: up and bright at 30% of it, back down by 60% (the web's `.ac-typing__dots`). */
const DOT_ROUND = css.keyframes({
  0: { opacity: 0.4, transform: [{ translateY: 0 }] },
  0.3: { opacity: 1, transform: [{ translateY: -2 }] },
  0.6: { opacity: 0.4, transform: [{ translateY: 0 }] },
  1: { opacity: 0.4, transform: [{ translateY: 0 }] },
});
/**
 * Mark `i` of a row trails the one before it by `lag` ms. The delay is negative (a round earlier), so every mark starts
 * at once, already that far into its round: none sits still at mount waiting for its turn.
 */
const trailing = (i: number, lag: number) => i * lag - MARK_ROUND_MS;

/**
 * Three bars rising and falling in turn while someone records a voice message (the web's `.ac-typing__bars`), where
 * the dots are for typing. They loop on the UI thread (a CSS animation: no render per frame while someone records),
 * hold while the screen isn't showing (`LivePause`), and stand still with Reduce Motion.
 */
export function RecordingBars({ color }: { color: string }) {
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  return (
    <View style={styles.bars} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {[0.34, 0.75, 0.5].map((still, i) => (
        <Animated.View
          key={still}
          style={[
            styles.bar,
            { backgroundColor: color, transform: [{ scaleY: reduced ? still : BAR_LOW }] },
            // Each bar 0.2 s after the one before.
            reduced ? null : loopStyle(BAR_ROUND, MARK_ROUND_MS, "linear", trailing(i, 200), paused),
          ]}
        />
      ))}
    </View>
  );
}

/**
 * Three dots rising in turn while only people type (the web's `.ac-typing__dots`), on the UI thread as the bars are;
 * still with Reduce Motion.
 */
function TypingDots({ color }: { color: string }) {
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  return (
    <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {[0, 1, 2].map((i) => (
        <Animated.View
          key={i}
          style={[
            styles.dot,
            { backgroundColor: color, opacity: 0.4 },
            // Each dot 0.15 s after the one before.
            reduced ? null : loopStyle(DOT_ROUND, MARK_ROUND_MS, "linear", trailing(i, 150), paused),
          ]}
        />
      ))}
    </View>
  );
}

/** The stop's circle at the end of the pill over the field, and the room around it that makes the finger's target. */
const STOP = 32;
const STOP_ROOM = (TOUCH - STOP) / 2;

const styles = StyleSheet.create({
  // As wide as the box under it, its edges on the box's, whatever it says: a turning phrase or a face coming and going
  // never moves its edge. Bare, as the return that rests in it (`Returns` `line`). On Android a finger's 48-point row
  // with the 28-point line in its middle, as the waiting bars' (`asks.tsx` `BarRow`) and the return's (`Returns`
  // `dock`): "View" and "Stop" keep their touch room around the line (a touch outside the dock's box never reaches
  // them), and the line, the return and the bars keep one height as they replace each other.
  // 8 over what is under it on iOS (the field, `ChatScreen`'s `lineDocked`).
  dock: Platform.OS === "android" ? { paddingVertical: (TOUCH - 28) / 2 } : { paddingBottom: 8 },
  // The field's columns (`FIELD_COLUMNS`): the face over its "+", the words where its words start, the last word
  // ending where its last button ends.
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: FIELD_COLUMNS.gap,
    // One line, a second only for a name that needs it.
    minHeight: 28,
    paddingVertical: 2,
    paddingHorizontal: FIELD_COLUMNS.inset,
    // Nothing clips: the faces' auras reach past the line's 28 points (the dock's padding takes them).
  },
  // People typing: one line of words, as the web's 20px (the agents' line is 28 for its faces).
  typingPill: { minHeight: 20 },
  typingGlass: { alignSelf: "flex-start", maxWidth: "100%" },
  typingWords: { paddingHorizontal: 12, paddingVertical: 4 },
  // On a page, the line that names a speaker (`PageHead`): the same face, the same gap, the same height.
  pageLine: { flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: PAGE_FACE },
  pageLead: { flexShrink: 0 },
  // On the face's corner, a little past it, as the web's.
  app: { position: "absolute", right: -6, bottom: -5, padding: APP_RING, borderRadius: 5 },
  dots: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  dot: { width: 4, height: 4, borderRadius: 2 },
  bars: { flexDirection: "row", alignItems: "center", gap: 2, height: 12, flexShrink: 0 },
  bar: { width: 3, height: 12, borderRadius: 1.5, opacity: 0.7 },
  // Who records, as a group: the mark, then the words, keeping their width as who types does (the agents'
  // words give way first), the names alone ending in "…". Who types beside them is a group too.
  group: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  // Inside each piece's own width, which never grows past the line.
  beforeMark: { paddingRight: 4 },
  afterWords: { paddingLeft: 4 },
  giveWay: { flexShrink: 1, minWidth: 0 },
  // Beside who types, who records goes on a line of their own when one is short of room: every verb stays whole.
  wrap: { flexWrap: "wrap" },
  // The words take what the marks and the stop leave, so the globe after them stays put while they turn. Who is
  // typing keeps its width: the agents' words before it end in "…" first (the " · " after them goes with their
  // last bit, so it never opens the line), then the names, never what they do.
  words: { flex: 1, flexDirection: "row" },
  agents: { flexDirection: "row", flexShrink: 1, overflow: "hidden" },
  people: { flexDirection: "row", maxWidth: "100%" },
  shrink: { flexShrink: 1 },
  // One agent: its name, then its step, which gives way first (cut with "…", the line's label says it whole).
  awayStep: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 },
  pageStep: { gap: SPACE[2] },
  // Never a share of the step's shrinking: that wrapped it onto a second line and back as the step turned.
  awayName: { flexShrink: 0, maxWidth: "50%" },
  // Its own width, so the time follows the words instead of floating after a fixed gap.
  barStep: { flexShrink: 1000, minWidth: 0 },
  // Two lines: who and its time over the step, each on one line.
  talk: { flex: 1, minWidth: 0 },
  talkTop: { flexDirection: "row", minWidth: 0 },
  talkTime: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  wordsTap: { flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 },
  browser: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 22,
    height: 22,
    borderRadius: 999,
  },
  // Names in ink: semibold on iOS, Material's medium on Android (it has no semibold). Said here, not left to the kit's
  // text: a name in the line is raw text inside a caption, which the kit's own weight never reaches.
  ink: { fontWeight: weightOn(os, weights.semibold) },
  took: { fontVariant: ["tabular-nums"] },
  // The calls' pixels keep their size: the words before them give way.
  // "Ver" after a hand-off's time: the two agents' talk.
  see: { marginLeft: 8, justifyContent: "center" },
  seeText: { fontWeight: "600" },
  clock: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  pressed: { opacity: 0.6 },
  sep: { width: StyleSheet.hairlineWidth * 2, height: 16, marginLeft: 4, marginRight: 2 },
  // In the pill's round end, as far from it as from the top and the bottom.
  stop: {
    width: STOP,
    height: STOP,
    margin: STOP_ROOM,
    borderRadius: STOP / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  stopping: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 },
  stoppingInPill: { paddingHorizontal: SPACE[3] },
});
