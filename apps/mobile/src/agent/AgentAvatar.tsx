import {
  bodyTones,
  drawAccessory,
  drawAgent,
  drawnKey,
  drawSleep,
  type Expression,
  EYE_COLOR,
  type Pose,
  type SkyPair,
  sleepCells,
} from "@agenteschat/ui/agent/engine";
import { avatarSkyCell, avatarSkyCells, avatarSkyTones } from "@agenteschat/ui/sky/avatar";
import { Canvas, createPicture, Picture, type SkPicture } from "@shopify/react-native-skia";
import type { TFunction } from "i18next";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PixelRatio, StyleSheet, View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { drawFace, dropFace, LiveAvatarView, StaticAvatarView } from "@/lib/app-perf";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { frameClock } from "./clock";
import { drawingNumbers } from "./drawing-numbers";
import { useFacesAwake, useLivePaused } from "./live";
import type { AgentLookInput } from "./looks";
import { keepStill } from "./native-still";
import {
  type AgentMode,
  agentLayout,
  framedByDefault,
  framedLayout,
  memberLayout,
  nodded,
  poseFor,
  STILL_T,
  seedOf,
} from "./poses";
import { asCtx, type CompiledOp, compile, RecordingContext } from "./recorder";
import { replay } from "./skia-ctx";

export interface AgentAvatarProps {
  agent: AgentLookInput;
  /** Box size in points (the body sits at the bottom; room above for an accessory). */
  size: number;
  mode?: AgentMode;
  /** false: one still frame (use it in long lists). Default true. */
  live?: boolean;
  /** The agent's name, for screen readers. None beside words that say who it is: the face is then only a picture. */
  name?: string;
  /** It stands for who wrote what follows, its name in the words beside it: a screen reader hears that an agent did. */
  author?: boolean;
  /**
   * The agent standing in its own pixel sky, in a rounded tile (like the web's framed avatar). Default:
   * framed from 20 to 63pt; the tiny faces and the big hero stand on their own.
   */
  framed?: boolean;
  /** A member's still portrait beside photos. The full silhouette fits on a transparent canvas. */
  portrait?: boolean;
  /** Holds one face (the sign-in screens: eyes shut while a password is typed); writing still wins. */
  expression?: Expression;
  /**
   * Where it looks for a moment, up or down the screen (at a field being typed in, at a newcomer's row): the eyes and
   * the head turn that way and hold, instead of wandering.
   */
  gaze?: Gaze;
  /** Only its sky, no body (framed only): out on a routine, it comes back into the frame when the run ends. */
  bodyless?: boolean;
  /** The tile's corner (framed only). Default 30% of the side; `size / 2` inside a fully round pill. */
  radius?: number;
  /**
   * Unframed, what it stands on when that is not the screen: a ground of its own that stays dark in the light theme
   * (the team's night) or light in the dark one. The ink beside its body follows it: the headset's band, a sleeping
   * agent's zz. Left out: the screen's theme (the web's `Avatar` `ground`).
   */
  ground?: "light" | "dark";
  /** A new value on each nod its call sends (when it came): each plays one nod on the living face. */
  nodKey?: number;
  nodAmp?: number;
}

/**
 * Up or down the screen; `aside`, turned a little so one side shows (a DM's header, where it stands on its
 * own over its name); `you`, straight at whoever holds the phone (a tap on it); `hand`, up and to its right, at its
 * raised hand (the web's call tile looks the same way).
 */
export type Gaze = "up" | "down" | "aside" | "you" | "hand";

/** The eyes and the head turned toward `gaze` (fractions of the body, as the engine's `look` and `turn`). */
const GAZE: Record<Gaze, { look: [number, number]; turn: [number, number] }> = {
  up: { look: [0, -0.14], turn: [0, -0.35] },
  down: { look: [0, 0.14], turn: [0, 0.35] },
  aside: { look: [-0.06, 0.02], turn: [-0.42, 0.16] },
  you: { look: [0, 0], turn: [0, 0] },
  hand: { look: [0.1, -0.1], turn: [0.35, -0.35] },
};

