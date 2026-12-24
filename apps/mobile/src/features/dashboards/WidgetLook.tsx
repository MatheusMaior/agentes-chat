import {
  GROUND_STEP_MS,
  GROUND_STEPS,
  type GroundTones,
  goalCells,
  groundCells,
  scoreDigits,
  type WidgetTexture,
  type WidgetVoice,
} from "@agenteschat/ui/widgets/look";
import {
  Canvas,
  FilterMode,
  Group,
  ImageShader,
  LinearGradient,
  MipmapMode,
  Path,
  Rect,
  RoundedRect,
  type SkImage,
  vec,
} from "@shopify/react-native-skia";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { type LayoutChangeEvent, type StyleProp, StyleSheet, type TextStyle, View, type ViewStyle } from "react-native";
import { fonts, Text, useReducedMotion, useTheme } from "@/ui";
import { ThemeColorsOverride, ThemeSchemeOverride } from "@/ui/theme";
import { cellImage } from "./cell-image";
import { DitherShape } from "./Dither";
import { lookColors, tapeStripes, type WidgetTone, widgetTones } from "./logic";

/**
 * A clean widget tints a corner when pressed. Colorful and standalone widgets show the whole ground (ADR 0324).
 */

/** Hard cell edges, as the web's `image-rendering: pixelated`. */
const NEAREST = { filter: FilterMode.Nearest, mipmap: MipmapMode.None };
/** A cell of the ground's order, in points: the web's 2 px. */
const STEP_CELL = 2;
/** The order's tile: four cells each way. */
const STEP_TILE = { x: 0, y: 0, width: 4 * STEP_CELL, height: 4 * STEP_CELL };
/** The texture's checker: 1-point cells, half of them lit, the kit's 2 px dither. */
const CHECKER_TILE = { x: 0, y: 0, width: 2, height: 2 };
/** The tape's height along the card's foot. */
export const TAPE_H = 10;

/** The order's cells lit at each step, as a mask (white where lit), made once a step. */
const stepTiles = new Map<number, SkImage | null>();
function stepTile(step: number): SkImage | null {
  if (!stepTiles.has(step)) {
    const cells = groundCells(step).map((on) => (on ? 1 : 0));
    stepTiles.set(step, cellImage(cells, 4, 4, [null, "#ffffff"]));
  }
  return stepTiles.get(step) ?? null;
}
let checker: SkImage | null | undefined;
const checkerTile = () => {
  if (checker === undefined) checker = cellImage([1, 0, 0, 1], 2, 2, [null, "#ffffff"]);
  return checker;
};

/**
 * Where the dotted texture fades out: from the top corner (whole there) toward the opposite one, gone 62% of the way,
 * as the web's `linear-gradient(to bottom left, …)`, whose line meets the two other corners at its ends.
 */
function textureFade(width: number, height: number) {
  const k = (2 * width * height) / (width * width + height * height);
  return { start: vec(width, 0), end: vec(width - height * k, width * k) };
}

