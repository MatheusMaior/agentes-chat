import type { OrgSummary } from "@agenteschat/client";
import { eyeShapes } from "@agenteschat/ui/agent/engine";
import { workspaceSky } from "@agenteschat/ui/sky/accent";
import { StyleSheet, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { LogoMark, useTheme } from "@/ui";
import { WorkspaceMark } from "../me/WorkspacesPages";
import { isMine } from "../me/workspaces-logic";

/** The mark's eyes on its body, which fills its box (`LogoMark`). */
const EYES = eyeShapes("round");
/** Asleep, an eye is the line of its lid. */
const SHUT = 0.12;
const OPEN_MS = 140;
/** Awake, it stands up a little and settles. */
const SWELL = 1.09;
const SWELL_MS = 120;
const SETTLE_MS = 160;

/**
 * The mark of the workspace you are in, in the menu. It sleeps while the home is only being pulled, and wakes the moment
 * letting go would open the menu, so you see that it takes as you feel it. A logo or a face of its own has no eyes to
 * open: it only stands up. With reduced motion it is awake from the start.
 */
export function WakingMark({
  org,
  size,
  awake,
}: {
  org: Pick<OrgSummary, "mode" | "role" | "logo" | "accent">;
  size: number;
  awake: SharedValue<boolean>;
}) {
  const { reducedMotion, motion } = useTheme();
  const swell = useSharedValue(1);
  const eyes = useDerivedValue(
    () => withTiming(reducedMotion || awake.get() ? 1 : 0, { duration: OPEN_MS, easing: motion.easeOut }),
    [reducedMotion],
  );
  useAnimatedReaction(
    () => awake.get(),
    (now, before) => {
      if (reducedMotion || !now || before !== false) return;
      swell.set(withSequence(withTiming(SWELL, { duration: SWELL_MS }), withTiming(1, { duration: SETTLE_MS })));
    },
    [reducedMotion],
  );
  const stands = useAnimatedStyle(() => ({ transform: [{ scale: swell.get() }] }));
  const open = useAnimatedStyle(() => ({ transform: [{ scaleY: SHUT + (1 - SHUT) * eyes.get() }] }));
  // The mark the engine draws: a workspace with a logo, or a personal one (your face), has its own.
  const drawn = !org.logo && !isMine(org);
  return (
    <Animated.View style={stands}>
      {drawn ? (
        <View style={{ width: size, height: size }}>
          <LogoMark fill size={size} eyes={false} sky={workspaceSky(org.accent ?? null)} />
          {EYES.map((e) => (
            <Animated.View
              key={e.x}
              style={[
                styles.eye,
                {
                  left: e.x * size,
                  top: e.y * size,
                  width: e.w * size,
                  height: e.h * size,
                  borderRadius: (e.w * size) / 2,
                },
                open,
              ]}
            />
          ))}
        </View>
      ) : (
        <WorkspaceMark org={org} size={size} />
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // The engine's eye color, as `LogoMark` draws it.
  eye: { position: "absolute", backgroundColor: "#ffffff" },
});