/**
 * One frame of an agent as drawing commands (the engine draws, the recorder keeps the commands). `extra.px`: screen
 * pixels per unit of `size` (the screen's scale when `size` is in points). The engine's thinnest line, its pixel
 * snapping and its overlaps are in canvas pixels, as on the web's canvas, so it draws at that scale: in points, the
 * eyes' 1.4 floor came out three times as thick, and on a 13pt face the two arcs of happy or closed eyes met in one bar.
 */
export function agentFrame(
  agent: AgentLookInput,
  size: number,
  mode: AgentMode,
  t: number,
  seed: number,
  reduced: boolean,
  frame?: { dark: boolean; member?: boolean },
  expression?: Expression,
  dark = frame?.dark ?? false,
  extra?: {
    gaze?: Gaze | undefined;
    bodyless?: boolean | undefined;
    sky?: boolean | undefined;
    px?: number;
    /** Held in this pose, whatever its mode has it do. */
    pose?: Pose | undefined;
    /** Its body in these, whatever its color is by now (`sky` follows the workspace's accent). */
    body?: SkyPair | undefined;
    /** A nod playing, from `at` on the clock (`nodded`). */
    nod?: { at: number; amp: number } | undefined;
  },
) {
  const accessory = agent.accessory && agent.accessory !== "none" ? agent.accessory : undefined;
  const box = frame?.member
    ? memberLayout(size, accessory)
    : frame
      ? framedLayout(size, Boolean(accessory))
      : agentLayout(size, Boolean(accessory));
  const rec = new RecordingContext();
  if (frame && !frame.member && extra?.sky !== false) drawSky(rec, agent.color, size, frame.dark);
  // Away on a routine: the frame keeps its sky and waits for it.
  if (frame && extra?.bodyless) return compile(rec.commands);
  // Member portraits face forward so even a wide accessory fits on the canvas.
  const base = extra?.pose ?? (frame?.member ? {} : poseFor(mode, t, seed, reduced));
  const looked = nodded(extra?.gaze ? { ...base, ...GAZE[extra.gaze] } : base, t, extra?.nod, reduced);
  const px = extra?.px ?? 1;
  rec.save();
  rec.scale(1 / px, 1 / px);
  drawAgent(asCtx(rec), box.x * px, box.y * px, box.inner * px, {
    color: extra?.body ?? agent.color,
    eyes: agent.eyes,
    cells: box.cells,
    pose: expression ? { ...looked, expression, blink: false } : looked,
    after: (ctx, side, body) => {
      // A still frame shows both z's.
      const zt = reduced || t === STILL_T ? undefined : t;
      // A sleeping agent's zz: the body's darkest tone on a light ground, white on a dark one.
      const ink = mode === "sleep" ? (dark ? EYE_COLOR : (bodyTones(agent.color)[0] ?? EYE_COLOR)) : "";
      if (box.withAccessory && accessory)
        drawAccessory(
          ctx,
          side,
          accessory,
          body,
          t,
          mode === "run",
          dark,
          mode === "sleep" ? { cells: sleepCells(zt), ink } : undefined,
        );
      if (mode === "sleep") drawSleep(ctx, side, body, ink, zt);
    },
  });
  rec.restore();
  return compile(rec.commands);
}

/** The tile's sky (`@agenteschat/ui/sky/avatar`): a Bayer dither from the top tone to the bottom one. */
function drawSky(rec: RecordingContext, color: AgentLookInput["color"], size: number, dark: boolean) {
  const [top, bottom] = avatarSkyTones(color, dark);
  const n = avatarSkyCells(size * 2);
  const cell = size / n;
  rec.fillStyle = top;
  rec.fillRect(0, 0, size, size);
  rec.fillStyle = bottom;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (avatarSkyCell(x, y, n)) rec.fillRect(x * cell, y * cell, cell, cell);
    }
}

/** The tile's sky by itself. */
function skyFrame(color: AgentLookInput["color"], size: number, dark: boolean): CompiledOp[] {
  const rec = new RecordingContext();
  drawSky(rec, color, size, dark);
  return compile(rec.commands);
}

