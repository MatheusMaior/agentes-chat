import type { AgentColorName } from "@agenteschat/ui/agent/engine";
import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CallerSky } from "@/sky/Sky";
import { SheetSurface, TextCap, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { CONTENT_MAX_SCALE } from "@/ui/type-scale";
import { RING_FACE } from "../push-faces/ring-frames";
import { RingingFace } from "./parts";

/** Under this the caller's face gives its room to who calls and why, and to what an answered call asks. */
const SHORT_PHONE = 700;
const FACE_AIR = SPACE[4];

/** The side of the face that fills a call's page: smaller where the words need its room (`crowded`). */
export function useBigFace(crowded = false): number {
  return useWindowDimensions().height < SHORT_PHONE || crowded ? RING_FACE * 0.6 : RING_FACE;
}

/** Where a page of the call had its face: its side, its middle from the page's top, and how tall the page was. */
export interface FaceAt {
  size: number;
  middle: number;
  page: number;
}

interface Sky {
  glow: number;
  color: AgentColorName | undefined;
}
const SetSky = createContext<(sky: Sky | null) => void>(() => undefined);

/**
 * What a call's pages stand in, one taking another's place as it rings, goes on and ends. The sky is drawn here, once
 * for all of them: drawn anew by each, it was gone for a moment every time.
 */
export function CallPages({ children }: { children: ReactNode }) {
  const [sky, setSky] = useState<Sky | null>(null);
  return (
    <SheetSurface>
      <View style={styles.page}>
        {sky ? <CallerSky glow={sky.glow} color={sky.color} style={StyleSheet.absoluteFill} /> : null}
        <SetSky.Provider value={setSky}>{children}</SetSky.Provider>
      </View>
    </SheetSurface>
  );
}

/** The sky behind this page, lit at `glow` of its height; null for none. Undefined, while it isn't known: as it was. */
export function useCallSky(glow: number | null | undefined, color: AgentColorName | undefined) {
  const set = useContext(SetSky);
  useLayoutEffect(() => {
    if (glow !== undefined) set(glow === null ? null : { glow, color });
  }, [set, glow, color]);
}

/** The round controls of a wide screen stay together. */
export const BUTTONS_WIDE = 420;

/**
 * Where a call rings: the caller standing in their sky (an agent's in its own color), the rings going out from their
 * face, who and where under it (`children`), Decline and Answer at the foot. An Android phone whose app is closed
 * draws the same place by itself: `RingScene.kt` in modules/push-faces takes every change made here. How a call ended
 * is told here too (`rings` false), the face kept where the call's page had it (`at`).
 */
export function RingPage({
  agent,
  color,
  face,
  rings = true,
  at,
  actions,
  children,
}: {
  agent: boolean;
  /** An agent's own color. */
  color?: AgentColorName | undefined;
  /** The caller at that size; null while nobody is known to call. */
  face: ((size: number) => ReactNode) | null;
  rings?: boolean;
  at?: FaceAt | null | undefined;
  actions: ReactNode;
  children: ReactNode;
}) {
  const { colors, scheme } = useTheme();
  // An outline's gray is all but the tone of the sky behind it.
  const ring = scheme === "dark" ? colors.ink : colors.muted;
  const insets = useSafeAreaInsets();
  const big = useBigFace();
  const [height, setHeight] = useState(0);
  // The phone turned since: the place it was in is another one now.
  const kept = at && (height === 0 || Math.abs(height - at.page) < 1) ? at : null;
  const size = kept?.size ?? big;
  const [room, setRoom] = useState(0);
  /** The face with all that is said under it, as laid out. */
  const [told, setTold] = useState<{ y: number; height: number } | null>(null);
  useCallSky(face && told && height > 0 ? (told.y + FACE_AIR + size / 2) / height : undefined, color);
  // Words too tall for the room under the face take it up with them, as little as shows them whole.
  const lowest = room > 0 && told ? room - told.height - SPACE[6] : Number.POSITIVE_INFINITY;
  const from = kept && Math.max(0, Math.min(kept.middle - size / 2 - FACE_AIR, lowest));
  return (
    <View style={styles.page} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
      {/* On a small phone with the largest text, a long name and a long reason are taller than the room over the keys. */}
      <ScrollView
        alwaysBounceVertical={false}
        onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
        contentContainerStyle={[styles.words, from !== null && { justifyContent: "flex-start", paddingTop: from }]}
      >
        <View
          style={styles.told}
          onLayout={({ nativeEvent: { layout } }) => setTold({ y: layout.y, height: layout.height })}
        >
          {face ? (
            <View style={styles.face}>
              <RingingFace agent={agent} size={size} color={ring} rings={rings}>
                {face(size)}
              </RingingFace>
            </View>
          ) : null}
          {/* As the call's own page (`CallPerson`): in the largest text the lines under a name never outgrow it. */}
          <TextCap max={CONTENT_MAX_SCALE}>{children}</TextCap>
        </View>
      </ScrollView>
      {/* As the call's own controls stand (`CallScreen`), so the face stays where it is as Answer is pressed. */}
      <View style={[styles.actions, { paddingBottom: insets.bottom + SPACE[8] }]}>{actions}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  words: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: SPACE[6] },
  told: { alignSelf: "stretch", alignItems: "center", gap: SPACE[4] },
  face: { marginVertical: FACE_AIR },
  actions: {
    flexDirection: "row",
    justifyContent: "space-around",
    alignSelf: "center",
    width: "100%",
    maxWidth: BUTTONS_WIDE,
  },
});