/** Only this layer draws again during the eight steps of a press. The text and data keep their colors. */
export function GroundLayer({
  tones,
  texture,
  want,
  corner,
  round,
  cut,
  style,
}: {
  tones: GroundTones;
  texture: WidgetTexture;
  want: boolean;
  /** Chart ink when this is a quiet card on a board. */
  corner: string | null;
  round: number;
  cut: number;
  style: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const [step, setStep] = useState(want ? GROUND_STEPS : 0);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const target = want ? GROUND_STEPS : 0;
  useEffect(() => {
    if (step === target) return;
    if (reduced) {
      setStep(target);
      return;
    }
    const timer = setTimeout(() => setStep((s) => s + (target > s ? 1 : -1)), GROUND_STEP_MS);
    return () => clearTimeout(timer);
  }, [step, target, reduced]);
  const onLayout = (e: LayoutChangeEvent) => {
    const width = Math.round(e.nativeEvent.layout.width);
    const height = Math.round(e.nativeEvent.layout.height);
    setBox((b) => (b.width === width && b.height === height ? b : { width, height }));
  };
  const { width, height } = box;
  const fade = useMemo(() => textureFade(width, height), [width, height]);
  // Its edge, a point wide inside the card's: transparent on a ground dark enough to need none.
  const edge = useMemo(() => {
    const corner = (r: number) => ({ x: r - 0.5, y: r - 0.5 });
    return {
      rect: { x: 0.5, y: 0.5, width: width - 1, height: height - 1 },
      topLeft: corner(round),
      topRight: corner(round),
      bottomRight: corner(round),
      bottomLeft: corner(cut),
    };
  }, [width, height, round, cut]);
  // Apply the ground in the same native update as the text, even before onLayout. Skia can finish a frame
  // later, so discard the previous palette's drawing when changing grounds. A board keeps its own surface.
  return (
    <View pointerEvents="none" style={[style, !corner && { backgroundColor: tones.ground }]} onLayout={onLayout}>
      {step > 0 && width > 0 && height > 0 ? (
        <Canvas key={tones.ground} style={StyleSheet.absoluteFill}>
          <Group layer>
            {corner ? (
              <Rect x={0} y={0} width={width} height={height} opacity={0.14}>
                <LinearGradient
                  start={fade.start}
                  end={fade.end}
                  colors={[corner, `${corner}00`]}
                  positions={[0, 0.68]}
                />
              </Rect>
            ) : null}
            {!corner && texture === "dots" ? (
              <Group layer>
                <Rect x={0} y={0} width={width} height={height} color={tones.line} />
                <Rect x={0} y={0} width={width} height={height} blendMode="dstIn">
                  <ImageShader
                    image={checkerTile()}
                    tx="repeat"
                    ty="repeat"
                    fit="fill"
                    rect={CHECKER_TILE}
                    sampling={NEAREST}
                  />
                </Rect>
                <Rect x={0} y={0} width={width} height={height} blendMode="dstIn">
                  <LinearGradient
                    start={fade.start}
                    end={fade.end}
                    colors={["#000000", "#00000000"]}
                    positions={[0, 0.62]}
                  />
                </Rect>
              </Group>
            ) : null}
            {!corner ? <RoundedRect rect={edge} color={tones.ring} style="stroke" strokeWidth={1} /> : null}
            {step < GROUND_STEPS ? (
              <Rect x={0} y={0} width={width} height={height} blendMode="dstIn">
                <ImageShader
                  image={stepTile(step)}
                  tx="repeat"
                  ty="repeat"
                  fit="fill"
                  rect={STEP_TILE}
                  sampling={NEAREST}
                />
              </Rect>
            ) : null}
          </Group>
        </Canvas>
      ) : null}
    </View>
  );
}

/**
 * What a lit card draws, in its ground's colors (ADR 0324 §1): the theme a dark ground needs (a chart's dither, the
 * system's own controls) and its ink, muted words, lines, plates and status pair over the app's. Without `tones` (at
 * rest, or no look) the app's own: the same tree either way, so nothing in the card mounts again when its ink turns.
 */
export function LookTheme({
  tones,
  dark,
  children,
}: {
  tones: GroundTones | null;
  dark: boolean;
  children: ReactNode;
}) {
  const { scheme } = useTheme();
  return (
    <ThemeSchemeOverride scheme={tones ? (dark ? "dark" : "light") : scheme}>
      <GroundColors tones={tones}>{children}</GroundColors>
    </ThemeSchemeOverride>
  );
}

function GroundColors({ tones, children }: { tones: GroundTones | null; children: ReactNode }) {
  const { colors } = useTheme();
  const look = useMemo(() => (tones ? lookColors(colors, tones) : colors), [colors, tones]);
  return <ThemeColorsOverride colors={look}>{children}</ThemeColorsOverride>;
}

/** A card with a look: its voice for its large numbers and words, and whether its ground is lit now. */
export interface CardLook {
  voice: WidgetVoice;
  lit: boolean;
  score: boolean;
  /** Its main button's fill and words once lit (`go`, `goInk`). */
  go: { fill: string; ink: string } | null;
}

const LookContext = createContext<CardLook | null>(null);
export const CardLookProvider = LookContext.Provider;

/** The look of the card this is drawn in, or null on the standard card. */
export const useCardLook = () => useContext(LookContext);

/** The two squares and the note below them keep the same edges on a wide screen. */
export const SCORE_PAIR_WIDTH = 304;

/** A short whole number gets one wheel per digit. A decimal or a measurement keeps the original number and units. */
export function ScoreNumber({ value, children }: { value: string | undefined; children: ReactNode }) {
  const digits = value && scoreDigits(value);
  if (!digits) return <ScorePlate>{children}</ScorePlate>;
  return (
    <View style={styles.wheels} accessible accessibilityLabel={value}>
      {digits.map((digit, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: each digit keeps its place
          key={i}
          style={styles.wheel}
        >
          <ScorePlate value={digit} />
        </View>
      ))}
    </View>
  );
}

/** The type, hinge and two notches all follow the width of one square, even in the narrow editor preview. */
export function ScorePlate({
  value,
  fontRatio = 0.54,
  children,
}: {
  value?: string | undefined;
  fontRatio?: number;
  children?: ReactNode;
}) {
  const { colors: c } = useTheme();
  const look = useCardLook();
  const [side, setSide] = useState(80);
  const size = Math.round(side * fontRatio);
  const voice = look?.voice;
  const onLayout = (e: LayoutChangeEvent) => setSide(Math.round(e.nativeEvent.layout.width));
  return (
    <View
      onLayout={onLayout}
      style={[
        styles.plate,
        value ? styles.square : styles.long,
        { backgroundColor: c.ink, borderRadius: value ? side * 0.13 : 12 },
      ]}
    >
      {value ? (
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.22}
          maxFontSizeMultiplier={1}
          style={[
            voice ? voiceStyle(voice) : null,
            styles.digits,
            { color: c.bg, fontSize: size, lineHeight: Math.ceil(size * 1.18) },
          ]}
        >
          {value}
        </Text>
      ) : (
        children
      )}
      <View pointerEvents="none" style={styles.hinge}>
        <View style={[styles.notch, { backgroundColor: c.bg }]} />
        <View
          style={[
            styles.fold,
            {
              backgroundColor: c.bg,
              height: Math.max(1, Math.min(2, side * 0.022, size * 0.04)),
              // Doto's middle row stays readable across the fold.
              opacity: voice === "dots" ? 0.28 : 1,
            },
          ]}
        />
        <View style={[styles.notch, { backgroundColor: c.bg }]} />
      </View>
    </View>
  );
}