/**
 * Pictures kept across mounts, most recently used last: a face scrolled back into view, the same agent in many rows,
 * a sky under every frame of a living face. Recording one costs hundreds of rects and a path parse each.
 */
const KEPT = 400;
const skies = new Map<string, SkPicture>();
const stills = new Map<string, SkPicture>();
/**
 * A living face's latest frames, by the face and the clock's moment: every face shares the one clock, so the same agent
 * at the same size in two places (its row and the working line, its DM's header) records each frame once. A few
 * moments' worth, the oldest dropped.
 */
const FRAMES_KEPT = 48;
const frames = new Map<string, SkPicture>();
/** The same on Android, where a frame is its numbers (`drawFace`). */
const frameNumbers = new Map<string, Float32Array>();
function kept<T>(map: Map<string, T>, key: string, make: () => T, max = KEPT): T {
  const hit = map.get(key);
  if (hit) {
    map.delete(key);
    map.set(key, hit);
    return hit;
  }
  const made = make();
  map.set(key, made);
  const oldest = map.size > max ? map.keys().next().value : undefined;
  if (oldest !== undefined) map.delete(oldest);
  return made;
}

/**
 * What a face says to a screen reader: who it is, that an agent wrote what stands beside it (`author`), or nothing. A
 * row is read by the words in it, and every face with no name put "Agent" before them.
 */
function faceSpoken(tr: TFunction, mode: AgentMode, name: string | undefined, author: boolean) {
  const label = name
    ? tr(mode === "run" ? "mobile.a11y.agentWorking" : "mobile.a11y.agent", { name })
    : author
      ? tr("mobile.a11y.agentPlain")
      : null;
  return label
    ? ({ accessible: true, accessibilityRole: "image", accessibilityLabel: label } as const)
    : ({
        accessible: false,
        accessibilityElementsHidden: true,
        importantForAccessibility: "no-hide-descendants",
      } as const);
}

/** A face's still as a native image (`keepStill`): its key, from what shapes it. */
const nativeKeyOf = (tile: boolean, faceKey: string) => `${tile ? "t" : "p"}|${faceKey}`;

/**
 * Fast path for `live={false}` avatars (every chat message row, portrait, and off-top list row): skips
 * frame-clock subscriptions, Reanimated shared values, and per-row GPU Skia Canvases by blitting a once-rasterized
 * image through `StaticAvatarView`, falling back to a cached still `SkPicture` when the native view is absent.
 */
function StaticAgentAvatar({
  agent,
  size,
  mode = "idle",
  name,
  author = false,
  framed,
  portrait = false,
  expression,
  gaze,
  bodyless = false,
  radius,
  ground,
}: AgentAvatarProps) {
  const reduced = useReducedMotion();
  const { scheme, colors: c } = useTheme();
  const tile = !portrait && (framed ?? framedByDefault(size));
  const dark = scheme === "dark";
  const onDark = !tile && ground ? ground === "dark" : dark;
  const { t: tr } = useTranslation();
  const { color, eyes, accessory, id } = agent;
  const seed = useMemo(() => seedOf(id ?? `${color}:${eyes}:${accessory ?? ""}`), [id, color, eyes, accessory]);
  const drawn = drawnKey(color);
  const px = PixelRatio.get();
  const faceKey = [
    drawn,
    eyes,
    accessory ?? "",
    size,
    mode,
    seed,
    reduced,
    tile,
    portrait,
    dark,
    onDark,
    expression ?? "",
    gaze ?? "",
    bodyless,
    px,
  ].join("|");
  const nativeKey = nativeKeyOf(tile, faceKey);
  const makeFrame = useCallback(
    () =>
      agentFrame(
        { color, eyes, accessory },
        size,
        mode,
        STILL_T,
        seed,
        reduced,
        tile || portrait ? { dark, member: portrait } : undefined,
        expression,
        onDark,
        { gaze, bodyless, sky: false, px },
      ),
    [color, eyes, accessory, size, mode, seed, reduced, tile, portrait, dark, expression, onDark, gaze, bodyless, px],
  );
  const nativeReady = useMemo(() => {
    if (!StaticAvatarView) return false;
    return keepStill(nativeKey, size, size, px, () =>
      tile ? [...skyFrame(color, size, dark), ...makeFrame()] : makeFrame(),
    );
  }, [nativeKey, size, px, tile, color, dark, makeFrame]);
  const fallback = useMemo(() => {
    if (nativeReady) return null;
    const sky = tile
      ? kept(skies, `${drawn}|${size}|${dark}`, () => {
          const ops = skyFrame(color, size, dark);
          return createPicture((canvas) => replay(canvas, ops), { width: size, height: size });
        })
      : null;
    const pic = kept(stills, faceKey, () => {
      const frame = makeFrame();
      return createPicture((canvas) => replay(canvas, frame), { width: size, height: size });
    });
    return { sky, pic };
  }, [nativeReady, tile, drawn, size, dark, color, faceKey, makeFrame]);
  const spoken = faceSpoken(tr, mode, name, author);
  return (
    <View
      {...spoken}
      style={[
        { width: size, height: size },
        tile && {
          borderRadius: radius ?? size * 0.3,
          overflow: "hidden",
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
        },
      ]}
    >
      {nativeReady && StaticAvatarView ? (
        <StaticAvatarView avatarKey={nativeKey} style={{ width: size, height: size }} />
      ) : fallback ? (
        <Canvas style={{ width: size, height: size }}>
          {fallback.sky ? <Picture picture={fallback.sky} /> : null}
          <Picture picture={fallback.pic} />
        </Canvas>
      ) : null}
    </View>
  );
}

