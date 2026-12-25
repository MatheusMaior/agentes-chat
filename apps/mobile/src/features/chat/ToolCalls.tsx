import {
  type Approval,
  type ConnectorCatalog,
  isScreenTool,
  keys,
  type ScreenKind,
  useApi,
  useRun,
  useTaskSteps,
} from "@agenteschat/client";
import type { Activity, ActivityKind } from "@agenteschat/client/lib/activity";
import { approvalPhase, PHASE_STATUS } from "@agenteschat/client/lib/approval-card";
import { stepsAround } from "@agenteschat/client/lib/approval-review";
import { formatBytes } from "@agenteschat/client/lib/files";
import { formatTime } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  appKey,
  callLogo,
  formatDuration,
  formatLineTime,
  leftOutLine,
  oneCall,
  quietLine,
  quietWork,
  replySteps,
  savedOneLine,
  type ToolItem,
  type ToolLine,
  type ToolState,
  toolApps,
  toolCalls,
  toolItemsSaved,
  toolLineHint,
  toolNow,
  toolPhrase,
  toolsCappedLine,
  toolWhy,
  type Work,
  workApps,
  workFromSteps,
  workMeta,
  workSteps,
} from "@agenteschat/client/lib/work";
import { useShowsWork } from "@agenteschat/client/lib/work-context";
import type { AgentColorName } from "@agenteschat/ui/agent/engine";
import { type QueryClient, QueryObserver, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, type TextStyle, View } from "react-native";
import Animated, {
  css,
  cubicBezier,
  type EntryExitAnimationFunction,
  FadeIn,
  FadeOut,
  withTiming,
} from "react-native-reanimated";
import { useLivePaused } from "@/agent/live";
import { loopStyle } from "@/agent/loop";
import { BREATH_MS, breathDelay, breathRound } from "@/agent/orbit";
import { useOrg } from "@/providers/org";
import {
  CHROME_MAX_SCALE,
  Icon,
  type IconName,
  motion,
  PixelDone,
  PixelFail,
  PixelOrbit,
  PixelStopped,
  Pressable,
  ROW_PRESS_DELAY,
  Text,
  TOUCH,
  useReducedMotion,
} from "@/ui";
import { openAgentView } from "../agents/AgentProfileScreen";
import { ConnectorIcon, IconTile } from "../connectors/ConnectorIcon";
import { useColors, useOrgId } from "../shared/hooks";
import { MONO, tapHaptic } from "../shared/parts";
import { AccountSwitchLine } from "./AccountRef";
import { useRowGrows } from "./ClippedMessage";
import { CodeCard } from "./CodeCard";
import { keepOpen, keptOpen } from "./kept-sizes";
import { CHAT_TEXT_MAX_SCALE } from "./logic";
import { useMessageCardFrame } from "./look";
import { MessageText } from "./MessageText";
import { useRowEnv } from "./row-env";
import { outputTail } from "./turn";

/**
 * The tools of one reply, as on the web (`ToolCalls.tsx`, the UI kit's `ToolBlock`): one
 * flat card that stays one line while the agent works (the apps' logos, what it does now, the pixel mark)
 * and opens on a tap into every call, each opening again into what it ran or was given and answered. What
 * the agent said between calls sits inside, muted. The words come from the shared model
 * (`@agenteschat/client/lib/work`).
 */

/** Our own tools by what they do: their icon on the tile (a connector's call shows its mark). */
const KIND_ICON: Partial<Record<ActivityKind, IconName>> = {
  readingDrive: "drive",
  writingDrive: "drive",
  exportingFile: "drive",
  importingFile: "drive",
  uploadingArtifact: "drive",
  fetchingFile: "file",
  pcFiles: "file",
  creatingImage: "image",
  creatingVideo: "play",
  creatingIssue: "issue",
  updatingIssue: "issue",
  readingIssues: "issue",
  startingTask: "issue",
  listingTasks: "issue",
  checkingTask: "issue",
  cancelingTask: "issue",
  searchingMemory: "brain",
  updatingMemory: "brain",
  gettingContext: "brain",
  checkingCalendar: "clock",
  schedulingEvent: "clock",
  schedulingReminder: "bell",
  cancelingReminder: "bell",
  listingReminders: "bell",
  followingUp: "clock",
  cancelingFollowUp: "clock",
  creatingRoutine: "clock",
  updatingRoutine: "clock",
  listingRoutines: "clock",
  writingWiki: "doc",
  readingWiki: "doc",
  linkingWiki: "doc",
  askingQuestion: "help",
  askingLocation: "help",
  reacting: "smile",
  sendingGif: "image",
  sendingSticker: "smile",
  openingSkill: "sparkle",
  consultingSkill: "sparkle",
  runningSkillScript: "code",
  runningSkillScriptAny: "code",
  runningCode: "code",
  browsing: "globe",
  checkingComputer: "laptop",
  checkingUsage: "chart",
  findingAgent: "agent",
  proposingMission: "flag",
  suggestingCodeSession: "code",
  messagingMission: "flag",
  updatingPlan: "flag",
  reportingProgress: "flag",
  askingDecision: "flag",
  requestingReview: "flag",
  requestingApproval: "shield",
  creatingChannel: "hash",
  askingAgent: "agent",
  tellingAgent: "agent",
  findingTools: "search",
  runningCommand: "code",
  runningCommandAny: "code",
  usingScreen: "laptop",
  waitingForDevice: "wait",
  cloningRepo: "code",
  listingRepos: "code",
  updatingCode: "code",
  openingPullRequest: "code",
  handingOff: "clock",
  recordingFindings: "flag",
  deliveringMission: "flag",
  requestingAccess: "shield",
  requestingSecret: "lock",
  queryingDatabase: "server",
};

/** How many logos the closed line stacks (a phone has no room for more). */
const LOGOS_MAX = 4;

/** Draws a call's logo (`useCallLogo`). */
export type CallLogo = (a: Activity, size?: number) => ReactNode;

type CatalogConnectors = ConnectorCatalog["connectors"];
const NO_CONNECTORS: CatalogConnectors = [];
/** As long as the catalog's own query keeps it fresh (`useCatalog`). */
const CATALOG_STALE_MS = 10 * 60_000;

