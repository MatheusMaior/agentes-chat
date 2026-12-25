import {
  type CodingNote,
  type CodingSessionView,
  type CodingStep,
  type CodingTask,
  codingTaskView,
  type FlowDay,
  type FlowPart,
  linesOf,
  type SessionTalk,
  type Stretch,
  sessionApp,
  sessionNow,
  sessionStopped,
  stepText,
  useCodingSession,
  useMergeCodingSession,
  useSessionTalk,
  workGist,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { dayLabel } from "@agenteschat/client/lib/format";
import { createContext, type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, type ScrollViewInstance, StyleSheet, View, type ViewInstance } from "react-native";
import { KeyboardAvoidingView, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Button,
  Composer,
  FADE_IN,
  type HeaderAction,
  Icon,
  InkOrbit,
  RADIUS,
  RISE_IN,
  RowPressable,
  SCREEN_X,
  SkeletonList,
  Text,
  useReducedMotion,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { MessageText } from "../../chat/MessageText";
import { chatHref } from "../../links/logic";
import { LoadFailed } from "../../shared/FirstUse";
import { useColors, useDirectory, useMeId, useOrgId } from "../../shared/hooks";
import { MONO, PushedHeader } from "../../shared/parts";
import { codingChangeHref, type SessionOpen } from "../logic";
import { FileRows } from "./FileRows";
import { Answers, DecideButton } from "./SessionCard";
import { ChecksFact, factStyles, LineCounts, PullFact, SessionPlace, SessionTime, useOpenUrl } from "./SessionParts";
import { TraceScrubber } from "./SessionTrace";

/** Which step to show, and which tap asked for it: the same column can be tapped twice. */
interface Jump {
  at: number;
  press: number;
}
/** Where a step of the work tells its row, for a jump to it. */
const StepRows = createContext<{ jump: Jump | null; lit: number | null; rows: RefObject<Map<number, ViewInstance>> }>({
  jump: null,
  lit: null,
  rows: { current: new Map() },
});

/**
 * A coding app's session (ADR 0320), the web's panel as a screen: how it went as a trace, what was said and the work
 * between, what changed, and the word on it at the bottom.
 */
export function SessionScreen({ id, opened }: { id: string; opened: SessionOpen }) {
  const { t } = useTranslation();
  const c = useColors();
  const session = useCodingSession(useOrgId(), id, { open: true });
  const [peek, setPeek] = useState<Stretch | null>(null);
  const [jump, setJump] = useState<Jump | null>(opened.at === undefined ? null : { at: opened.at, press: 0 });
  const openUrl = useOpenUrl();
  const { data, task, steps, live } = session;
  const app = data ? sessionApp(data).name : "";
  const url = data && codingTaskView(data).url;
  const { thread } = opened;
  const actions: HeaderAction[] = [];
  if (thread)
    actions.push({
      icon: "reply",
      sf: "text.bubble",
      label: t("coding.session.thread"),
      onPress: () => router.push(chatHref(thread.channelId, thread.rootId)),
    });
  if (url)
    actions.push({
      icon: "out",
      sf: "arrow.up.right.square",
      label: t("approval.openIn", { service: app }),
      onPress: () => openUrl(url),
    });
  return (
    <>
      <PushedHeader title={data?.title ?? t("coding.sessions")} actions={actions} />
      <KeyboardAvoidingView behavior="padding" automaticOffset style={[styles.fill, { backgroundColor: c.bg }]}>
        {data ? (
          <>
            <View style={[styles.top, { borderBottomColor: c.line }]}>
              <View style={styles.place}>
                <View style={styles.grow}>
                  <SessionPlace task={data} peek={peek} />
                </View>
                {peek ? null : <SessionTime session={session} data={data} />}
              </View>
              {data.tracksSteps && (steps.length > 0 || live) ? (
                <TraceScrubber
                  steps={steps}
                  live={live}
                  asking={data.state === "waiting"}
                  onPeek={setPeek}
                  onPick={(at) => setJump((j) => ({ at, press: (j?.press ?? 0) + 1 }))}
                />
              ) : null}
            </View>
            <Flow session={session} data={data} opened={opened} jump={jump} />
          </>
        ) : (
          <ScrollView>
            {task.isError ? <LoadFailed onRetry={() => void task.refetch()} /> : <SkeletonList rows={5} />}
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </>
  );
}

/** How far from the end still counts as reading the end. */
const NEAR = 160;

function Flow({
  session,
  data,
  opened,
  jump,
}: {
  session: CodingSessionView;
  data: CodingTask;
  opened: SessionOpen;
  jump: Jump | null;
}) {
  const { days, live, read } = session;
  const readOnly = !!opened.readOnly;
  const talk = useSessionTalk(useOrgId(), session, data, readOnly);
  const { files, pending, question, asking } = talk;
  const several = days.length > 1;
  const today = days.at(-1)?.key;
  const [unfolded, setUnfolded] = useState<string[]>([]);

  const scroll = useRef<ScrollViewInstance>(null);
  const content = useRef<ViewInstance>(null);
  const changed = useRef<ViewInstance>(null);
  const rows = useRef(new Map<number, ViewInstance>());
  const [lit, setLit] = useState<number | null>(null);
  const showAt = (view: ViewInstance | null | undefined, above: number) => {
    if (!view || !content.current) return;
    view.measureLayout(content.current, (_x, y) =>
      scroll.current?.scrollTo({ y: Math.max(0, y - above), animated: true }),
    );
  };
  const jumpDay = jump && days.find((d) => d.steps.some((s) => s.position === jump.at))?.key;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each tap on a moment, once its day is here
  useEffect(() => {
    if (!jump || !jumpDay) return;
    setUnfolded((d) => (d.includes(jumpDay) ? d : [...d, jumpDay]));
    setLit(jump.at);
    // Once its day and its work are unfolded.
    const show = setTimeout(() => showAt(rows.current.get(jump.at), 120), 250);
    const rest = setTimeout(() => setLit(null), 1900);
    return () => {
      clearTimeout(show);
      clearTimeout(rest);
    };
  }, [jumpDay, jump?.press]);

  // Opened at the end of a short session, at the start of one of days, or at the files when it is to review them.
  const ready = days.length > 0 || files.length > 0 || !!read.data || read.isError;
  const landing = useRef<"end" | "files" | "top" | null>(opened.review ? "files" : jump ? "top" : "end");
  const atEnd = useRef(!several && !opened.review && !jump);
  const land = () => {
    const to = landing.current;
    if (to === "files") {
      if (!files.length || !talk.from) return;
      landing.current = null;
      requestAnimationFrame(() => showAt(changed.current, SPACE[2]));
    } else if (to === "end") {
      landing.current = null;
      if (!several) scroll.current?.scrollToEnd({ animated: false });
    } else if (atEnd.current) scroll.current?.scrollToEnd({ animated: true });
  };

  const parts = (day: FlowDay) =>
    day.parts.map((part, i) =>
      part === asking ? (
        <Said key={part.key} text={question} />
      ) : (
        <Part key={part.key} part={part} live={live && !pending && day.key === today && i === day.parts.length - 1} />
      ),
    );
  const flow: ReactNode[] = several
    ? days.map((day) => (
        <Day
          key={day.key}
          day={day}
          open={day.key === today || unfolded.includes(day.key)}
          onToggle={
            day.key === today
              ? undefined
              : () => setUnfolded((d) => (d.includes(day.key) ? d.filter((k) => k !== day.key) : [...d, day.key]))
          }
        >
          {parts(day)}
        </Day>
      ))
    : days.flatMap(parts);
  // It comes last, right above its answers: the changes go before it.
  let asked: ReactNode = null;
  if (asking && !several) asked = flow.pop();
  else if (question && !asking) asked = <Said key="asked" text={question} />;
  if (files.length > 0)
    flow.push(
      <View key="files" ref={changed} collapsable={false}>
        <FileRows
          files={files}
          total={talk.total}
          notes={talk.notes}
          onOpen={(path) => router.push(codingChangeHref(data.id, path, readOnly))}
        />
      </View>,
    );
  if (asked) flow.push(asked);
  if (pending) flow.push(<Bubble key="pending" text={pending} pending />);
  if (talk.reading) flow.push(<Working key="now" session={session} data={data} heard={talk.heard} />);

  const step = useMemo(() => ({ jump, lit, rows }), [jump, lit]);
  return (
    <StepRows.Provider value={step}>
      <ScrollView
        ref={scroll}
        style={styles.fill}
        contentContainerStyle={styles.flow}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        scrollEventThrottle={32}
        onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
          atEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < (several ? 24 : NEAR);
        }}
        onContentSizeChange={() => ready && land()}
      >
        <View ref={content} collapsable={false} style={styles.parts}>
          {flow.length ? flow : <Empty session={session} data={data} />}
        </View>
      </ScrollView>
      <Foot session={session} data={data} talk={talk} />
    </StepRows.Provider>
  );
}

function Foot({ session, data, talk }: { session: CodingSessionView; data: CodingTask; talk: SessionTalk }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  // The home indicator's room goes as the keyboard comes up over it.
  const keyboard = useReanimatedKeyboardAnimation();
  const home = useAnimatedStyle(() => ({ height: insets.bottom * (1 - keyboard.progress.get()) }));
  const { act, live, steps } = session;
  const { view, answerable, permission } = talk;
  const { app, url, prUrl } = view;
  const merge = useMergeCodingSession(useOrgId(), data.id);
  const error = merge.error ?? act.error;
  const quiet = data.state === "disconnected" || data.state === "failed" || data.state === "stopped";
  const queued = merge.data?.queued === true;
  const rows: ReactNode[] = [];
  if (quiet)
    rows.push(
      <View key="quiet" style={styles.ship}>
        <Text variant="footnote" style={styles.grow}>
          {sessionStopped(t, data, steps)}
        </Text>
        {data.state === "disconnected" && view.refresh ? (
          <Button
            variant="secondary"
            size="sm"
            label={t("coding.checkConnection")}
            loading={act.isPending}
            onPress={() => act.mutate({ action: "refresh" })}
          />
        ) : null}
      </View>,
    );
  if (permission)
    rows.push(
      <View key="permission" style={styles.asks}>
        <Text variant="small" tone="ink">
          {t("coding.session.permission", { app })}
        </Text>
        {view.canStop && url ? <DecideButton app={app} url={url} /> : null}
      </View>,
    );
  if (answerable && view.canSend) rows.push(<Answers key="answers" data={data} act={act} />);
  if (prUrl)
    rows.push(
      <View key="ship" style={styles.ship}>
        <View style={[factStyles.line, styles.grow]}>
          <ChecksFact task={data} />
          {talk.unchecked ? <Text variant="footnote">{t("coding.session.checks.none")}</Text> : null}
          <PullFact url={prUrl} />
        </View>
        {talk.mergeable ? (
          <Button
            variant="primary"
            size="sm"
            label={t(queued ? "coding.session.queued" : "coding.session.merge")}
            disabled={data.ci === "failed" || data.ci === "pending" || queued}
            loading={merge.isPending}
            onPress={() => merge.mutate()}
          />
        ) : null}
      </View>,
    );
  if (error)
    rows.push(
      <Text key="error" variant="footnote" tone="danger" accessibilityRole="alert">
        {errorText(t, error, i18n.language)}
      </Text>,
    );
  if (view.canSend)
    rows.push(
      <Composer
        key="composer"
        placeholder={t(`coding.session.${answerable ? "orAnswer" : live ? "steer" : "another"}` as const)}
        draftKey={`coding:${data.id}`}
        onSend={(words) => talk.send(words.trim())}
        working={
          live && view.canStop
            ? { stop: { label: t("issues.work.stop"), onStop: () => act.mutate({ action: "stop" }) } }
            : null
        }
      />,
    );
  if (!rows.length) return <Animated.View style={home} />;
  return (
    <View style={[styles.foot, { borderTopColor: c.line, backgroundColor: c.bg }]}>
      {rows}
      <Animated.View style={home} />
    </View>
  );
}

/** Nothing told yet: what the app last said of itself. */
function Empty({ session, data }: { session: CodingSessionView; data: CodingTask }) {
  const { t } = useTranslation();
  if (session.read.isPending) return <SkeletonList rows={4} />;
  return data.text ? <Said text={data.text} /> : <Text variant="small">{sessionStopped(t, data, session.steps)}</Text>;
}

function Working({ session, data, heard }: { session: CodingSessionView; data: CodingTask; heard: boolean }) {
  const { t } = useTranslation();
  return (
    <NowLine
      text={heard && data.state === "working" ? t("coding.session.reading") : sessionNow(t, data, session.steps)}
    />
  );
}

function NowLine({ text }: { text: string }) {
  const c = useColors();
  const reduced = useReducedMotion();
  return (
    <View style={styles.now} accessibilityLiveRegion="polite">
      <View style={styles.orbit}>
        <InkOrbit size={14} color={c.ink2} />
      </View>
      <Animated.View key={text} entering={reduced ? undefined : FADE_IN} style={styles.grow}>
        <Text variant="small" tone="ink">
          {text}
        </Text>
      </Animated.View>
    </View>
  );
}

function Said({ text }: { text: string }) {
  return <MessageText body={text} small />;
}

function Bubble({
  text,
  who,
  note,
  pending = false,
}: {
  text: string;
  who?: string | undefined;
  note?: CodingNote | null;
  pending?: boolean;
}) {
  const c = useColors();
  const reduced = useReducedMotion();
  return (
    <Animated.View
      entering={pending && !reduced ? RISE_IN : undefined}
      style={[styles.bubble, { backgroundColor: c.bubble }, pending && styles.pending]}
    >
      {who ? <Text variant="label">{who}</Text> : null}
      {note ? (
        <Text variant="caption" tone="muted" style={styles.where}>
          {`${note.path}:${note.line}`}
        </Text>
      ) : null}
      <Text variant="small" tone="ink" selectable>
        {note?.text ?? text}
      </Text>
    </Animated.View>
  );
}

function Part({ part, live }: { part: FlowPart; live: boolean }) {
  const meId = useMeId();
  const dir = useDirectory();
  if (part.kind === "work") return <Work steps={part.steps} live={live} />;
  if (part.who === "app") return <Said text={part.text} />;
  // Someone else's words say whose they are.
  const who = part.userId && part.userId !== meId ? dir.memberById.get(part.userId)?.name : undefined;
  return <Bubble text={part.text} who={who} note={part.note} />;
}

function Day({
  day,
  open,
  onToggle,
  children,
}: {
  day: FlowDay;
  open: boolean;
  /** None: today's, always open. */
  onToggle: (() => void) | undefined;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const name = dayLabel(t, i18n.language, day.at);
  const count = day.steps.length > 0 ? t("chat.work.steps", { count: day.steps.length }) : "";
  const head = (
    <>
      <Text variant="cardTitle">{name}</Text>
      <Text variant="footnote" style={styles.grow}>
        {count}
      </Text>
      <LineCounts {...linesOf(day.steps)} />
    </>
  );
  return (
    <View style={styles.day}>
      {onToggle ? (
        <RowPressable
          onPress={onToggle}
          accessibilityRole="button"
          accessibilityLabel={[name, count].filter(Boolean).join(", ")}
          accessibilityState={{ expanded: open }}
          radius={RADIUS.md}
          style={styles.dayHead}
        >
          {head}
          <View style={open ? styles.turned : null}>
            <Icon name="chev" size={16} color={c.faint} />
          </View>
        </RowPressable>
      ) : (
        <View style={styles.dayHead} accessibilityRole="header">
          {head}
        </View>
      )}
      {open ? <View style={styles.parts}>{children}</View> : null}
    </View>
  );
}

/** A long stretch of work shows its last steps, the rest behind a tap. */
const SHOWN = 40;
function Work({ steps, live }: { steps: CodingStep[]; live: boolean }) {
  const { t } = useTranslation();
  const { jump } = useContext(StepRows);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const here = jump !== null && steps.some((s) => s.position === jump.at);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each tap on a moment
  useEffect(() => {
    if (!here) return;
    setOpen(true);
    setAll(true);
  }, [here, jump?.press]);
  const last = steps.at(-1);
  const hidden = all ? 0 : Math.max(0, steps.length - SHOWN);
  return (
    <View style={styles.work}>
      {steps.length === 1 && last && !live ? (
        <Step step={last} />
      ) : (
        <Button
          variant="text"
          size="sm"
          muted
          wrap
          label={workGist(t, steps)}
          expanded={open}
          onPress={() => setOpen(!open)}
        />
      )}
      {open && steps.length > 1 ? (
        <View style={styles.steps}>
          {hidden > 0 ? (
            <Button
              variant="text"
              size="sm"
              label={t("coding.session.earlier", { count: hidden })}
              onPress={() => setAll(true)}
            />
          ) : null}
          {steps.slice(hidden).map((step) => (
            <Step key={step.position} step={step} />
          ))}
        </View>
      ) : null}
      {live && last ? <NowLine text={stepText(t, last)} /> : null}
    </View>
  );
}

function Step({ step }: { step: CodingStep }) {
  const { t } = useTranslation();
  const c = useColors();
  const { lit, rows } = useContext(StepRows);
  const { position } = step;
  return (
    <View
      collapsable={false}
      ref={(view) => {
        if (view) rows.current.set(position, view);
        else rows.current.delete(position);
      }}
      style={[styles.step, lit === position && { backgroundColor: c.plate }]}
    >
      <Text
        variant="footnote"
        tone={step.status === "failed" ? "danger" : step.kind === "edit" || step.kind === "ship" ? "ink" : "muted"}
        style={styles.grow}
      >
        {stepText(t, step)}
      </Text>
      <LineCounts {...step} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  top: {
    paddingHorizontal: SCREEN_X,
    paddingVertical: SPACE[2],
    gap: SPACE[1],
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  place: { flexDirection: "row", alignItems: "center", gap: SPACE[3] },
  flow: { paddingHorizontal: SCREEN_X, paddingVertical: SPACE[4] },
  parts: { gap: SPACE[4] },
  day: { gap: SPACE[3] },
  dayHead: { flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingVertical: SPACE[2] },
  turned: { transform: [{ rotate: "180deg" }] },
  work: { gap: SPACE[2] },
  steps: { gap: SPACE[1] },
  step: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE[3],
    paddingVertical: SPACE[1],
    borderRadius: RADIUS.sm,
  },
  // The orbit stands on the words' first line.
  now: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  orbit: { height: 20, justifyContent: "center" },
  bubble: {
    alignSelf: "flex-end",
    maxWidth: "86%",
    paddingHorizontal: SPACE[4],
    paddingVertical: SPACE[2],
    borderRadius: RADIUS.xl,
    gap: SPACE[1],
  },
  pending: { opacity: 0.6 },
  where: { fontFamily: MONO },
  foot: {
    paddingHorizontal: SCREEN_X,
    paddingVertical: SPACE[2],
    gap: SPACE[3],
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  ship: { flexDirection: "row", alignItems: "center", gap: SPACE[3] },
  asks: { gap: SPACE[3] },
});
