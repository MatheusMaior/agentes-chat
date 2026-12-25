import { previewBody } from "@agenteschat/client/lib/message-body";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { PressScale, Text, useTheme } from "@/ui";
import { composerGlass, liftedSurface } from "@/ui/field-surface";
import { Glass, liquidHere } from "@/ui/Glass";
import { router } from "@/ui/navigation";
import { SPACE, TOUCH, TOUCH_OF } from "@/ui/rhythm";
import { useRowDirectory } from "../chat/row-data";
import type { ConversationRow } from "../chats/logic";
import { useChatOpener } from "../chats/split";
import { foldClock, useTellsFace } from "../launch/fold";
import { faceAt } from "../launch/logic";
import { chatHref } from "../links/logic";
import { AgentFace } from "../shared/Face";
import { agentLook } from "../shared/logic";

/**
 * The right hand on Conversas (ADR 0137): one place to ask anything, under the bar on the sky ("Mensagem para
 * Atlas", its face before it). It is the conversation's field, slim: the same glass where the iPhone has it, the same
 * edge and shadow elsewhere. It opens its DM (starting one when there is none yet). It never carries a count or a dot:
 * when the right hand answered and you haven't read it, its last line takes the invitation's place, in the text's own
 * color ("Atlas: deixei o resumo na sua conversa"). It is never a row of Recentes nor a face on the pinned strip.
 */
export function RightHandAsk({ row, onStart }: { row: ConversationRow; onStart: (agentId: string) => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const glass = composerGlass(liquidHere, theme);
  // Beside the list (ADR 0212) its conversation opens in the split's pane.
  const opener = useChatOpener();
  if (row.kind !== "dm") return null;
  const invite = t("mobile.chat.messageTo", { name: row.with.name });
  // Its own last words, unread: shown in place of the invitation (a reply from you keeps the invitation).
  const theirs =
    row.unread > 0 && row.last && row.last.author?.type === row.with.type && row.last.author.id === row.with.id
      ? previewBody(t, row.last.text, row.last.meta ?? null, row.last.mediaKind)
      : "";
  const words = theirs ? `${row.with.name}: ${theirs}` : invite;
  const open = () => {
    if (!row.channelId) onStart(row.with.id);
    else if (opener) opener.open({ channelId: row.channelId, threadId: null });
    else router.push(chatHref(row.channelId));
  };
  return (
    <PressScale
      to={0.985}
      haptic={false}
      hitSlop={SLOP}
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={words}
      accessibilityHint={theirs ? invite : undefined}
      style={[styles.field, glass ? null : liftedSurface(theme.colors, theme.fieldEdges)]}
      contentStyle={styles.inside}
    >
      {glass ? <Glass liquid interactive={false} style={styles.glass} /> : null}
      <LandingFace agentId={row.with.id} />
      <Text
        variant="callout"
        tone={theirs ? "ink" : "muted"}
        numberOfLines={1}
        maxFontSizeMultiplier={WORDS_MAX}
        style={styles.grow}
      >
        {words}
      </Text>
    </PressScale>
  );
}

/** Its face, which the agent that opened the app lands in (`LaunchSplash`): away until then, and in with a pop. */
function LandingFace({ agentId }: { agentId: string }) {
  const agent = useRowDirectory().anyAgent(agentId);
  const tile = useTellsFace(useMemo(() => agentLook(agent), [agent]));
  const lands = useAnimatedStyle(() => {
    const scale = faceAt(foldClock.value);
    return { opacity: scale > 0 ? 1 : 0, transform: [{ scale: scale > 0 ? scale : 1 }] };
  });
  return (
    <Animated.View ref={tile} style={lands}>
      <AgentFace agentId={agentId} size={FACE} />
    </Animated.View>
  );
}

/**
 * As slim as a control on both systems, its face the app's own square as far from the left edge as from the top and
 * the words. So they start 44 into the field, right under the workspace's name (its mark's 32 and 12 of air).
 */
export const ASK_HEIGHT = TOUCH_OF.ios;
/** On one line at every text size: past this "Mensagem para Atlas" would lose the name, which is what it is for. */
const WORDS_MAX = 1.6;
const FACE = 24;
const ROOM = (ASK_HEIGHT - FACE) / 2;
/** Android asks 48 of a finger's target: the rest is around it. */
const SLOP = { top: (TOUCH - ASK_HEIGHT) / 2, bottom: (TOUCH - ASK_HEIGHT) / 2 };

const styles = StyleSheet.create({
  field: { minHeight: ASK_HEIGHT, borderRadius: ASK_HEIGHT / 2 },
  // Not clipped to its box, as the message field's: the shadow the system draws around its glass is what lifts it.
  glass: {
    ...StyleSheet.absoluteFill,
    pointerEvents: "none",
    borderRadius: ASK_HEIGHT / 2,
    borderCurve: "continuous",
    overflow: "visible",
  },
  inside: {
    flexDirection: "row",
    alignItems: "center",
    gap: ROOM,
    paddingLeft: ROOM,
    paddingRight: SPACE[4],
    paddingVertical: SPACE[2],
  },
  grow: { flex: 1, minWidth: 0 },
});