/** What a living face is, whatever shows it: how it looks, whether it moves now, and its frame at a moment. */
function useLivingFace({
  agent,
  size,
  mode = "idle",
  live = true,
  name,
  author = false,
  framed,
  portrait = false,
  expression,
  gaze,
  bodyless = false,
  radius,
  ground,
  nodKey = 0,
  nodAmp = 0.15,
}: AgentAvatarProps) {
  const reduced = useReducedMotion();
  const { scheme, colors: c } = useTheme();
  const tile = !portrait && (framed ?? framedByDefault(size));
  const dark = scheme === "dark";
  // The ink beside the body: in a tile, its sky's (the theme's), standing on its own, its ground's if it has one.
  const onDark = !tile && ground ? ground === "dark" : dark;
  const { t: tr } = useTranslation();
  const { color, eyes, accessory, id } = agent;
  const seed = useMemo(() => seedOf(id ?? `${color}:${eyes}:${accessory ?? ""}`), [id, color, eyes, accessory]);
  // Living while it is on a screen that shows (`LivePause`), with motion allowed, once faces have woken after the
  // launch (`useFacesAwake`); otherwise its still frame.
  const paused = useLivePaused();
  const awake = useFacesAwake();
  const running = live && !reduced && !paused && awake;
  // At work its motion is the sign of it: it keeps moving while a list does (`frameClock.holdIdle`).
  const atWork = mode === "run" || mode === "think";
  // By the colors it resolves to: `sky` follows the workspace's accent.
  const drawn = drawnKey(color);
  // The sky never moves: drawn once per color, size and theme (`drawn`: what `color` draws as now), under every frame.
  const skyKey = tile ? `${drawn}|${size}|${dark}` : null;
  const skyAt = useCallback(() => skyFrame(color, size, dark), [color, size, dark]);
  // Each new `nodKey` plays one nod from this moment on the clock.
  const nodRef = useRef({ key: nodKey, at: Number.NEGATIVE_INFINITY, amp: nodAmp });
  if (nodKey !== nodRef.current.key) nodRef.current = { key: nodKey, at: frameClock.time(), amp: nodAmp };
  const nod = nodRef.current.at > Number.NEGATIVE_INFINITY ? nodRef.current : undefined;
  const nodAt = nod?.at ?? 0;
  const nodSize = nod?.amp ?? 0;
  // Drawn in the screen's pixels, as the web draws its canvas (see `agentFrame`).
  const px = PixelRatio.get();
  const frameAt = useCallback(
    (t: number) =>
      agentFrame(
        { color, eyes, accessory },
        size,
        mode,
        t,
        seed,
        reduced,
        tile || portrait ? { dark, member: portrait } : undefined,
        expression,
        onDark,
        { gaze, bodyless, sky: false, px, nod: nodSize ? { at: nodAt, amp: nodSize } : undefined },
      ),
    [
      color,
      eyes,
      accessory,
      size,
      mode,
      seed,
      reduced,
      tile,
      portrait,
      dark,
      expression,
      onDark,
      gaze,
      bodyless,
      px,
      nodAt,
      nodSize,
    ],
  );
  // What shapes the face but the moment: its still frame, and each living frame with the moment.
  const shape = [
    drawn,
    eyes,
    accessory ?? "",
    size,
    mode,
    seed,
    reduced,
    tile,
    portrait,
    dark,
    onDark,
    expression ?? "",
    gaze ?? "",
    bodyless,
    px,
  ].join("|");
  const faceKey = `${shape}|${nodAt}`;
  // Whose face it is, whatever it does.
  const looks = [drawn, eyes, accessory ?? "", size].join("|");
  // Its still as a native image, the same picture as the still face of that look elsewhere.
  const stillKey = nativeKeyOf(tile, shape);
  const keepNative = useCallback(
    () =>
      StaticAvatarView !== null &&
      keepStill(stillKey, size, size, px, () => (tile ? [...skyAt(), ...frameAt(STILL_T)] : frameAt(STILL_T))),
    [stillKey, size, px, tile, skyAt, frameAt],
  );
  const box = [
    { width: size, height: size },
    tile && {
      borderRadius: radius ?? size * 0.3,
      overflow: "hidden" as const,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.line,
    },
  ];
  const spoken = faceSpoken(tr, mode, name, author);
  return { size, px, running, atWork, skyKey, skyAt, frameAt, faceKey, looks, stillKey, keepNative, box, spoken };
}

