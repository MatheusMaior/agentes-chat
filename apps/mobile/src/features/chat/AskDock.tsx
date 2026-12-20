import { browserHandoffOf, type Message } from "@agenteschat/client";
import { actionCardOf, agentProposalOf } from "@agenteschat/client/lib/action-cards";
import { useWaitOrigin } from "@agenteschat/client/lib/conversation-waits";
import { messageProposalCards } from "@agenteschat/client/lib/proposals";
import type { ConversationApproval } from "@agenteschat/client/lib/waiting";
import { useLayoutEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
  type SharedValue,
  useAnimatedStyle,
} from "react-native-reanimated";
import { Icon, motion, PressScale, Text, useReducedMotion, useTheme } from "@/ui";
import { COMPOSER_FIELD } from "@/ui/Composer";
import { composerSurface, type FieldEdges } from "@/ui/field-surface";
import type { AppColors, Scheme } from "@/ui/palette";
import { SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { InstructionProposals } from "../agents/InstructionProposalCard";
import { ProposalCard } from "../agents/ProposalCard";
import { HandoffCard } from "../browser/HandoffCard";
import { SettingsProposals } from "../right-hand/SettingsCard";
import { useOrgId } from "../shared/hooks";
import { AskDockControls, dockFill, InDockContext, useDockState } from "./ask-dock-parts";
import { secretRequestOf } from "./ask-store";
import { CardSky, useAskStore } from "./asks";
import { ApprovalAsk, ApprovalInline, QuestionCard } from "./cards";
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
/**
 * The dock never takes more than this share of the window the keyboard leaves, so the conversation's header stays in
 * sight over it, the keyboard up too; nor less than `DOCK_FLOOR`, where its first line and its decision still fit.
 */
const DOCK_SHARE = 0.45;
const DOCK_FLOOR = 200;

/** The tray's surface: the field's outline, its fill `dockFill`. */
const traySurface = (colors: AppColors, edges: FieldEdges, scheme: Scheme): ViewStyle => ({
  ...composerSurface(colors, edges, os),
  backgroundColor: dockFill(colors, scheme),
});

/**
 * The requests waiting for the person here, as a tray that comes out from behind the composer (the web's
 * `RequestDock`): its top corners the field's, the field's outline on a step under its fill, so the two read as one
 * place to answer in. Wider than the field, as wide as its parent lets it (`ChatDock`: the screen's), it runs on down
 * behind the field (`under`, as the field lays out) and the box's bottom padding (`pad`): a sheet the field stands in,
 * never a corner of it showing beside the field. The front request whole, up to two edges of the others stacked behind
 * its top, oldest first. Its card is the message's own (the same component the row draws, `InDockContext` telling it
 * where it is); the message keeps a stub that brings it forward (`AskStub`). Answered, it leaves the dock and its
 * message shows it as the record of how it ended. It never grows past 45% of what the keyboard leaves of the window
 * (`DOCK_SHARE`): the card's first line and its decision stay, and its words scroll between them (`AskCard`). Empty,
 * it draws nothing.
 */
export function AskDock({
  messages,
  approvals,
  onSee,
  under,
  pad,
}: {
  messages: readonly Message[];
  approvals: readonly ConversationApproval[];
  onSee: (item: ConversationApproval) => void;
  under: SharedValue<number>;
  pad: number;
}) {
  const store = useAskStore();
  const dock = useDockState(store);
  useLayoutEffect(() => {
    store?.setElsewhere(approvals.map(({ source, review }) => ({ messageId: source.messageId, id: review.id })));
  }, [store, approvals]);
  const { colors, fieldEdges, scheme } = useTheme();
  const reduced = useReducedMotion();
  const { height } = useWindowDimensions();
  // The keyboard's height while it is up: the dock's room changes once as it comes and goes, and the tray glides to it.
  const keyboard = useKeyboardState((k) => (k.isVisible ? k.height : 0));
  const room = Math.max(DOCK_FLOOR, (height - keyboard) * DOCK_SHARE);
  // Its foot follows the field's height on the UI thread: a field growing a line never draws the dock again.
  const sheetFoot = useAnimatedStyle(() => ({ marginBottom: -(under.get() + pad) }));
  const trayFoot = useAnimatedStyle(() => {
    const foot = under.get() + pad;
    return { paddingBottom: foot, maxHeight: room + foot };
  });
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const front = dock.front ? byId.get(dock.front) : undefined;
  const away = !front ? approvals.find((a) => a.source.messageId === dock.front) : undefined;
  if (!store || (!front && !away)) return null;
  const agentId = front?.author.id ?? away?.review.agentId;
  const behind = Math.min(dock.entries.length - 1, 2);
  const stacked = dock.entries.length > 1;
  return (
    <Animated.View
      entering={reduced ? undefined : FadeIn.duration(220)}
      exiting={reduced ? undefined : FadeOut.duration(160)}
      layout={reduced ? undefined : TRAY_GLIDE}
      style={[{ paddingTop: behind * PEEK }, sheetFoot]}
    >
      {behind > 1 ? <View style={[styles.peek, styles.far, traySurface(colors, fieldEdges, scheme)]} /> : null}
      {behind > 0 ? (
        <View style={[styles.peek, { top: (behind - 1) * PEEK }, traySurface(colors, fieldEdges, scheme)]} />
      ) : null}
      <Animated.View
        layout={reduced ? undefined : TRAY_GLIDE}
        style={[styles.box, traySurface(colors, fieldEdges, scheme), trayFoot]}
      >
        {/* One header across the tray's top: the agent's pixel sky behind the steps and the card's first line alike,
            the card's words on the tray's own surface under it, no line between. */}
        {agentId ? (
          <CardSky
            agentId={agentId}
            fill={dockFill(colors, scheme)}
            ended={false}
            style={stacked ? styles.skyStacked : styles.sky}
          />
        ) : null}
        {stacked ? <AskDockControls store={store} bar /> : null}
        <InDockContext.Provider value>
          {/* Another request in front: its words fade in on the tray's surface, which stays. */}
          <Animated.View
            key={away?.review.id ?? dock.front}
            entering={reduced ? undefined : FadeIn.duration(160)}
            style={styles.front}
          >
            {front ? (
              <DockedAsks message={front} />
            ) : away ? (
              <ApprovalAsk
                approval={away.review}
                neutral={away.neutral}
                origin={<ApprovalOrigin item={away} onSee={onSee} />}
              />
            ) : null}
          </Animated.View>
        </InDockContext.Provider>
      </Animated.View>
    </Animated.View>
  );
}

/** Only the visible card reads its thread's title. The link goes straight to its original message. */
function ApprovalOrigin({ item, onSee }: { item: ConversationApproval; onSee: (item: ConversationApproval) => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const origin = useWaitOrigin(useOrgId(), item, t("threads.dm"));
  const label = item.fromThread ? t("threads.open") : t("ask.bar.see");
  return (
    <PressScale
      fill={false}
      accessibilityRole="link"
      accessibilityLabel={[label, origin].filter(Boolean).join(". ")}
      onPress={() => onSee(item)}
      hitSlop={{ top: SPACE[3], bottom: SPACE[3] }}
      style={styles.origin}
      contentStyle={styles.place}
    >
      {item.fromThread ? <Icon name="reply" size={14} color={colors.muted} /> : null}
      <Text
        variant="footnote"
        tone="muted"
        numberOfLines={1}
        style={[styles.name, { textDecorationColor: colors.line2 }]}
      >
        {origin || label}
      </Text>
    </PressScale>
  );
}

/** A message's waiting request, drawn by the card its row draws (`MessageRow`), here in the dock. */
function DockedAsks({ message: m }: { message: Message }) {
  const meta = m.meta;
  const approvalId = approvalIdOf(meta);
  const question = questionOf(meta);
  const secret = secretRequestOf(meta);
  const handoff = browserHandoffOf(meta);
  // A change the person may make: its question alone (`ChangeInChat` leaves what is settled in the message).
  const card = actionCardOf(meta);
  return (
    <>
      {agentProposalOf(meta) ? <ProposalCard message={m} /> : null}
      {messageProposalCards(meta).length > 0 ? <InstructionProposals message={m} /> : null}
      {card?.kind === "settings_proposal" && !card.delegate ? <SettingsProposals message={m} /> : null}
      {approvalId ? <ApprovalInline approvalId={approvalId} messageId={m.id} /> : null}
      {handoff ? <HandoffCard handoff={handoff} /> : null}
      {question?.kind === "location" ? (
        <LocationCard key={`${question.id}:${question.status}`} question={question} />
      ) : question ? (
        <QuestionCard
          key={`${question.id}:${question.status}`}
          question={question}
          why={typeof meta?.why === "string" ? meta.why : undefined}
        />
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
  origin: { flexShrink: 1 },
  place: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  name: { flexShrink: 1, textDecorationLine: "underline" },
  // Its foot (`under` and `pad`, under the field and drawn before it) takes no room: the field stands right under the
  // card.
  box: {
    borderTopLeftRadius: DOCK_R,
    borderTopRightRadius: DOCK_R,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  // The front card gives way to the tray's height, so only its words scroll.
  front: { flexShrink: 1, minHeight: 0 },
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
