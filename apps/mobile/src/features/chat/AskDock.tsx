import { browserHandoffOf, type Message } from "@agenteschat/client";
import { agentProposalOf } from "@agenteschat/client/lib/action-cards";
import { useMemo } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { motion, useReducedMotion, useTheme } from "@/ui";
import { COMPOSER_FIELD } from "@/ui/Composer";
import { composerSurface, type FieldEdges } from "@/ui/field-surface";
import type { AppColors } from "@/ui/palette";
import { SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { ProposalCard } from "../agents/ProposalCard";
import { HandoffCard } from "../browser/HandoffCard";
import { AskDockControls, InDockContext, useDockState } from "./ask-dock-parts";
import { secretRequestOf } from "./ask-store";
import { CardSky, useAskStore } from "./asks";
import { ApprovalInline, QuestionCard } from "./cards";
import { LocationCard } from "./LocationCard";
import { approvalIdOf, questionOf } from "./logic";
import { SecretCard } from "./SecretCard";
import { SecretItemsCard } from "./SecretItemsCard";

/** The dock's corner: the composer's capsule's, so the two read as one place to answer in. */
const DOCK_R = COMPOSER_FIELD / 2;
/**
 * Another request in front, or the front one folded: the tray's height glides from the last one to the new one, the dock
 * and its tray together so its foot stays on the field, never shut and open again.
 */
const TRAY_GLIDE = LinearTransition.duration(260).easing(motion.easeOut);
/** Each card stacked behind the front one shows this much of its top edge. */
const PEEK = SPACE[2];

/** The tray's surface: the field's outline, a step under its fill. */
const traySurface = (colors: AppColors, edges: FieldEdges): ViewStyle => ({
  ...composerSurface(colors, edges, os),
  backgroundColor: colors.sunken,
});

/**
 * The requests waiting for the person here, as a tray that comes out from behind the composer (the web's
 * `RequestDock`): its top corners the field's, its bottom under the field, the field's outline on a step under its fill,
 * so the two read as one place to answer in. The front request whole, up to two edges of the others stacked behind its
 * top, oldest first. Its card is the message's own
 * (the same component the row draws, `InDockContext` telling it where it is); the message keeps a stub that brings it
 * forward (`AskStub`). Answered, it leaves the dock and its message shows it as the record of how it ended. Its words
 * scroll inside past 45% of the window. Empty, it draws nothing.
 */
export function AskDock({ messages }: { messages: readonly Message[] }) {
  const store = useAskStore();
  const dock = useDockState(store);
  const { colors, fieldEdges } = useTheme();
  const reduced = useReducedMotion();
  const { height } = useWindowDimensions();
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const front = dock.front ? byId.get(dock.front) : undefined;
  if (!store || !front) return null;
  const behind = Math.min(dock.entries.length - 1, 2);
  const stacked = dock.entries.length > 1;
  return (
    <Animated.View
      entering={reduced ? undefined : FadeIn.duration(220)}
      exiting={reduced ? undefined : FadeOut.duration(160)}
      layout={reduced ? undefined : TRAY_GLIDE}
      style={[styles.dock, { paddingTop: behind * PEEK }]}
    >
      {behind > 1 ? <View style={[styles.peek, styles.far, traySurface(colors, fieldEdges)]} /> : null}
      {behind > 0 ? (
        <View style={[styles.peek, { top: (behind - 1) * PEEK }, traySurface(colors, fieldEdges)]} />
      ) : null}
      <Animated.View layout={reduced ? undefined : TRAY_GLIDE} style={[styles.box, traySurface(colors, fieldEdges)]}>
        {/* One header across the tray's top: the agent's pixel sky behind the steps and the card's first line alike,
            the card's words on the tray's own surface under it, no line between. */}
        {front.author.id ? (
          <CardSky
            agentId={front.author.id}
            fill={colors.sunken}
            ended={false}
            style={stacked ? styles.skyStacked : styles.sky}
          />
        ) : null}
        {stacked ? <AskDockControls store={store} bar /> : null}
        <ScrollView
          style={{ maxHeight: height * 0.45 }}
          contentContainerStyle={styles.under}
          bounces={false}
          keyboardShouldPersistTaps="handled"
        >
          <InDockContext.Provider value>
            {/* Another request in front: its words fade in on the tray's surface, which stays. */}
            <Animated.View key={front.id} entering={reduced ? undefined : FadeIn.duration(160)}>
              <DockedAsks message={front} />
            </Animated.View>
          </InDockContext.Provider>
        </ScrollView>
      </Animated.View>
    </Animated.View>
  );
}

/** A message's waiting request, drawn by the card its row draws (`MessageRow`), here in the dock. */
function DockedAsks({ message: m }: { message: Message }) {
  const meta = m.meta;
  const approvalId = approvalIdOf(meta);
  const question = questionOf(meta);
  const secret = secretRequestOf(meta);
  const handoff = browserHandoffOf(meta);
  return (
    <>
      {agentProposalOf(meta) ? <ProposalCard message={m} /> : null}
      {approvalId ? <ApprovalInline approvalId={approvalId} messageId={m.id} /> : null}
      {handoff ? <HandoffCard handoff={handoff} /> : null}
      {question?.kind === "location" ? (
        <LocationCard key={`${question.id}:${question.status}`} question={question} />
      ) : question ? (
        <QuestionCard key={`${question.id}:${question.status}`} question={question} />
      ) : null}
      {secret?.items ? (
        <SecretItemsCard key={`${secret.id}:${secret.status}`} request={secret} />
      ) : secret ? (
        <SecretCard key={`${secret.id}:${secret.status}`} request={secret} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // Its last corner's worth runs under the field, drawn after it; narrower than the field, a tray tucked behind it.
  dock: { marginBottom: -DOCK_R, marginHorizontal: SPACE[3] },
  box: {
    borderTopLeftRadius: DOCK_R,
    borderTopRightRadius: DOCK_R,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  under: { paddingBottom: DOCK_R },
  // The header's sky: the card's first line, and the steps' bar over it when requests stack.
  sky: { height: 56 },
  skyStacked: { height: 96 },
  // An edge of a card behind: the tray's surface, narrower and fainter the further back.
  peek: {
    position: "absolute",
    top: 0,
    left: SPACE[4],
    right: SPACE[4],
    height: SPACE[8],
    borderTopLeftRadius: DOCK_R,
    borderTopRightRadius: DOCK_R,
    borderCurve: "continuous",
    opacity: 0.8,
  },
  far: { left: SPACE[8], right: SPACE[8], opacity: 0.5 },
});