/** A living agent on a Skia canvas. */
function CanvasLiveAvatar(props: AgentAvatarProps) {
  const face = useLivingFace(props);
  const { size, running, atWork, skyKey, skyAt, frameAt, faceKey, looks, stillKey, keepNative } = face;
  const sky = useMemo(() => {
    if (skyKey === null) return null;
    return kept(skies, skyKey, () => {
      const ops = skyAt();
      return createPicture((canvas) => replay(canvas, ops), { width: size, height: size });
    });
  }, [skyKey, skyAt, size]);
  const draw = useCallback(
    (t: number) => {
      const frame = frameAt(t);
      return createPicture((canvas) => replay(canvas, frame), { width: size, height: size });
    },
    [frameAt, size],
  );
  // A still face is the same picture wherever it shows: kept, never recorded again on the next mount.
  const still = useMemo(() => kept(stills, faceKey, () => draw(STILL_T)), [faceKey, draw]);
  // In a tile, its still stands under the living one. A canvas draws nothing until its surface is up: the face was a
  // hole for a moment as its screen came in and as a row's face started living.
  const behind = useMemo(() => skyKey !== null && keepNative(), [skyKey, keepNative]);
  // A living face's frame, put on its canvas by the clock with no render of its own (25 a second, several faces on
  // a screen): the frame is recorded, or taken from another face of the same agent at the same moment, and handed to
  // Skia as a value.
  // A face mounting during a push already has its still picture. Recording a second one while the clock
  // is held delayed the first frame of the chat. Its subscription draws the next frame when the slide ends.
  const [first] = useState(() => {
    if (!running || frameClock.still) return { at: null, picture: still };
    const at = frameClock.time();
    return { at, picture: kept(frames, `${faceKey}|${at}`, () => draw(at), FRAMES_KEPT) };
  });
  const firstAt = useRef<number | null>(first.at);
  const moving = useSharedValue<SkPicture>(first.picture);
  const shown = useRef(looks);
  useLayoutEffect(() => {
    if (!running) return;
    const show = (t: number) => {
      moving.value = kept(frames, `${faceKey}|${t}`, () => draw(t), FRAMES_KEPT);
    };
    if (!frameClock.still) show(firstAt.current ?? frameClock.time());
    // Its agent became known while a screen slides, the clock held: never the body it had on the sky it has now.
    else if (shown.current !== looks) moving.value = still;
    shown.current = looks;
    firstAt.current = null;
    return frameClock.subscribe(show, atWork);
  }, [running, atWork, faceKey, looks, still, draw, moving]);
  return (
    <View {...face.spoken} style={face.box}>
      {behind && StaticAvatarView ? (
        <StaticAvatarView avatarKey={stillKey} style={[styles.under, { width: size, height: size }]} />
      ) : null}
      <Canvas style={{ width: size, height: size }}>
        {sky ? <Picture picture={sky} /> : null}
        <Picture picture={running ? moving : still} />
      </Canvas>
    </View>
  );
}

