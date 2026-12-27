import type { Forwarded } from "@agenteschat/client/lib/forward";
import { type AgentColorName, mixHex } from "@agenteschat/ui/agent/engine";
import { StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "@/ui";
import { RADIUS } from "@/ui/radius";
import { SPACE } from "@/ui/rhythm";
import { Face } from "../shared/Face";
import { useColors } from "../shared/hooks";
import { ClippedMessage } from "./ClippedMessage";
import { WordsSurfaceContext } from "./look";
import { MessageText } from "./MessageText";
import { useRowDirectory } from "./row-data";
import { useRowEnv } from "./row-env";

/** Where the author's face and name stand in `forward.from`: first in some languages, last in others. */
const WHO = "<who/>";

/** Whose message was passed on: "Forwarded from", their face, their name and when they wrote it. */
export function ForwardedFrom({ forwarded: f, ink }: { forwarded: Forwarded; ink?: string | undefined }) {
  const { t, when } = useRowEnv();
  const c = useColors();
  const dir = useRowDirectory();
  const color = ink ? { color: ink } : undefined;
  const name = dir.nameOf(f.author) || f.authorName || t("mobile.chat.someone");
  const [before = "", after = ""] = t("forward.from").split(WHO);
  const time = f.createdAt ? when.time(f.createdAt) : "";
  const said = [`${before}${name}${after}`, time].filter(Boolean).join(", ");
  return (
    <View accessible accessibilityLabel={said} style={styles.from}>
      <Icon name="forward" size={14} color={ink ?? c.muted} />
      {before.trim() ? (
        <Text variant="caption" tone="muted" style={color}>
          {before.trim()}
        </Text>
      ) : null}
      <View style={styles.who}>
        {f.author.id ? <Face who={f.author} size={16} live={false} /> : null}
        <Text variant="caption" tone="ink2" style={[styles.name, color]}>
          {name}
        </Text>
      </View>
      {after.trim() ? (
        <Text variant="caption" tone="muted" style={color}>
          {after.trim()}
        </Text>
      ) : null}
      {time ? (
        <Text variant="caption" tone="muted" style={color}>
          {time}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A message passed on (ADR 0337), whole, on a plate of its own inside the message that brings it, under what its
 * sender said about it. `on`: the colour behind the plate, one step of which it is.
 */
export function ForwardedBlock({
  id,
  forwarded,
  on,
  ink,
  under,
  accent,
}: {
  /** The message that brings it: its words fold, and stay open, by an id of their own. */
  id: string;
  forwarded: Forwarded;
  on: string;
  /** The words' colour on my solid bubble. */
  ink?: string | undefined;
  /** Something stands over it in the message. */
  under: boolean;
  accent?: AgentColorName | undefined;
}) {
  const { scheme } = useTheme();
  const fill = mixHex(on, ink ?? (scheme === "dark" ? "#ffffff" : "#000000"), ink ? 0.14 : 0.06);
  return (
    <View style={[styles.block, under && styles.under, { backgroundColor: fill }]}>
      <ForwardedFrom forwarded={forwarded} ink={ink} />
      <WordsSurfaceContext.Provider value={fill}>
        <ClippedMessage id={`${id}-f`} behind={[fill]} ink={ink}>
          <MessageText
            body={forwarded.body}
            selectable={false}
            {...(accent ? { accent } : {})}
            {...(ink ? { ink } : {})}
          />
        </ClippedMessage>
      </WordsSurfaceContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create({
  from: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE[1] },
  who: { flexDirection: "row", alignItems: "center", gap: SPACE[1], flexShrink: 1 },
  name: { fontWeight: "600", flexShrink: 1 },
  block: {
    alignSelf: "stretch",
    gap: SPACE[1],
    paddingHorizontal: SPACE[3],
    paddingVertical: SPACE[2],
    borderRadius: RADIUS.md,
  },
  under: { marginTop: SPACE[2] },
});