/** The connectors' catalog as the calls' logos read it: its cached list, and who to tell when it changes. */
interface CatalogStore {
  get: () => CatalogConnectors | undefined;
  subscribe: (listener: () => void) => () => void;
}

/** One store per query client (a server's cache), made on its first read. */
const catalogStores = new WeakMap<QueryClient, CatalogStore>();

/**
 * The connectors' catalog for calls' logos (the query `useCatalog` reads, fetched as it fetches it), through one
 * observer for every block on screen: each reply with tools observed the catalog's query on its own, and the list
 * mounts a row each time it scrolls into view. The observer starts with the first block that reads it and stops with
 * the last.
 */
function catalogStoreOf(qc: QueryClient, api: ReturnType<typeof useApi>): CatalogStore {
  const kept = catalogStores.get(qc);
  if (kept) return kept;
  const listeners = new Set<() => void>();
  let stop: (() => void) | null = null;
  const store: CatalogStore = {
    get: () => qc.getQueryData<ConnectorCatalog>(keys.catalog)?.connectors,
    subscribe: (listener) => {
      listeners.add(listener);
      if (!stop) {
        const observer = new QueryObserver<ConnectorCatalog>(qc, {
          queryKey: keys.catalog,
          queryFn: () => api.connectors.catalog(),
          staleTime: CATALOG_STALE_MS,
        });
        stop = observer.subscribe(() => {
          for (const told of [...listeners]) told();
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0 || !stop) return;
        stop();
        stop = null;
      };
    },
  };
  catalogStores.set(qc, store);
  return store;
}

/**
 * A call's logo: its service's mark as the connectors screens draw it (`callLogo`), or the icon of one of our tools.
 * The task manager draws what a task uses now with it too (ADR 0128).
 */
export function useCallLogo(): CallLogo {
  const store = catalogStoreOf(useQueryClient(), useApi());
  const connectors = useSyncExternalStore(store.subscribe, store.get, store.get);
  return (a: Activity, size = 20): ReactNode => {
    const logo = callLogo(a, connectors ?? NO_CONNECTORS);
    if (logo.kind === "service")
      return <ConnectorIcon def={logo.def} label={logo.label} image={logo.image} size={size} />;
    return <IconTile name={logo.kind === "mail" ? "mail" : (KIND_ICON[a.kind] ?? "server")} size={size} />;
  };
}

// ── The block ────────────────────────────────────────────────────────────────

export interface BlockLine {
  key: string;
  state: ToolState;
  logo: ReactNode;
  /** "Consultando o GitHub…", "Consultou o GitHub", "Rodou 12 linhas de python · saída 1 kB". */
  label: string;
  /** The tool's own name or the built-in's label: read aloud, not drawn (no room on a phone). */
  hint: string | null;
  /** "1,2 s", or "Stopped" on the call the run was stopped during. */
  time?: string;
  /** "×5": several calls of the same kind in a row. */
  count?: string;
  /** Why it failed, under the line. */
  why?: string | null;
  /** Its open view; without it the line doesn't open. */
  detail?: ReactNode;
  /** Opens by itself (a call running code shows it as it runs). */
  defaultOpen?: boolean;
}

export type BlockItem = { kind: "line"; line: BlockLine } | { kind: "note"; key: string; node: ReactNode };

interface BlockHead {
  /** What it does now ("Consultando o banco…"), or "Usou 5 ferramentas" once done. */
  text: string;
  /** Changes when what it does changes: the words come up again. */
  textKey?: string;
  /** The mark after the words: the orbit while it works; none once done. */
  state?: ToolState;
  /** "4 passos" while it works: read aloud only (the phone's line has no room for it). */
  count?: string;
  /** "6 s" once done. */
  time?: string;
}

const EASE_OUT = motion.easeOut;
/**
 * A new app's logo joins the closed line while the agent works (several a minute): it comes in from 0.9 and clear, on
 * the strong ease-out, never from nothing and never with a bounce (nothing was flung).
 */
const LOGO_IN: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.9 }] },
    animations: {
      opacity: withTiming(1, { duration: 160, easing: EASE_OUT }),
      transform: [{ scale: withTiming(1, { duration: 160, easing: EASE_OUT }) }],
    },
  };
};
/** What it does now changed: the new words rise a few points into the line, as quick as a step can change. */
const HEAD_IN: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 6 }] },
    animations: {
      opacity: withTiming(1, { duration: 160, easing: EASE_OUT }),
      transform: [{ translateY: withTiming(0, { duration: 160, easing: EASE_OUT }) }],
    },
  };
};

/**
 * A block someone was just led to ("Ver" on an answer's line) wears the plate this long, the web's message focus
 * (`data-message-focus`): held, then fading. With reduced motion it stays the whole time and goes at once.
 */
const FLASH_MS = 2400;
const FLASH_HOLD_MS = 960;

/** Whether the plate shows: for `ms` once drawn with `at` (when someone was led here), again when `at` changes. */
function useFlash(at: number | null, ms: number) {
  const [on, setOn] = useState(at !== null);
  useEffect(() => {
    setOn(at !== null);
    if (at === null) return;
    const timer = setTimeout(() => setOn(false), ms);
    return () => clearTimeout(timer);
  }, [at, ms]);
  return on;
}

/**
 * The card: a hairline and the app's cut corner (top left small), one line that opens on a tap. `live`:
 * new logos pop in and the line's words come up when they change; a saved block draws still. A single call (`one`)
 * is its own line, with nothing to open around it: what was said goes in that line's open view.
 */