/** The last number given to a living face (`drawFace`). */
let lastFace = 0;

/** A living agent in Android's own view (`LiveAvatarView`): its still, and its frames sent there as numbers. */
function WindowLiveAvatar(props: AgentAvatarProps) {
  const face = useLivingFace(props);
  const { size, px, running, atWork, skyKey, skyAt, frameAt, faceKey, looks, stillKey, keepNative } = face;
  const [id] = useState(() => ++lastFace);
  // The look of the last frame sent; none before the first, when the view shows its still, always the look it has now.
  const sent = useRef<string | null>(null);
  useMemo(keepNative, [keepNative]);
  useLayoutEffect(() => {
    if (!running) return;
    // Its sky by itself, for the frames to stand on: kept with the stills, by what draws it.
    const sky = skyKey === null ? "" : `s|${skyKey}|${px}`;
    if (sky) keepStill(sky, size, size, px, skyAt);
    const show = (t: number) => {
      const frame = () => drawingNumbers(size, size, px, frameAt(t));
      drawFace(id, sky, kept(frameNumbers, `${faceKey}|${t}`, frame, FRAMES_KEPT));
      sent.current = looks;
    };
    // The first one is there before the view is: a face mounted moving never shows its still for a frame.
    if (!frameClock.still) show(frameClock.time());
    // Another look while a screen slides, the clock held: not the old one until the slide ends.
    else if (sent.current !== null && sent.current !== looks) show(STILL_T);
    return frameClock.subscribe(show, atWork);
  }, [id, running, atWork, skyKey, skyAt, size, px, faceKey, looks, frameAt]);
  useEffect(() => () => dropFace(id), [id]);
  return (
    <View {...face.spoken} style={face.box}>
      {LiveAvatarView ? (
        <LiveAvatarView face={id} avatarKey={stillKey} living={running} style={{ width: size, height: size }} />
      ) : null}
    </View>
  );
}

const LiveAgentAvatar = LiveAvatarView ? WindowLiveAvatar : CanvasLiveAvatar;

function AgentAvatarView(props: AgentAvatarProps) {
  if (props.live === false) return <StaticAgentAvatar {...props} />;
  return <LiveAgentAvatar {...props} />;
}

/**
 * An agent, drawn by the shared engine (`@agenteschat/ui/agent/engine`), on a Skia canvas or, on Android, in a view of
 * the window's own: never any other way. Living agents share one ~25 fps clock; with reduced motion, `live={false}`, an
 * off-screen screen or the app in the background they hold a still frame.
 */
export const AgentAvatar = memo(
  AgentAvatarView,
  (a, b) =>
    a.size === b.size &&
    a.mode === b.mode &&
    a.live === b.live &&
    a.name === b.name &&
    a.author === b.author &&
    a.framed === b.framed &&
    a.portrait === b.portrait &&
    a.expression === b.expression &&
    a.gaze === b.gaze &&
    a.bodyless === b.bodyless &&
    a.radius === b.radius &&
    a.ground === b.ground &&
    a.nodKey === b.nodKey &&
    a.agent.color === b.agent.color &&
    a.agent.eyes === b.agent.eyes &&
    a.agent.accessory === b.agent.accessory &&
    a.agent.id === b.agent.id,
);

const styles = StyleSheet.create({
  under: { position: "absolute", left: 0, top: 0 },
});
