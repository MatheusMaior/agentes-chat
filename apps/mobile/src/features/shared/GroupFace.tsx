import { groupPortrait } from "@agenteschat/client/lib/group-conversations";
import { groupAir, groupBlocks } from "@agenteschat/ui/agent/group";
import { memo, useMemo } from "react";
import { PixelRatio, Platform, StyleSheet, View } from "react-native";
import { AgentBlock } from "@/agent/AgentBlock";
import { BlockAuras, type WorkingBlock } from "@/agent/AuraFace";
import { Icon, useTheme } from "@/ui";
import { useRowDirectory } from "../chat/row-data";
import { Face } from "./Face";
import { agentLook } from "./logic";

/**
 * Who is in a group, in one tile (ADR 0159, amendment of 2026-12-22): its first four members, each filling a block of a
 * rounded square with air between them. An agent is its block, its own colour with its eyes on it, and a person's photo
 * fills theirs. Whoever works there wears their own aura round their block (ADR 0084 §26). How many more there are is
 * for the members' screen to say, never a count over the faces.
 */
export const GroupFace = memo(function GroupFace({
  agentIds,
  personIds,
  size,
  working,
}: {
  agentIds: readonly string[];
  /** People other than the reader, after the agents. */
  personIds?: readonly string[];
  size: number;
  working?: readonly string[] | undefined;
}) {
  const { colors: c } = useTheme();
  const dir = useRowDirectory();
  const { shown } = groupPortrait(agentIds, personIds);
  const n = shown.length;
  const px = PixelRatio.get();
  const blocks = useMemo(() => groupBlocks(n, size, px), [n, size, px]);
  const box = { width: size, height: size };
  const corner = { borderRadius: size * 0.3 };
  if (!n)
    return (
      <View
        style={[styles.center, box, corner, { backgroundColor: Platform.OS === "android" ? c.tonal : c.sunken }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Icon name="members" size={Math.round(size * 0.4)} color={c.faint} />
      </View>
    );
  const busy: WorkingBlock[] = [];
  const faces = shown.map((member, i) => {
    const block = blocks[i];
    if (!block) return null;
    const look = member.type === "agent" ? agentLook(dir.anyAgent(member.id)) : null;
    if (look && working?.includes(member.id)) busy.push({ color: look.color, block });
    return (
      <View key={`${member.type}:${member.id}`} style={[styles.block, { left: block.left, top: block.top }]}>
        {look ? (
          <AgentBlock color={look.color} eyes={look.eyes} block={block} />
        ) : (
          <Face
            who={member}
            size={block.width}
            // Alone, a person's own tile.
            {...(n > 1 ? { height: block.height, radius: Math.min(...block.corners) } : {})}
            live={false}
          />
        )}
      </View>
    );
  });
  return (
    <View style={box} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {busy.length > 0 ? <BlockAuras size={size} air={groupAir(size, px)} blocks={busy} /> : null}
      {/* An agent's block is drawn with its corners. A photo has one radius for all four, so the tile cuts its own. */}
      <View style={[box, shown.some((m) => m.type === "person") && [corner, styles.clip]]}>{faces}</View>
    </View>
  );
});

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  clip: { overflow: "hidden" },
  block: { position: "absolute" },
});