export function ToolBlock({
  logos,
  head,
  items,
  color,
  label,
  live = false,
  defaultOpen = false,
  flash = null,
  onToggle,
  one = false,
  keep,
}: {
  logos: { key: string; node: ReactNode }[];
  head: BlockHead;
  items: BlockItem[];
  color: AgentColorName;
  /** The block's name for screen readers ("O que a Ana fez"). */
  label: string;
  live?: boolean;
  /** Starts open (questions to other agents still out). */
  defaultOpen?: boolean;
  /** When someone was led here ("Ver" on an answer's line): the card wears a plate a moment, as the web does. */
  flash?: number | null;
  /** Opened (load the saved steps) or closed; with `one`, its line. */
  onToggle?: (open: boolean) => void;
  /** The work is one call: its line in place of the head ("Criou uma rotina", not "Usou 1 ferramenta"). */
  one?: boolean;
  /** In a conversation's row: whether it is open is kept by this key (`keptOpen`), so it comes back as it was left. */
  keep?: string | undefined;
}) {
  const c = useColors();
  const card = useMessageCardFrame();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(() => defaultOpen || keptOpen(keep));
  const flashing = useFlash(flash, reduced ? FLASH_MS : FLASH_HOLD_MS);
  const moving = live && !reduced;
  const only = one ? items.find((i) => i.kind === "line") : undefined;
  const plate = flashing ? (
    // Under the card's words (drawn first), never over them.
    <Animated.View
      pointerEvents="none"
      exiting={reduced ? undefined : FadeOut.duration(FLASH_MS - FLASH_HOLD_MS)}
      style={[StyleSheet.absoluteFill, { backgroundColor: c.plate }]}
    />
  ) : null;
  if (only?.kind === "line") {
    const notes = items.flatMap((i) => (i.kind === "note" ? [i] : []));
    const detail =
      notes.length > 0 ? (
        <>
          {notes.map((n) => (
            <View key={n.key}>{n.node}</View>
          ))}
          {only.line.detail}
        </>
      ) : (
        only.line.detail
      );
    return (
      <View style={[styles.block, card.style]}>
        {plate}
        <View style={styles.one}>
          <Line line={{ ...only.line, detail }} color={color} onToggle={onToggle} keep={keep} />
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.block, card.style]}>
      {plate}
      <Pressable
        onPress={() => {
          tapHaptic();
          setOpen(!open);
          keepOpen(keep, !open);
          onToggle?.(!open);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[label, head.text, head.count, head.time].filter(Boolean).join(", ")}
        // A row inside a scrolling conversation: it lights a beat late, so a scroll that starts on it never flashes it.
        unstable_pressDelay={ROW_PRESS_DELAY}
        style={({ pressed }) => [styles.head, pressed && { backgroundColor: c.plateSoft }]}
      >
        {logos.length > 0 ? (
          <View style={styles.logos}>
            {logos.slice(0, LOGOS_MAX).map((l, i) => (
              <Animated.View
                key={l.key}
                entering={moving ? LOGO_IN : undefined}
                style={[styles.stacked, i > 0 && styles.overlap, { borderColor: card.fill }]}
              >
                {l.node}
              </Animated.View>
            ))}
          </View>
        ) : null}
        {/* The new words come up inside the line, never over the divider under it. */}
        <View style={[styles.grow, styles.clip]}>
          <Animated.View key={head.textKey ?? head.text} entering={moving ? HEAD_IN : undefined}>
            <Breathing on={head.state === "run"}>
              <Text variant="label" tone="ink2" numberOfLines={1}>
                {head.text}
              </Text>
            </Breathing>
          </Animated.View>
        </View>
        {head.time ? (
          <Text variant="caption" tone="faint" style={styles.num} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
            {head.time}
          </Text>
        ) : null}
        {head.state ? <Mark state={head.state} color={color} /> : null}
        <View style={open ? styles.flip : undefined}>
          <Icon name="chev" size={13} color={c.faint} />
        </View>
      </Pressable>
      {open ? (
        <Animated.View
          entering={reduced ? undefined : FadeIn.duration(200)}
          style={[styles.lines, { borderTopColor: c.line }]}
        >
          {items.map((item) =>
            item.kind === "note" ? (
              <View key={item.key} style={styles.note}>
                {item.node}
              </View>
            ) : (
              <Line key={item.line.key} line={item.line} color={color} />
            ),
          )}
        </Animated.View>
      ) : null}
    </View>
  );
}

/**
 * One call: logo, phrase, time, mark; a tap opens what it ran or was given and answered. The phrase wraps, whole:
 * the logo, the time and the mark stay level with its first line.
 */
