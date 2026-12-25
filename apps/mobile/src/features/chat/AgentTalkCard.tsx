import { namesText } from "@agenteschat/client/lib/format";
import { type TalkCardFoot, talkSideParts } from "@agenteschat/client/lib/talk-line";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import { type ReactNode, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Icon, MESSAGE_CARD_X, PressScale, Text, useTheme } from "@/ui";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { BubblePartContext } from "../shared/bubble-part";
import { AgentFace } from "../shared/Face";
import { agentLook } from "../shared/logic";
import { liftedEdge, plateInset, RowPartContext, useMessageCardFrame, useRowLook } from "./look";
import { useRowDirectory } from "./row-data";

/** The faces before the names, in points. */
const NAME_FACE = 20;
/** As wide as a file's card on a large screen; on a phone, the column. */
const MAX_WIDTH = 480;

/**
 * Agents asking one another, as a card in the conversation (ADR 0034 addendum): "[face] Theo › [face] Atlas", each
 * face right before its own name, the one at work in its aura, the names wrapping between one another and never
 * inside one; under them the question in the asker's words (quiet, two lines at most), and, while it says something,
 * its state in its colour ("Respondendo", amber while it waits on the reader, red when it didn't finish), never a
 * clock. Once it came back the card is the two names and the question. The whole card is the tap: the two agents'
 * conversation, read only.
 * In a conversation of bubbles it is a bubble on the agents' column (its fill, its corners); in the other looks the
 * raised card with a hairline, on the words' column. Under a message's words it is part of that message's body, on its
 * column already.
 */
export function AgentTalkCard({
  askers,
  asked,
  working = [],
  question = null,
  foot,
  onOpen,
  hint,
  below,
}: {
  askers: readonly string[];
  asked: readonly string[];
  /** The agents at work on it now: in their aura, and the footer in the first one's colour. */
  working?: readonly string[];
  /** What was asked, in plain words; null when none was kept. */
  question?: string | null;
  foot: TalkCardFoot | null;
  onOpen?: (() => void) | undefined;
  /** What the card leaves out (why it failed), read to a screen reader. */
  hint?: string | null;
  /** Under the card: the rows a folded card lists once opened. */
  below?: ReactNode;
}) {
  const look = useRowLook();
  // Under an agent's words (a hand-off it made, who it reached) the card is a part of that message's body, which already
  // stands on the column: only on its own among the rows does it take the column's inset. Taken twice, it started a
  // bubble's inset in from the bubble and ended as far short of its end, too narrow for "Ada › Teo" on one line.
  const inBody = useContext(RowPartContext) !== null;
  const { colors: c, scheme } = useTheme();
  const bubbled = look.style === "bubbles";
  const lifted = look.wallpaper === true;
  // In bubbles, a part of the agents' side (lifted off a background as theirs are), on the cards' raised face; elsewhere
  // a card in a message.
  const part = useMemo(
    () => (bubbled ? { fill: c.raised, edge: lifted ? liftedEdge(scheme) : null } : null),
    [bubbled, lifted, scheme, c.raised],
  );
  return (
    <View style={[inBody ? null : plateInset(look), styles.column]}>
      <BubblePartContext.Provider value={part}>
        <RowPartContext.Provider value={0}>
          <Card
            askers={askers}
            asked={asked}
            working={working}
            question={question}
            foot={foot}
            onOpen={onOpen}
            hint={hint}
          />
        </RowPartContext.Provider>
      </BubblePartContext.Provider>
      {below}
    </View>
  );
}

function Card({
  askers,
  asked,
  working,
  question,
  foot,
  onOpen,
  hint,
}: {
  askers: readonly string[];
  asked: readonly string[];
  working: readonly string[];
  question: string | null;
  foot: TalkCardFoot | null;
  onOpen?: (() => void) | undefined;
  hint?: string | null | undefined;
}) {
  const { t, i18n } = useTranslation();
  const dir = useRowDirectory();
  const { colors: c } = useTheme();
  const frame = useMessageCardFrame();
  const nameOf = (id: string) => dir.agentById.get(id)?.name ?? t("mobile.chat.someone");
  const colorOf = (id: string | undefined) => {
    const agent = id ? dir.agentById.get(id) : undefined;
    return agent ? gradientOf(agentLook(agent).color)[1] : c.agent;
  };
  const tone =
    foot?.tone === "live"
      ? colorOf(working[0] ?? asked[0])
      : foot?.tone === "you"
        ? c.amberInk
        : foot?.tone === "bad"
          ? c.danger
          : c.muted;
  const talking = t("agentTalk.talking", {
    from: namesText(t, askers.map(nameOf), 2),
    to: namesText(t, asked.map(nameOf), 2),
  });
  // One side's names as people list them ("Atlas e Íris"), each after its own face; a name stays whole.
  const side = (ids: readonly string[]) =>
    talkSideParts(i18n.language, ids, (count) => t("notifications.namesMore", { count })).map((p, k) => {
      if (typeof p === "string") {
        const words = p.trim();
        return words ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a list's words have no identity of their own
          <Text key={k} variant="small" tone="muted">
            {words}
          </Text>
        ) : null;
      }
      const live = working.includes(p.agentId);
      return (
        <View key={p.agentId} style={styles.who}>
          <View style={live ? styles.aura : undefined}>
            <AgentFace
              agentId={p.agentId}
              size={NAME_FACE}
              framed
              mode={live ? "think" : "idle"}
              auraSize={NAME_FACE}
            />
          </View>
          <Text variant="small" tone="ink" numberOfLines={1} style={[styles.name, styles.shrink]}>
            {nameOf(p.agentId)}
          </Text>
        </View>
      );
    });
  return (
    <PressScale
      haptic={false}
      fill={false}
      to={0.98}
      onPress={onOpen}
      disabled={!onOpen}
      accessibilityRole={onOpen ? "button" : "summary"}
      accessibilityLabel={[talking, question, foot?.text].filter(Boolean).join(". ")}
      accessibilityHint={hint || undefined}
      style={styles.wrap}
      contentStyle={[styles.card, frame.style]}
    >
      <View style={styles.names}>
        {side(askers)}
        <Icon name="right" size={14} color={c.faint} />
        {side(asked)}
      </View>
      {question ? (
        <Text variant="small" tone="muted" numberOfLines={2} style={styles.question}>
          {question}
        </Text>
      ) : null}
      {foot ? (
        <Text variant="footnote" numberOfLines={1} style={[styles.state, { color: tone }]}>
          {foot.text}
        </Text>
      ) : null}
    </PressScale>
  );
}

const styles = StyleSheet.create({
  column: { gap: 8 },
  wrap: { alignSelf: "stretch", maxWidth: MAX_WIDTH },
  // A message card's sides, 12 above and under (the spacing scale).
  card: { paddingHorizontal: MESSAGE_CARD_X, paddingVertical: 12 },
  // The names wrap between one another, never inside one.
  names: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4 },
  who: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%" },
  // Room for the aura of the one at work, so it never touches the words beside it.
  aura: { marginHorizontal: 4 },
  name: { fontWeight: weightOn(os, weights.semibold) },
  shrink: { flexShrink: 1 },
  question: { marginTop: 4 },
  state: { marginTop: 8 },
});