/**
 * A voice's type on the phone (ADR 0324 §1): the system's own font, the app's display face (Funnel Display, as its
 * large titles), the system's monospace, or Doto's dots. The phone carries one file of each brand face, so the weight
 * is the file's.
 */
export function voiceStyle(voice: WidgetVoice): TextStyle {
  switch (voice) {
    case "display":
      return { fontFamily: fonts.display, fontWeight: "normal", letterSpacing: -1 };
    case "mono":
      return { fontFamily: fonts.mono, fontWeight: "700", letterSpacing: -1.5 };
    case "dots":
      return { fontFamily: fonts.dot, fontWeight: "normal", letterSpacing: 0 };
    default:
      return { fontWeight: "700", letterSpacing: -1.5 };
  }
}

/** A voice's face alone, for its name in the picker: the family, at the words' own size and weight. */
export function voiceFace(voice: WidgetVoice): TextStyle {
  switch (voice) {
    case "display":
      return { fontFamily: fonts.display, fontWeight: "normal" };
    case "mono":
      return { fontFamily: fonts.mono };
    case "dots":
      return { fontFamily: fonts.dot, fontWeight: "normal" };
    default:
      return {};
  }
}

/**
 * A custom widget's warning tape (ADR 0324 §4): ink stripes along the card's foot, out to its edges and clipped by its
 * corners. A calm card at rest hides it.
 */
export function Tape({ style }: { style: StyleProp<ViewStyle> }) {
  const { colors: c } = useTheme();
  const [width, setWidth] = useState(0);
  const d = useMemo(() => tapeStripes(width, TAPE_H), [width]);
  return (
    <View
      pointerEvents="none"
      style={[style, styles.tape]}
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
    >
      {d ? (
        <Canvas style={StyleSheet.absoluteFill}>
          <Path path={d} color={c.ink} opacity={0.9} />
        </Canvas>
      ) : null}
    </View>
  );
}

/** A look's ten cells, 3 apart. */
const CELLS = 10;
const CELL_GAP = 3;

/**
 * Progress on a look (ADR 0324 §1): ten cells 3 apart, the reached ones in the card's tone, the one reached only in
 * part dithered, the rest in the card's line, as its other parts are drawn in pixels.
 */
export function PixelProgress({ pct, color, height = 12 }: { pct: number; color: WidgetTone; height?: number }) {
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const [width, setWidth] = useState(0);
  const { cells, part } = goalCells(pct);
  const cell = Math.max(0, (width - CELL_GAP * (CELLS - 1)) / CELLS);
  return (
    <View style={{ height }} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      {cell > 0 ? (
        <Canvas style={StyleSheet.absoluteFill}>
          {Array.from({ length: CELLS }, (_, i) => {
            const x = Math.round(i * (cell + CELL_GAP));
            const w = Math.round(cell);
            // The one reached in part: the card's dither over the line, as the web's tile over its track.
            if (i === cells - 1 && part)
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the ten cells, in order
                <Group key={i}>
                  <Rect x={x} y={0} width={w} height={height} color={c.line2} />
                  <DitherShape x={x} width={w} height={height} shape={`M0 0H${w}V${height}H0Z`} fill={tones.fill} />
                </Group>
              );
            return (
              <Rect
                // biome-ignore lint/suspicious/noArrayIndexKey: the ten cells, in order
                key={i}
                x={x}
                y={0}
                width={w}
                height={height}
                color={i < cells ? tones.stroke : c.line2}
              />
            );
          })}
        </Canvas>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tape: { height: TAPE_H },
  wheels: { flexDirection: "row", justifyContent: "center", gap: 12 },
  wheel: { flex: 1, maxWidth: 112 },
  plate: { width: "100%", flexShrink: 1, alignItems: "center", justifyContent: "center" },
  long: { paddingHorizontal: 24, paddingVertical: 12 },
  square: { aspectRatio: 1 },
  digits: {
    maxWidth: "86%",
    fontVariant: ["tabular-nums"],
    letterSpacing: 0,
    textAlign: "center",
    includeFontPadding: false,
  },
  hinge: { position: "absolute", width: "100%", height: "11%", alignItems: "center", flexDirection: "row" },
  notch: { width: "5.5%", height: "100%" },
  fold: { flex: 1 },
});