function Line({
  line,
  color,
  onToggle,
  keep,
}: {
  line: BlockLine;
  color: AgentColorName;
  onToggle?: (open: boolean) => void;
  /** A block's lone line: whether it is open is kept as the block's is (`ToolBlock`'s `keep`). */
  keep?: string | undefined;
}) {
  const c = useColors();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(() => line.defaultOpen === true || keptOpen(keep));
  const grows = useRowGrows();
  // Open while it runs (its code), it folds when the call ends; a tap opens it again.
  const running = useRef(line.state === "run");
  useEffect(() => {
    if (running.current && line.state !== "run") setOpen(false);
    running.current = line.state === "run";
  }, [line.state]);
  const opens = Boolean(line.detail);
  const said = [line.label, line.hint, line.count, line.time].filter(Boolean).join(", ");
  const row = (
    <>
      <View style={styles.logo}>{line.logo}</View>
      <View style={styles.grow}>
        <Breathing on={line.state === "run"}>
          <Text variant="footnote" tone="ink2" style={[styles.medium, styles.firstLine]}>
            {line.label}
          </Text>
        </Breathing>
      </View>
      {line.count ? (
        <Text
          variant="caption"
          tone="faint"
          style={[styles.num, styles.level]}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
        >
          {line.count}
        </Text>
      ) : null}
      {line.time ? (
        <Text
          variant="caption"
          tone="faint"
          style={[styles.num, styles.level]}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
        >
          {line.time}
        </Text>
      ) : null}
      <View style={styles.level}>
        <Mark state={line.state} color={color} />
      </View>
    </>
  );
  return (
    // A failed call says so by its mark and its reason, on the block's own surface (no tinted plate).
    <View style={styles.line}>
      {opens ? (
        <Pressable
          onPress={() => {
            tapHaptic();
            grows?.(!open);
            setOpen(!open);
            keepOpen(keep, !open);
            onToggle?.(!open);
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={said}
          unstable_pressDelay={ROW_PRESS_DELAY}
          style={({ pressed }) => [styles.row, pressed && { backgroundColor: c.plateSoft }]}
        >
          {row}
        </Pressable>
      ) : (
        <View style={styles.row} accessible accessibilityLabel={said}>
          {row}
        </View>
      )}
      {line.why ? (
        <Text variant="caption" tone="danger" style={styles.why}>
          {line.why}
        </Text>
      ) : null}
      {open && opens ? (
        <Animated.View entering={reduced ? undefined : FadeIn.duration(160)} style={styles.detail}>
          {line.detail}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The pixel marks: the orbit while it works, one green pixel when done, an exclamation if it failed. */
function Mark({ state, color }: { state: ToolState; color: AgentColorName }) {
  return (
    <View style={styles.mark}>
      {state === "run" ? (
        <PixelOrbit color={color} size={14} />
      ) : state === "done" ? (
        <PixelDone size={14} />
      ) : state === "fail" ? (
        <PixelFail size={14} />
      ) : (
        <PixelStopped size={12} />
      )}
    </View>
  );
}

/** The stop square's breath (`PixelStop`), each half on a sine's ease. */
const BREATH = css.keyframes(breathRound());
const SINE = cubicBezier(0.37, 0, 0.63, 1);

/**
 * The words of the call running now breathe (1 → 0.6 → 1 every 1.6 s, in step with the stop square): the web
 * shimmers them, which a phone's text can't do without masking. A CSS animation on the UI thread, held while the
 * screen isn't showing: the text never renders again for it. Still with Reduce Motion.
 */
function Breathing({ on, children }: { on: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  const breathing = on && !reduced;
  // Where the shared breath is when it starts, so every breathing line and stop square move together.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again each time it starts breathing
  const startedAt = useMemo(() => Date.now(), [breathing]);
  return (
    <Animated.View style={breathing ? loopStyle(BREATH, BREATH_MS, SINE, breathDelay(startedAt), paused) : undefined}>
      {children}
    </Animated.View>
  );
}

/** Monospace text on a sunken plate: what it printed, or what it was given and answered. */
function Plate({ rows }: { rows: { label?: string; text: string; danger?: boolean }[] }) {
  const c = useColors();
  return (
    <View style={[styles.plate, { backgroundColor: c.sunken, borderColor: c.line }]}>
      {rows.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the plate's rows, in order
        <View key={i} style={styles.plateRow}>
          {r.label ? (
            <Text variant="caption" tone="faint">
              {r.label}
            </Text>
          ) : null}
          <Text selectable style={[styles.mono, { color: r.danger ? c.danger : c.muted }]}>
            {r.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

const bytesOf = (output: readonly { text: string }[]) =>
  output.reduce((n, o) => n + new TextEncoder().encode(o.text).length, 0);

/** A line's open view: the code it ran (and what it printed), else what it was given and answered. */
function lineDetail(t: TFunction, l: ToolLine): ReactNode | undefined {
  const output = l.output ?? [];
  const printed = output.length > 0 ? outputTail(output) : "";
  if (l.code)
    return (
      <>
        <CodeCard lang={l.code.language} text={l.code.source} />
        {printed ? <Plate rows={[{ text: printed, danger: l.state === "fail" }]} /> : null}
      </>
    );
  if (printed) return <Plate rows={[{ text: printed, danger: l.state === "fail" }]} />;
  // What the tool answered, its own words when it failed: only in the open view, never under the line.
  const answer = l.result ?? toolWhy(t, l) ?? l.why;
  if (!l.input && !answer) return undefined;
  return (
    <Plate
      rows={[
        ...(l.input ? [{ label: t("chat.work.gave"), text: l.input }] : []),
        ...(answer
          ? [
              {
                label: l.state === "fail" ? t("chat.work.error") : t("chat.work.answered"),
                text: answer,
                danger: l.state === "fail",
              },
            ]
          : []),
      ]}
    />
  );
}

/** A code call's phrase once done ("Rodou 12 linhas de python · saída 1 kB"), else the shared phrase. */
function lineLabel(t: TFunction, locale: string, l: ToolLine) {
  if (!l.code || l.state !== "done") return toolPhrase(t, l, locale);
  return t("code.ranSummary", {
    count: l.code.source.split("\n").length,
    language: l.code.language,
    size: formatBytes(locale, bytesOf(l.output ?? [])),
  });
}

/** A line of the block from the shared model. */
function blockLine(t: TFunction, locale: string, l: ToolLine, logo: ReactNode): BlockLine {
  return {
    key: l.key,
    state: l.state,
    logo,
    label: lineLabel(t, locale, l),
    hint: toolLineHint(t, l),
    time: l.stopped ? t("run.canceled") : l.ms !== null && l.state !== "run" ? formatLineTime(locale, l.ms) : undefined,
    count: l.count > 1 ? t("chat.work.times", { count: l.count }) : undefined,
    why: l.state === "fail" ? toolWhy(t, l) : null,
    detail: lineDetail(t, l),
    defaultOpen: l.state === "run" && Boolean(l.code),
  };
}

/** A turn's items as its block's lines, each with its logo (the caller's `useCallLogo`, read once per block). */
/**
 * The agent's own MCP servers the run left out, a note each; then its tools cut to what its AI takes in one request,
 * if they were, with where its tools are chosen (`agentId`).
 */
const leftOutNotes = (t: TFunction, work: Work, agentId?: string): BlockItem[] => [
  ...work.leftOut.map(
    (l): BlockItem => ({
      kind: "note",
      key: `left-out-${l.name}`,
      node: (
        <Text variant="footnote" tone="muted">
          {leftOutLine(t, l)}
        </Text>
      ),
    }),
  ),
  ...(work.toolsCapped
    ? [
        {
          kind: "note" as const,
          key: "tools-capped",
          node: (
            <Text variant="footnote" tone="muted">
              {toolsCappedLine(t, work.toolsCapped)}
              {agentId ? (
                <>
                  {" "}
                  <Text
                    variant="footnote"
                    accessibilityRole="link"
                    style={styles.link}
                    onPress={() => openAgentView(agentId, "access")}
                  >
                    {t("chat.work.toolsCapped.choose")}
                  </Text>
                </>
              ) : null}
            </Text>
          ),
        },
      ]
    : []),
];

function blockItemsOf(items: ToolItem[], t: TFunction, locale: string, logo: CallLogo): BlockItem[] {
  return items.flatMap((item): BlockItem[] =>
    item.kind === "call"
      ? [{ kind: "line", line: blockLine(t, locale, item.line, logo(item.line)) }]
      : item.kind === "say"
        ? [
            {
              kind: "note",
              key: item.key,
              node: (
                <Text variant="footnote" tone="muted">
                  {item.text}
                </Text>
              ),
            },
          ]
        : [],
  );
}

// ── A done reply's work in its row ───────────────────────────────────────────

/**
 * What a done reply's work says in its row (ADR 0273, addendum of 2026-12-14, the second round), as the web's
 * `ToolBlock quiet`: one quiet line where the row puts it (`workPlaceOf`), "O que ela fez" or a lone call's own line
 * ("Criou uma tarefa"), its lines a card under it once opened (`SavedTools` and `TurnTools` with `quiet`).
 */
export interface WorkVia {
  /** "O que ela fez", or a lone call's own line. */
  label: string;
  /** What a screen reader hears of it: the line, then how many calls and how long. */
  said: string;
  /** A lone call that failed: its mark after the words. */
  failed: boolean;
}

/**
 * A saved reply's work line from `meta.work`, or null where its block would draw nothing (`SavedTools`): no tools but
 * the ones its own cards show, the person's setting off, or a lone quick read the reply says itself.
 */
export function savedWorkVia(
  t: TFunction,
  locale: string,
  agentName: string,
  meta: Record<string, unknown> | undefined,
  skipScreens: ScreenKind[],
  shows: boolean,
): WorkVia | null {
  const compact = workMeta(meta);
  const onCard = (name: unknown) => skipScreens.some((screen) => isScreenTool(String(name ?? ""), screen));
  const shown = compact ? workSteps(compact, onCard) : 0;
  if (!compact || shown === 0 || !shows) return null;
  const lone = savedOneLine(meta, onCard);
  if (lone && lone.ms !== null && quietLine(lone)) return null;
  const label = lone ? lineLabel(t, locale, lone) : t("chat.work.block", agentGrammar(agentName));
  const time = compact.durationMs !== null ? formatDuration(t, compact.durationMs) : undefined;
  return {
    label,
    said: lone ? label : [label, t("chat.work.used", { count: shown }), time].filter(Boolean).join(", "),
    failed: lone?.state === "fail",
  };
}

/** A kept turn's work line (`TurnTools` once done), or null where it draws no block. */
export function keptWorkVia(
  t: TFunction,
  locale: string,
  agentName: string,
  items: ToolItem[],
  shows: boolean,
): WorkVia | null {
  const now = shows && !quietWork(items) ? toolNow(items) : null;
  if (!now) return null;
  const lone = oneCall(items) ? now : null;
  const label = lone ? lineLabel(t, locale, lone) : t("chat.work.block", agentGrammar(agentName));
  const total = items.reduce((n, i) => n + (i.kind === "call" ? (i.line.ms ?? 0) : 0), 0);
  const time = total > 0 ? formatDuration(t, total) : undefined;
  return {
    label,
    said: lone ? label : [label, t("chat.work.used", { count: toolCalls(items) }), time].filter(Boolean).join(", "),
    failed: lone?.state === "fail",
  };
}

/**
 * A finger's press on the quiet line reaches 44 points from its 16 to 20 of words, taking no room, as the name's line's
 * other small words do (`NAME_LINE_SLOP`).
 */
const VIA_SLOP = { top: 14, bottom: 14, left: 6, right: 6 };

/**
 * A done reply's work line (`WorkVia`) where its row puts it: its words faint and regular as the name's line it stands
 * on, a failed lone call's mark, and a chevron that turns down while its lines are open (`QuietTools`).
 */
export function WorkViaLine({
  via,
  open,
  onToggle,
  color,
  text,
}: {
  via: WorkVia;
  open: boolean;
  onToggle: () => void;
  color: AgentColorName;
  /** The name's line's type in a conversation (its time's), else the footnote's. */
  text?: TextStyle | null;
}) {
  const c = useColors();
  return (
    <Pressable
      onPress={() => {
        tapHaptic();
        onToggle();
      }}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={via.said}
      hitSlop={VIA_SLOP}
      unstable_pressDelay={ROW_PRESS_DELAY}
      style={({ pressed }) => [styles.via, pressed && styles.viaPressed]}
    >
      <Text
        variant="footnote"
        tone="faint"
        style={[styles.shrink, text]}
        maxFontSizeMultiplier={text ? CHAT_TEXT_MAX_SCALE : undefined}
      >
        {via.label}
      </Text>
      {via.failed ? <Mark state="fail" color={color} /> : null}
      <View style={open ? styles.viaOpen : null}>
        <Icon name="right" size={12} color={c.faint} />
      </View>
    </Pressable>
  );
}

/**
 * A done reply's lines, opened from its quiet line (`WorkViaLine`): a card in the message's one frame with every call
 * and what it said between them, no head of its own. A lone call's line opens at once on what it was given and
 * answered.
 */
function QuietTools({ items, color, one }: { items: BlockItem[]; color: AgentColorName; one: boolean }) {
  const card = useMessageCardFrame();
  const reduced = useReducedMotion();
  const only = one ? items.find((i) => i.kind === "line") : undefined;
  const notes = items.flatMap((i) => (i.kind === "note" ? [i] : []));
  const lines: BlockItem[] =
    only?.kind === "line"
      ? [
          {
            kind: "line",
            line: {
              ...only.line,
              defaultOpen: true,
              detail:
                notes.length > 0 ? (
                  <>
                    {notes.map((n) => (
                      <View key={n.key}>{n.node}</View>
                    ))}
                    {only.line.detail}
                  </>
                ) : (
                  only.line.detail
                ),
            },
          },
        ]
      : items;
  return (
    <Animated.View
      entering={reduced ? undefined : FadeIn.duration(200)}
      exiting={reduced ? undefined : FadeOut.duration(160)}
      style={[styles.block, card.style, styles.steps]}
    >
      {lines.map((item) =>
        item.kind === "note" ? (
          <View key={item.key} style={styles.note}>
            {item.node}
          </View>
        ) : (
          <Line key={item.line.key} line={item.line} color={color} />
        ),
      )}
    </Animated.View>
  );
}

// ── A reply's tools, live and kept ───────────────────────────────────────────

/**
 * The tools of an agent's turn while it works (and kept by its saved reply a moment after, `done`): the
 * block saying what it does now, opening into every call. Before its first call, what it said is plain lines (as on
 * the web's `LiveTools`). A message it read on the way shows nothing here: that message says it (its receipt).
 */
export function TurnTools({
  items,
  agentName,
  color,
  done = false,
  settled = false,
  keep,
  quiet = false,
}: {
  items: ToolItem[];
  agentName: string;
  color: AgentColorName;
  /** The reply is done: "Usou 4 ferramentas · 6 s". */
  done?: boolean;
  /** Drawn by the saved reply (nothing comes in any more). */
  settled?: boolean;
  /** On a reply: the key its block's open state is kept by (`ToolBlock`'s `keep`). */
  keep?: string | undefined;
  /** Done, in its row: its lines alone, opened from the row's quiet line (`WorkViaLine`, `keptWorkVia`). */
  quiet?: boolean;
}) {
  const { t, language } = useRowEnv();
  const { org } = useOrg();
  const logo = useCallLogo();
  const shows = useShowsWork(org);
  const blockItems = blockItemsOf(items, t, language, logo);
  // A lone quick read that only fed the answer: no card, as if it called nothing. Done, its tools are the summary
  // the person chose not to see (`showActivity`) unless they turned it on, or in a code session (ADR 0215).
  const now = quietWork(items) || (done && !shows) ? null : toolNow(items);
  if (!now) {
    // Done without a call: its words are the reply now.
    const said = done ? [] : items.flatMap((i) => (i.kind === "say" ? [i] : []));
    if (said.length === 0) return null;
    return (
      <View style={styles.loose}>
        {said.map((i) => (
          <View key={i.key} style={styles.say}>
            <MessageText body={i.text} selectable={false} />
          </View>
        ))}
      </View>
    );
  }
  const calls = toolCalls(items);
  const one = oneCall(items);
  if (quiet && done) return <QuietTools items={blockItems} color={color} one={one} />;
  const total = items.reduce((n, i) => n + (i.kind === "call" ? (i.line.ms ?? 0) : 0), 0);
  const head: BlockHead = done
    ? { text: t("chat.work.used", { count: calls }), time: total > 0 ? formatDuration(t, total) : undefined }
    : {
        text: lineLabel(t, language, now),
        textKey: `${now.key}-${now.state}`,
        state: now.state,
        count: t("chat.work.steps", { count: calls }),
      };
  return (
    <ToolBlock
      logos={toolApps(items).map((a) => ({ key: appKey(a), node: logo(a, 18) }))}
      head={head}
      // Its own line is closed until tapped, as the block it stands for (code that runs shows when opened).
      items={
        one
          ? blockItems.map((i) => (i.kind === "line" ? { ...i, line: { ...i.line, defaultOpen: false } } : i))
          : blockItems
      }
      color={color}
      label={t("chat.work.block", agentGrammar(agentName))}
      live={!done && !settled}
      one={one}
      keep={keep}
    />
  );
}

/**
 * The tools of a saved reply: closed, "Usou 4 ferramentas · 12 s" with the apps' logos from `meta.work`; its
 * steps load from `GET …/runs/{id}` only when opened (one request per opened message). Nothing when the
 * server says it used no tools. A single call is its own line from `meta.work` ("Criou uma rotina"), opening on what
 * it was given and answered. In its message (`quiet`) the row says it with a quiet line (`savedWorkVia`) and mounts
 * this, its lines alone, only once that line is opened.
 *
 * Closed it reads no query: the run's steps are read by `RunFeed`, mounted only while it is open, and the logos'
 * catalog through the one store every block shares (`useCallLogo`). Each reply with tools observed both on every
 * mount, and the list mounts a row each time it scrolls into view.
 */
export function SavedTools({
  runId,
  messageId,
  meta,
  agentName,
  color,
  skipScreens = [],
  keep,
  quiet = false,
}: {
  runId: string;
  /** The reply it is under: its own part of the run's steps (`replySteps`; none: the whole run). */
  messageId?: string;
  meta: Record<string, unknown> | undefined;
  agentName: string;
  color: AgentColorName;
  /** Screens whose calls have their own card on the message (`TrailCard`): left out here. */
  skipScreens?: ScreenKind[];
  /** The key its block's open state is kept by (`ToolBlock`'s `keep`): left open, it loads its steps coming back. */
  keep?: string | undefined;
  /**
   * In its row, opened from the row's quiet line (`WorkViaLine`, `savedWorkVia`): its lines alone, its steps read as it
   * mounts.
   */
  quiet?: boolean;
}) {
  const { t, language } = useRowEnv();
  const orgId = useOrgId();
  const qc = useQueryClient();
  const { org } = useOrg();
  const [open, setOpen] = useState(() => quiet || keptOpen(keep));
  // What the run's read said last (`RunFeed`): drawn again with it. Its steps are read from the cache, which has them
  // from the first frame of an opening when they were loaded before, as the query's own first answer did.
  const [fed, setFed] = useState<RunFed | null>(null);
  const runData = open ? qc.getQueryData<RunDetail>(keys.run(orgId, runId)) : undefined;
  const runError = open && fed?.runId === runId && fed.isError;
  const logo = useCallLogo();
  const shows = useShowsWork(org);
  const compact = workMeta(meta);
  const onCard = (name: unknown) => skipScreens.some((screen) => isScreenTool(String(name ?? ""), screen));
  const mine = runData ? replySteps(runData.steps, messageId) : null;
  const work =
    runData && mine
      ? workFromSteps(
          mine.steps.filter((s) => !(s.kind === "tool_call" && onCard(s.data.name))),
          mine.whole ? runData.run : undefined,
          { quietChecks: mine.cli },
        )
      : null;
  const items = work ? toolItemsSaved(work) : [];
  const switched = runData?.run?.accountSwitch;
  // It went on with another account, or left out some of its agent's own MCP servers: said here, never in the chat.
  const blockItems: BlockItem[] = [
    ...(switched ? [{ kind: "note" as const, key: "account", node: <AccountSwitchLine move={switched} /> }] : []),
    ...(work ? leftOutNotes(t, work, runData?.run?.agentId) : []),
    ...blockItemsOf(items, t, language, logo),
  ];
  // Nothing more to show than the message does: no tools (lookups and reactions aren't counted), or only the ones
  // its own cards show (where it browsed).
  const shown = compact ? workSteps(compact, onCard) : 0;
  if (!compact || shown === 0 || !shows) return null;
  const calls = work ? toolCalls(items) : shown;
  const lone = savedOneLine(meta, onCard);
  // Its one call (beside the screens' on their cards) only fed the answer (`quietLine`): the reply says it. Time
  // unknown (saved before the server wrote it): kept, it may have failed.
  if (lone && lone.ms !== null && quietLine(lone)) return null;
  const durationMs = work?.durationMs ?? compact.durationMs;
  const apps = work ? toolApps(items) : workApps(compact.calls.filter((c) => !onCard(c.name)));
  const note = (key: string, node: ReactNode): BlockItem => ({ kind: "note", key, node });
  // The steps loading, or not come: said in the block, or in a lone call's open line.
  const pending = runError ? (
    <Text variant="footnote" tone="muted">
      {t("chat.work.failed")}
    </Text>
  ) : !work ? (
    <View style={styles.loading}>
      <PixelOrbit color={color} size={14} />
      <Text variant="footnote" tone="faint">
        {t("mobile.common.loading")}
      </Text>
    </View>
  ) : null;
  const feed = open ? <RunFeed orgId={orgId} runId={runId} onRun={setFed} /> : null;
  if (lone && (!work || oneCall(items) || !items.some((i) => i.kind === "call"))) {
    const line = blockLine(t, language, lone, logo(lone));
    const loneItems: BlockItem[] =
      work && oneCall(items) ? blockItems : [{ kind: "line", line: { ...line, detail: pending ?? undefined } }];
    if (quiet)
      return (
        <>
          {feed}
          <QuietTools items={loneItems} color={color} one />
        </>
      );
    return (
      <>
        {feed}
        <ToolBlock
          one
          logos={[]}
          head={{ text: line.label }}
          items={loneItems}
          color={color}
          label={t("chat.work.block", agentGrammar(agentName))}
          // Its steps stay once loaded: closing the line doesn't change what it says.
          onToggle={(o) => o && setOpen(true)}
          keep={keep}
        />
      </>
    );
  }
  // Never a block that opens on nothing.
  if (work && calls === 0) return null;
  const status: BlockItem[] = pending ? [note(runError ? "error" : "loading", pending)] : [];
  if (quiet)
    return (
      <>
        {feed}
        <QuietTools items={[...status, ...blockItems]} color={color} one={false} />
      </>
    );
  return (
    <>
      {feed}
      <ToolBlock
        logos={apps.map((a) => ({ key: appKey(a), node: logo(a, 18) }))}
        head={{
          text: t("chat.work.used", { count: calls }),
          time: durationMs !== null ? formatDuration(t, durationMs) : undefined,
        }}
        items={[...status, ...blockItems]}
        color={color}
        label={t("chat.work.block", agentGrammar(agentName))}
        onToggle={setOpen}
        keep={keep}
      />
    </>
  );
}

/** A run's steps as its query has them (`useRun`). */
type RunDetail = NonNullable<ReturnType<typeof useRun>["data"]>;
/** What `RunFeed` tells its block: the run it read, whether it has its steps, and whether the read failed. */
interface RunFed {
  runId: string;
  loaded: boolean;
  isError: boolean;
}

/**
 * An opened block's read of its run's steps (`useRun`), which draws nothing: it tells the block (`SavedTools`) each
 * time what it read changes, and the block reads the steps from the cache.
 */
function RunFeed({ orgId, runId, onRun }: { orgId: string; runId: string; onRun: (fed: RunFed) => void }) {
  const run = useRun(orgId, runId);
  const loaded = run.data !== undefined;
  const { data, isError } = run;
  // biome-ignore lint/correctness/useExhaustiveDependencies: told again each time the steps are new (`data`).
  useEffect(() => onRun({ runId, loaded, isError }), [onRun, runId, loaded, isError, data]);
  return null;
}

/**
 * A task's steps on its own screen (ADR 0128): every call of the run so far, open, each opening again on what it ran
 * or was given and answered. `calls` is how many calls the task made: when it grows, the steps load again. While it
 * works (`live`) its last call still waiting on an answer is the one running.
 */
export function RunSteps({
  runId,
  color,
  calls,
  live,
}: {
  runId: string;
  color: AgentColorName;
  calls: number;
  live: boolean;
}) {
  const { t, language } = useRowEnv();
  const c = useColors();
  const orgId = useOrgId();
  const logo = useCallLogo();
  // The task manager's own read (ADR 0128): whoever sees the task sees its steps, without usage access.
  const run = useTaskSteps(orgId, runId);
  const { refetch } = run;
  const seen = useRef(calls);
  useEffect(() => {
    if (seen.current === calls) return;
    seen.current = calls;
    void refetch();
  }, [calls, refetch]);
  const work = run.data ? workFromSteps(run.data.steps, run.data.run) : null;
  const saved = work ? toolItemsSaved(work) : [];
  const lastCall = saved.findLastIndex((i) => i.kind === "call");
  const items: ToolItem[] = saved.map((item, i) =>
    live && i === lastCall && item.kind === "call" && item.line.state === "stop"
      ? { ...item, line: { ...item.line, state: "run" as const } }
      : item,
  );
  const blockItems = work ? [...leftOutNotes(t, work), ...blockItemsOf(items, t, language, logo)] : [];
  if (!work)
    return run.isError ? (
      <Text variant="footnote" tone="muted">
        {t("chat.work.failed")}
      </Text>
    ) : (
      <View style={styles.loading}>
        <PixelOrbit color={color} size={14} />
        <Text variant="footnote" tone="faint">
          {t("mobile.common.loading")}
        </Text>
      </View>
    );
  if (blockItems.length === 0)
    return (
      <Text variant="footnote" tone="faint">
        {t("taskManager.panel.noSteps")}
      </Text>
    );
  return (
    <View style={[styles.block, styles.steps, { backgroundColor: c.raised, borderColor: c.line2 }]}>
      {blockItems.map((item) =>
        item.kind === "note" ? (
          <View key={item.key} style={styles.note}>
            {item.node}
          </View>
        ) : (
          <Line key={item.line.key} line={item.line} color={color} />
        ),
      )}
    </View>
  );
}

/**
 * "Como chegou aqui" on a request's screen, as the web's review: what the agent did before it asked, the ask, the
 * decision and what ran after it, in one block that opens on a tap. Nothing until the run's steps are in.
 */
export function ApprovalTrail({ approval: a, color }: { approval: Approval; color: AgentColorName }) {
  const { t, language } = useRowEnv();
  const orgId = useOrgId();
  const logo = useCallLogo();
  const run = useRun(orgId, a.runId);
  if (!run.data) return null;
  const around = stepsAround(run.data.steps, a);
  const before = toolItemsSaved(workFromSteps(around.before, run.data.run));
  const after = toolItemsSaved(workFromSteps(around.after, run.data.run));
  const calls = (items: ToolItem[]) => items.filter((i) => i.kind === "call");
  const beforeCalls = calls(before);
  // The asked call itself, still waiting on its answer, is the ask below: not a step of its own.
  const last = beforeCalls.at(-1);
  const shownBefore = last?.kind === "call" && last.line.state === "stop" ? beforeCalls.slice(0, -1) : beforeCalls;
  const phase = approvalPhase(a);
  const tile = (name: IconName) => <IconTile name={name} size={20} />;
  const milestone = (key: string, label: string, iso: string, state: ToolState, icon: IconName): BlockItem => ({
    kind: "line",
    line: { key, state, logo: tile(icon), label, hint: null, time: formatTime(language, iso) },
  });
  const items: BlockItem[] = [
    ...blockItemsOf(shownBefore, t, language, logo),
    milestone("asked", t("approvals.review.asked"), a.createdAt, phase === "waiting" ? "run" : "done", "clock"),
    ...(a.decidedAt && phase !== "waiting"
      ? [
          milestone(
            "decided",
            t(`approvals.status.${PHASE_STATUS[phase]}`),
            a.decidedAt,
            a.status === "approved" ? "done" : "stop",
            a.status === "approved" ? "check" : a.status === "refused" ? "x" : "clock",
          ),
        ]
      : []),
    ...blockItemsOf(calls(after), t, language, logo).map((item) =>
      item.kind === "line" ? { ...item, line: { ...item.line, key: `after-${item.line.key}` } } : item,
    ),
  ];
  const steps = items.filter((i) => i.kind === "line").length;
  const durationMs = workFromSteps(around.before, run.data.run).durationMs;
  const apps = toolApps([...shownBefore, ...calls(after)]);
  return (
    <ToolBlock
      logos={apps.map((app) => ({ key: appKey(app), node: logo(app, 18) }))}
      head={{
        text: [t("approvals.review.trail"), t("chat.work.steps", { count: steps })].join(" · "),
        time: durationMs ? formatDuration(t, durationMs) : undefined,
      }}
      items={items}
      color={color}
      label={t("approvals.review.trail")}
    />
  );
}

/** A call's row: its side padding, the logo's column (and its first line's height) and the gap to the phrase. */
const ROW_PAD = 12;
const LOGO = 20;
const ROW_GAP = 10;
/** Where a call's phrase starts in the block: why it failed and what it said between calls line up there. */
const PHRASE_AT = ROW_PAD + LOGO + ROW_GAP;

const styles = StyleSheet.create({
  link: { textDecorationLine: "underline" },
  // Flat: a hairline and the cut corner (the app's "tato com canto"), no shadow.
  block: {
    borderWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderBottomLeftRadius: 14,
    overflow: "hidden",
  },
  // The block opens from here, 44 tall (a finger's target); its logos and words in the rows' columns (the lines'
  // 4 of padding and a row's own 12: the message cards' 16).
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: ROW_GAP,
    minHeight: 44,
    paddingLeft: 4 + ROW_PAD,
    paddingRight: 10,
  },
  logos: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  stacked: { borderRadius: 7, borderWidth: 1.5 },
  overlap: { marginLeft: -8 },
  grow: { flex: 1, minWidth: 0 },
  clip: { overflow: "hidden" },
  shrink: { flexShrink: 1 },
  medium: { fontWeight: "500" },
  num: { fontVariant: ["tabular-nums"] },
  mark: { width: 16, height: 16, alignItems: "center", justifyContent: "center" },
  flip: { transform: [{ rotate: "180deg" }] },
  // The quiet line: its words, a failed call's mark and the chevron on one line, which wraps by words only past the
  // whole line's width. On the name's line it keeps its width, as the time does, and the name gives way (cut, as it
  // is beside the time): squeezed, it became a column of single words.
  via: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0, maxWidth: "100%" },
  viaPressed: { opacity: 0.6 },
  viaOpen: { transform: [{ rotate: "90deg" }] },
  lines: { borderTopWidth: StyleSheet.hairlineWidth, padding: 4 },
  // A task's steps (`RunSteps`): the block's open lines, without its head.
  steps: { padding: 4 },
  line: { borderRadius: 10 },
  // Its 20px first line in the middle of a finger's 44: the logo's height; the phrase's 18px line, the time's 16px and
  // the mark's 16px are brought down onto it (`firstLine`, `level`).
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: ROW_GAP,
    minHeight: TOUCH,
    paddingHorizontal: ROW_PAD,
    paddingVertical: (TOUCH - LOGO) / 2,
    borderRadius: 10,
  },
  firstLine: { marginTop: (LOGO - 18) / 2 },
  level: { marginTop: (LOGO - 16) / 2 },
  one: { padding: 2 },
  logo: { width: LOGO, alignItems: "center" },
  // Close under its phrase: the row's bottom padding given back but for 6.
  why: { marginTop: 6 - (TOUCH - LOGO) / 2, paddingLeft: PHRASE_AT, paddingRight: 8, paddingBottom: 8 },
  detail: { marginHorizontal: 8, marginBottom: 8, gap: 8 },
  plate: {
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  plateRow: { gap: 2 },
  mono: { fontFamily: MONO, fontSize: 12, lineHeight: 18 },
  // What it said between calls: under the phrases, muted.
  note: { marginTop: 2, marginBottom: 4, marginLeft: PHRASE_AT, marginRight: 8 },
  loading: { flexDirection: "row", alignItems: "center", gap: 8 },
  loose: { gap: 2 },
  say: { marginVertical: 2 },
});
