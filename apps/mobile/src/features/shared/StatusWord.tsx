import type { WorkTone } from "@agenteschat/client/lib/agent-work";
import { upperFirst } from "@agenteschat/client/lib/format";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import { LIST_PREVIEW, Text, useTheme, weights } from "@/ui";

/**
 * An agent's status in a list's second line (the web's `AgentWorkLine`): its word in bold, first letter up, then what
 * follows it (` · 22 min`, what it asks) in `restTone`, one line that ends in "…". Only what waits on you takes a colour
 * (amber); working, its face wears its aura in its own colours, so the word stays in the ink. No plate, so a row
 * never shows two badges (an agent's role beside its name is one).
 */
export function StatusWord({
  text,
  tone,
  rest,
  restTone = "faint",
}: {
  text: string;
  tone: WorkTone;
  rest?: string | null | undefined;
  restTone?: "faint" | "ink2";
}) {
  const { i18n } = useTranslation();
  const { colors: c } = useTheme();
  return (
    <Text variant="small" tone={restTone} numberOfLines={1} style={[LIST_PREVIEW, styles.shrink]}>
      <Text variant="small" style={[LIST_PREVIEW, styles.strong, { color: tone === "you" ? c.amberInk : c.ink2 }]}>
        {upperFirst(text, i18n.language)}
      </Text>
      {rest ? ` · ${rest}` : ""}
    </Text>
  );
}

const styles = StyleSheet.create({
  strong: { fontWeight: weights.semibold },
  shrink: { flexShrink: 1 },
});
