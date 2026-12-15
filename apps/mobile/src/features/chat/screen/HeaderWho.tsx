import { bodyTones, type Expression } from "@agenteschat/ui/agent/engine";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { AuraFace } from "@/agent/AuraFace";
import { LivePause } from "@/agent/live";
import { agentLayout } from "@/agent/poses";
import { Glass, haptics, motion, PressScale, SCREEN_X, Text, TOUCH, useReducedMotion, useTheme } from "@/ui";
import { AgentFace, Face } from "../../shared/Face";
import { agentLook } from "../../shared/logic";
import type { StatusWords } from "../../status/logic";
import { StatusWordsText } from "../../status/StatusWords";
import { useRowDirectory } from "../row-data";
import {
  BAR_ROW,
  BODY_BELOW_ROW,
  MEMBER_NAME_TOP,
  memberNameWidth,
  NAME_PILL,
  TAP_HOLD_MS,
  tapFace,
} from "./who-logic";

/**
 * The DM's agent on iOS's bar: its box, whose body (`agentLayout`: 86% of it, 74% with an accessory over it) stands
 * about as tall as the bar's row and a little more, its feet `BODY_BELOW_ROW` under the row on the name's pill. A
 * smaller one read lost between the bar's buttons, apart from its name.
 */
const BODY_BOX = 52;
/** A touch tilted, as a sticker set down by hand. */
const TILT = "-6deg";
/** The body's corner (the engine's `BODY_RADIUS`), for the shadow under it. */
const BODY_CORNER = 0.29;
/** The shadow's caster sits this far inside the body, so its edge never shows past a turned body's side. */
const CASTER_IN = 4;
/** A person's face on iOS's bar, in a DM: a tile as tall as the agent's body. */
const PERSON_FACE = 40;
/** The name pill's words grow with the text size this far at most: the pill's height is fixed. */
const NAME_MAX = 1.2;

/**
 * An agent's own body on iOS's bar over its DM's name (`NamePill`): unframed, turned a little so one side shows
 * (`gaze` "aside"), a touch tilted, over a soft shadow in its color, in its aura while it works. A tap plays with it:
 * it squashes under the finger with a light tick, and on release makes a face (`tapFace`, one after another) and looks
 * at whoever holds the phone, then rests again (`TAP_HOLD_MS`). With Reduce Motion only the face changes. What the
 * conversation is and what a tap on it opens are the name pill's: the body is left out of what a screen reader reads.
 */
export const DmBody = memo(function DmBody({
  agentId,
  busy,
  glowing,
  inView,
}: {
  agentId: string;
  /** At work here: it writes. */
  busy: boolean;
  /** Its aura: at work here or on any of its tasks (`HeaderPill`'s DM rule, ADR 0128). */
  glowing: boolean;
  /** The conversation shows: the body moves (the bar is drawn outside the screen's pause). */
  inView: boolean;
}) {
  const dir = useRowDirectory();
  const look = agentLook(dir.anyAgent(agentId));
  const reduced = useReducedMotion();
  const box = agentLayout(BODY_BOX, Boolean(look.accessory));
  const tone = bodyTones(look.color)[1] ?? "#000000";
  const [face, setFace] = useState<Expression | null>(null);
  const taps = useRef(0);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (rest.current) clearTimeout(rest.current);
    },
    [],
  );
  const squash = useSharedValue(0);
  const squashed = useAnimatedStyle(() => ({
    transform: [{ rotate: TILT }, { scaleX: 1 + 0.06 * squash.value }, { scaleY: 1 - 0.1 * squash.value }],
  }));
  const play = () => {
    setFace(tapFace(taps.current));
    taps.current += 1;
    haptics.selection();
    if (rest.current) clearTimeout(rest.current);
    rest.current = setTimeout(() => setFace(null), TAP_HOLD_MS);
  };
  const corner = box.inner * BODY_CORNER;
  return (
    <Pressable
      onPressIn={() => {
        haptics.light();
        if (!reduced) squash.value = withTiming(1, { duration: 90, easing: motion.easeOut });
      }}
      onPressOut={() => {
        squash.value = reduced ? 0 : withSpring(0, motion.pop);
      }}
      onPress={play}
      style={styles.bodyRow}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View style={[styles.body, { marginBottom: -BODY_BELOW_ROW }, squashed]}>
        <View
          pointerEvents="none"
          style={[
            styles.caster,
            {
              left: box.x + CASTER_IN,
              top: box.y + CASTER_IN,
              width: box.inner - 2 * CASTER_IN,
              height: box.inner - 2 * CASTER_IN,
              borderRadius: corner,
              backgroundColor: tone,
              shadowColor: tone,
            },
          ]}
        />
        <View pointerEvents="none" style={[styles.layer, { left: box.x, top: box.y }]}>
          <AuraFace color={look.color} size={box.inner} on={glowing}>
            <View style={{ width: box.inner, height: box.inner }} />
          </AuraFace>
        </View>
        <LivePause paused={!inView}>
          <AgentFace
            agentId={agentId}
            size={BODY_BOX}
            framed={false}
            mode={busy ? "run" : "idle"}
            live={inView}
            aura={false}
            gaze={face ? "you" : "aside"}
            expression={face ?? undefined}
          />
        </LivePause>
      </Animated.View>
    </Pressable>
  );
});

