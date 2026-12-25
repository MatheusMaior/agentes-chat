import type { CodeSession } from "@agenteschat/client";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { Icon, PlanTrack, Pressable, Text } from "@/ui";
import { useMessageCardFrame } from "../chat/look";
import { trackCells } from "../missions/logic";
import { PlanSteps } from "../missions/PlanSteps";
import { useColors, useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";

/** The steps' room on the pinned card before they scroll: the conversation keeps most of the screen. */
const STEPS_MAX_HEIGHT = 240;

/**
 * The plan its CLI keeps (ADR 0215 §14), pinned over the session's conversation as an open mission's card is: whose
 * plan and how far (the mission's track), its steps under it. A tap folds it to its line. Nothing while there is none.
 */
export function CodePlanCard({ session }: { session: CodeSession }) {
  const { t } = useTranslation();
  const c = useColors();
  const dir = useDirectory();
  const frame = useMessageCardFrame();
  const [open, setOpen] = useState(true);
  const items = session.plan?.items ?? [];
  if (items.length === 0) return null;
  const agent = dir.agentById.get(session.agentId);
  const name = agent?.name ?? "";
  const color = agentLook(agent).color;
  const done = items.filter((i) => i.status === "done").length;
  return (
    <View style={[styles.card, frame.style]}>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={styles.head}
      >
        <Text variant="body" style={styles.bold}>
          {t("missions.plan.cap", { executor: name, context: agentGrammar(name).context })}
        </Text>
        <Text variant="small" tone="muted" style={styles.grow}>
          {t("missions.items", { done, count: items.length })}
        </Text>
        <Icon name={open ? "chev" : "right"} size={16} color={c.muted} />
      </Pressable>
      <View style={styles.track}>
        <PlanTrack color={color} items={trackCells(items)} />
      </View>
      {open ? (
        <ScrollView style={styles.steps}>
          <PlanSteps items={items} agentId={session.agentId} />
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 20, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingTop: 12 },
  bold: { fontWeight: "600" },
  grow: { flex: 1, minWidth: 0 },
  track: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 4 },
  steps: { maxHeight: STEPS_MAX_HEIGHT },
});
