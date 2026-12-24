import type { Agent } from "@agenteschat/client";
import { planMark, SCENE_PLANS } from "@agenteschat/client/lib/no-ai";
import { teamGround, teamTones } from "@agenteschat/ui/sky/team";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { ComputerPortrait } from "@/computer/ComputerPortrait";
import type { ComputerState, PortraitKind } from "@/computer/cells";
import { Dither } from "@/sky/Dither";
import { ProviderLogo, Text, useTheme } from "@/ui";
import { CoverParallax } from "@/ui/cover";
import { AgentFace } from "../shared/Face";
import { FocusLive } from "../shared/parts";
import { sceneCast } from "./logic";

const TRAIL = [0, 1, 2];
/** The web's `--on-dark-danger`: a refused key's red, read on the night in either theme. */
const ON_SKY_DANGER = "#ff9a90";
const ON_NIGHT = "#ffffff";

/**
 * What connecting came to, on the sky (the web's, ADR 0160, addendum of 2026-12-13): `day`, it thinks, the day is up
 * and so is the team; `failed`, the provider refused the key, the night stays and the trail breaks in red.
 */
type SceneEnd = { day?: boolean; failed?: boolean };

/** A few pixels between two of the scene's figures, as on the web's: lit once done, broken in red when refused. */
function Trail({ day = false, failed = false }: SceneEnd) {
  const color = failed ? ON_SKY_DANGER : day ? ON_NIGHT : undefined;
  return (
    <View style={styles.trail}>
      {TRAIL.map((n) => (
        <View
          key={n}
          style={[styles.pixel, color ? { backgroundColor: color } : null, failed && n === 1 ? styles.gap : null]}
        />
      ))}
    </View>
  );
}

/**
 * The cover over every step that adds an AI and over "Quem usa?" (the web's band, ADR 0061, addendum of 2026-12-21):
 * the agents it is for (`sceneCast`), the computer the account goes on where one is known, then the AI's mark on its
 * plate (the first AIs' while none is picked), a few pixels between them. Edge to edge and up behind the clear bar, as
 * the agent's sky on its profile: the sky lags behind the scroll and stretches on a pull (`CoverParallax`), the scene
 * stays at its foot, and it holds still while the next page is over it. `asleep`: they have no AI yet. Decoration: the
 * step's words say what it shows.
 */
export function ConnectScene({
  y,
  height,
  agents,
  asleep = false,
  computer,
  mark,
  day = false,
  failed = false,
}: {
  y: SharedValue<number>;
  height: number;
  agents: readonly Pick<Agent, "id" | "builtin">[];
  asleep?: boolean;
  computer?: { kind: PortraitKind; state: ComputerState } | null;
  /** The AI's mark; none: not picked yet. */
  mark?: ReactNode;
} & SceneEnd) {
  const { colors: c, scheme } = useTheme();
  const { shown, big, more } = sceneCast(agents, Boolean(computer));
  const up = day ? 1 : 0;
  const trail = <Trail day={day} failed={failed} />;
  return (
    <FocusLive>
      <View style={{ height }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <CoverParallax y={y} style={StyleSheet.absoluteFill}>
          <Dither kind="sky" tones={teamTones(up, c.raised)} pixel={4} style={StyleSheet.absoluteFill} />
        </CoverParallax>
        <View style={styles.row}>
          {shown.length > 0 ? (
            <>
              <View style={styles.cast}>
                {shown.map((a) => (
                  <AgentFace
                    key={a.id}
                    agentId={a.id}
                    size={a.id === big ? 56 : 42}
                    mode={failed || (asleep && !day) ? "sleep" : "idle"}
                    expression={day ? "happy" : undefined}
                    framed={false}
                    ground={teamGround(up)}
                  />
                ))}
              </View>
              {more > 0 ? (
                <Text variant="footnote" style={{ color: day && scheme === "light" ? c.ink : ON_NIGHT }}>
                  {`+${more}`}
                </Text>
              ) : null}
              {trail}
            </>
          ) : null}
          {computer ? (
            <>
              <ComputerPortrait kind={computer.kind} state={computer.state} />
              {trail}
            </>
          ) : null}
          {mark ? (
            <View style={[styles.plate, { backgroundColor: c.raised }, failed ? styles.refused : null]}>{mark}</View>
          ) : (
            <View style={styles.marks}>
              {SCENE_PLANS.map((plan, i) => (
                <View key={plan} style={[styles.plate, { backgroundColor: c.raised }, i > 0 ? styles.over : null]}>
                  <ProviderLogo id={planMark(plan)} size="sm" />
                </View>
              ))}
            </View>
          )}
        </View>
      </View>
    </FocusLive>
  );
}

const styles = StyleSheet.create({
  row: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  cast: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  trail: { flexDirection: "row", gap: 5 },
  pixel: { width: 6, height: 6, backgroundColor: "#ffffff66" },
  // The broken link of a refused key's trail.
  gap: { opacity: 0 },
  refused: { borderWidth: 2, borderColor: ON_SKY_DANGER },
  marks: { flexDirection: "row" },
  plate: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  over: { marginLeft: -8 },
});
