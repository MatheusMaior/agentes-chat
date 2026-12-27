import type { Message, MessageReceipt } from "@agenteschat/client";
import {
  type ConversationWait,
  fanChipText,
  fanOutOf,
  fanOutText,
  fanShows,
  queueWaitText,
  waitingFor,
} from "@agenteschat/client/lib/computer-queue";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Chip, LineIcon, Text } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { BUBBLE_FACE_SIZE, BUBBLES_EDGE, isPage, PAGE_FACE, rowFrame } from "../chat/logic";
import { lookRows, useQuietInset, useRhythm, useRowLook } from "../chat/look";
import { PageHead, PageName } from "../chat/PageHead";
import { useRowDirectory, useRowMeId } from "../chat/row-data";
import { AgentFace } from "../shared/Face";
import { useColors } from "../shared/hooks";
import { useAgentsQueue, useOpenQueue } from "./QueueSheet";

/**
 * Where "thinking" shows, at the end of the conversation, for a run that waits in line for its computer
 * (`conversationWaits`: one per run): its face and name, one line ("In line · starts soon", or
 * "In line · 3rd" with others ahead), "You go first" on my own request at the head of the line, and "See queue". It
 * lives as long as the receipts say the run waits.
 */
export const QueueWaitRow = memo(function QueueWaitRow({
  channelId,
  wait: { agentId, runId },
}: {
  channelId: string;
  wait: ConversationWait;
}) {
  const rhythm = useRhythm();
  const { faces, style } = useRowLook();
  const page = isPage(style);
  const { t, i18n } = useTranslation();
  const dir = useRowDirectory();
  const meId = useRowMeId();
  const openQueue = useOpenQueue();
  const { machineId, queue } = useAgentsQueue([agentId]);
  const name = (id: string) => dir.anyAgent(id)?.name;
  const w = waitingFor(queue, runId ? { runOf: { [agentId]: runId } } : undefined, agentId, channelId);
  const first = w?.people && w.position === 1 && w.purpose.kind === "person" && w.purpose.userId === meId;
  const c = useColors();
  const who = name(agentId) ?? t("channel.unknownAgent");
  return (
    <View
      style={[page ? lookRows.pageRow : styles.turn, rowFrame(rhythm.block, rhythm.turn)]}
      accessibilityLiveRegion="polite"
    >
      {page && faces ? (
        <PageHead face={<AgentFace agentId={agentId} size={PAGE_FACE} mode="rest" />}>
          <PageName name={who} />
        </PageHead>
      ) : faces ? (
        <AgentFace agentId={agentId} size={BUBBLE_FACE_SIZE} mode="rest" />
      ) : null}
      <View style={page ? styles.pageBody : styles.body}>
        {page ? null : (
          <Text variant="footnote" tone="ink2" style={styles.name} numberOfLines={1}>
            {who}
          </Text>
        )}
        <View style={styles.say}>
          <LineIcon name="wait" size={13} color={c.muted} variant="footnote" />
          <Text variant="footnote" tone="muted" style={styles.grow}>
            {queueWaitText(t, i18n.language, w)}
          </Text>
        </View>
        <View style={styles.acts}>
          {first ? <Chip icon="person" label={t("queue.youFirst")} /> : null}
          {machineId ? (
            <Button variant="ghost" size="sm" label={t("queue.see")} onPress={() => openQueue(machineId)} />
          ) : null}
        </View>
      </View>
    </View>
  );
});

/**
 * Under an agent's message that called several agents: one strip instead of a "busy" line each. "12 agents called ·
 * 2 answered · 2 working · 8 in line", a chip per agent (answered, working, its place in line), live, and "See
 * queue". It goes once none works or waits: each reply is its own message.
 */
export function FanStrip({ message: m, receipt }: { message: Message; receipt: MessageReceipt | undefined }) {
  const rhythm = useRhythm();
  const inset = useQuietInset();
  const { t, i18n } = useTranslation();
  const dir = useRowDirectory();
  const c = useColors();
  const openQueue = useOpenQueue();
  const { machineId, queue } = useAgentsQueue(m.mentionedAgentIds);
  const fan = fanOutOf(receipt, queue);
  if (!fanShows(m, fan, receipt)) return null;
  const summary = fanOutText(t, fan);
  return (
    <View
      style={[styles.fan, { borderColor: c.line2, marginLeft: inset, marginTop: rhythm.part }]}
      accessibilityLiveRegion="polite"
    >
      <View style={styles.fanHead}>
        <Text variant="footnote" tone="ink2" style={[styles.grow, styles.name]}>
          {summary}
        </Text>
        {machineId ? (
          <Button variant="ghost" size="sm" label={t("queue.see")} onPress={() => openQueue(machineId)} />
        ) : null}
      </View>
      <View style={styles.chips}>
        {fan.agents.map((a) => (
          <Chip
            key={a.agentId}
            leading={<AgentFace agentId={a.agentId} size={14} live={false} framed={false} />}
            label={dir.anyAgent(a.agentId)?.name ?? t("channel.unknownAgent")}
            trailing={`· ${fanChipText(t, i18n.language, a)}`}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // The turn a live row takes (MessageRow, LiveRows): its reply takes the same place.
  turn: { flexDirection: "row", gap: SPACE[2], paddingHorizontal: BUBBLES_EDGE },
  body: { flex: 1, minWidth: 0, gap: 4 },
  pageBody: { gap: SPACE[1] },
  name: { fontWeight: "600" },
  say: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  grow: { flex: 1, minWidth: 0 },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 2 },
  // Under the message's text, in its column.
  fan: {
    marginRight: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
  },
  fanHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