/**
 * A person's face on iOS's bar over their DM's name, with their presence (ADR 0084); a tap does what the name's does.
 */
export const DmPersonFace = memo(function DmPersonFace({
  who,
  onPress,
}: {
  who: { type: string; id: string };
  onPress: () => void;
}) {
  const c = useTheme().colors;
  return (
    <Pressable
      onPress={onPress}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.person}
    >
      <Face who={who} size={PERSON_FACE} live={false} presence ring={c.bg} />
    </Pressable>
  );
});

/**
 * The native bar receives touches above the name, including the count to the right. The picture itself lives
 * with the name behind its glass. Give UIKit a nonzero title from the first layout, even before a roster arrives.
 */
export function MemberButton({
  onPress,
  onHold,
  label,
}: {
  onPress: () => void;
  onHold: () => void;
  /** Without a separate count the accessible name pill already has this action. */
  label?: string | undefined;
}) {
  return (
    <PressScale
      accessible={!!label}
      accessibilityElementsHidden={!label}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onLongPress={onHold}
      delayLongPress={300}
      style={{ width: BAR_ROW * 2, height: BAR_ROW }}
    />
  );
}

/**
 * The name and its quieter line in one glass button. A channel draws its portraits just behind this glass.
 * Tapping opens the conversation's details, holding switches conversations.
 */
export function NamePill({
  mark,
  portraits,
  name,
  line,
  top,
  label,
  onPress,
  onHold,
  holdHint,
}: {
  /** Before the name: a channel's "#" or lock. */
  mark?: ReactNode;
  portraits?: ReactNode;
  name: string;
  /** Its quiet line: an agent's status in it leads with our icon (`IconWords`). */
  line: StatusWords | undefined;
  /** Where it stands: at the body's feet, under the bar's row (`nameTopOf`). */
  top: number;
  label: string;
  onPress: () => void;
  onHold?: (() => void) | undefined;
  holdHint?: string | undefined;
}) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const room = portraits ? memberNameWidth(width - 2 * (SCREEN_X + TOUCH)) : { maxWidth: width - 2 * SCREEN_X };
  return (
    <View pointerEvents="box-none" style={[styles.nameSlot, { top }]}>
      {portraits ? (
        <View pointerEvents="none" accessibilityElementsHidden style={styles.behindName}>
          {portraits}
        </View>
      ) : null}
      <PressScale
        to={0.97}
        onPress={onPress}
        {...(onHold ? { delayLongPress: 300, onLongPress: onHold } : {})}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={holdHint}
        style={room}
      >
        <Glass liquid interactive={!portraits} intensity={70} style={[styles.name, { borderColor: colors.line2 }]}>
          {mark}
          <Text variant="callout" numberOfLines={1} maxFontSizeMultiplier={NAME_MAX} style={styles.nameWords}>
            {name}
            {line ? (
              <Text variant="subhead" tone="muted" maxFontSizeMultiplier={NAME_MAX} style={styles.nameLine}>
                {" · "}
                <StatusWordsText words={line} variant="subhead" color={colors.muted} cap={NAME_MAX} />
              </Text>
            ) : null}
          </Text>
        </Glass>
      </PressScale>
    </View>
  );
}

const styles = StyleSheet.create({
  // The squash and the tilt turn round its feet.
  // The bar lays its title out in its row: the body's box rises over the row's top and its feet stand under it.
  bodyRow: { width: BODY_BOX, height: BAR_ROW, justifyContent: "flex-end" },
  body: { width: BODY_BOX, height: BODY_BOX, transformOrigin: "50% 100%" },
  caster: { position: "absolute", shadowOpacity: 0.28, shadowRadius: 8, shadowOffset: { width: 0, height: 6 } },
  layer: { position: "absolute" },
  person: { width: PERSON_FACE, height: PERSON_FACE },
  nameSlot: { position: "absolute", left: 0, right: 0, alignItems: "center", zIndex: 2 },
  behindName: { position: "absolute", top: -MEMBER_NAME_TOP },
  name: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    height: NAME_PILL.height,
    paddingHorizontal: 12,
    borderRadius: NAME_PILL.height / 2,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  nameWords: { flexShrink: 1, fontWeight: "600", lineHeight: 20 },
  nameLine: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
});
