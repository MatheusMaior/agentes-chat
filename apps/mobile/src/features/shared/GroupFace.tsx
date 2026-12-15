import { groupPortrait } from "@agenteschat/client/lib/group-conversations";
import { groupCell } from "@agenteschat/ui/agent/group";
import { avatarSkyTones } from "@agenteschat/ui/sky/avatar";
import { LinearGradient } from "expo-linear-gradient";
import { memo } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "@/ui";
import { useRowDirectory } from "../chat/row-data";
import { AgentPortrait, Face } from "./Face";
import { moreBadge, portraitBox } from "./group-face";
import { agentLook } from "./logic";

/**
 * A group's members in one tile (ADR 0159). Two share a sky. Three or four each have their own part of the mosaic.
 * Keep the count outside the clip and each agent's aura on its body (ADR 0084 §26).
 */
export const GroupFace = memo(function GroupFace({
  agentIds,
  personIds,
  count,
  size,
  working,
  header = false,
}: {
  agentIds: readonly string[];
  /** People other than the reader, after the agents. */
  personIds?: readonly string[];
  size: number;
  /** How many in all, when the ids hold only the first ones. */
  count?: number;
  working?: readonly string[] | undefined;
  /** The iPhone channel name covers the tile's bottom edge. */
  header?: boolean;
}) {
  const { colors: c, scheme } = useTheme();
  const dir = useRowDirectory();
  const { shown, badge: label } = groupPortrait(agentIds, personIds, count);
  const n = shown.length;
  const pair = n === 2;
  const badge = label ? moreBadge(size, label, header) : null;
  const dark = scheme === "dark";
  const members = shown.map((member) => {
    const look = member.type === "agent" ? agentLook(dir.anyAgent(member.id)) : null;
    return { member, look, tones: look ? avatarSkyTones(look.color, dark) : null };
  });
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
  return (
    <View style={box} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[box, corner, styles.clip, { backgroundColor: c.bg, top: -(badge?.lift ?? 0) }]}>
        {pair ? (
          <LinearGradient
            colors={[members[0]?.tones?.[0] ?? c.sunken, members[1]?.tones?.[1] ?? members[0]?.tones?.[1] ?? c.sunken]}
            start={{ x: 0, y: 0.3 }}
            end={{ x: 1, y: 0.7 }}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {members.map(({ member, look, tones }, i) => {
          const cell = groupCell(n, i, size);
          const body = look && portraitBox(cell.width, cell.height, pair, look.accessory);
          return (
            <View key={`${member.type}:${member.id}`} style={[styles.cell, cell, !pair && styles.clip]}>
              {!pair && tones ? <LinearGradient colors={tones} style={StyleSheet.absoluteFill} /> : null}
              {pair && i === 1 ? (
                <View
                  style={[styles.edge, { borderRadius: cell.width * 0.3 + 1, backgroundColor: tones?.[0] ?? c.sunken }]}
                />
              ) : null}
              {look && body ? (
                <View style={[styles.cell, { left: body.left, top: body.top }]}>
                  <AgentPortrait look={look} size={body.size} working={working?.includes(member.id) ?? false} />
                </View>
              ) : (
                <Face
                  who={member}
                  size={cell.width}
                  height={cell.height}
                  radius={n >= 3 ? 0 : undefined}
                  live={false}
                />
              )}
            </View>
          );
        })}
        {n >= 3 ? (
          <>
            <View style={[styles.vertical, { left: size / 2, backgroundColor: c.bg }]} />
            <View style={[styles.horizontal, { left: n === 3 ? size / 2 : 0, top: size / 2, backgroundColor: c.bg }]} />
          </>
        ) : null}
        <View style={[StyleSheet.absoluteFill, corner, styles.rim, { borderColor: c.line }]} />
      </View>
      {badge ? (
        <View
          style={[
            styles.center,
            styles.cell,
            {
              left: badge.left,
              top: badge.top,
              width: badge.width,
              height: badge.height,
              borderRadius: badge.height * 0.43,
              backgroundColor: c.bg,
              boxShadow: `0 0 0 1.5px ${c.bg}`,
            },
          ]}
        >
          {/* The tonal fill needs its own solid ground so the portraits never show through the count. */}
          <View style={[StyleSheet.absoluteFill, { backgroundColor: c.tonal, borderRadius: badge.height * 0.43 }]} />
          <Text
            variant="caption"
            tone="ink2"
            adjustsFontSizeToFit
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            style={[styles.count, { fontSize: badge.font, lineHeight: badge.height }]}
          >
            {label}
          </Text>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  clip: { overflow: "hidden" },
  cell: { position: "absolute" },
  edge: { position: "absolute", inset: -1 },
  vertical: { position: "absolute", top: 0, bottom: 0, width: StyleSheet.hairlineWidth },
  horizontal: { position: "absolute", right: 0, height: StyleSheet.hairlineWidth },
  rim: { borderWidth: StyleSheet.hairlineWidth },
  count: { fontWeight: "600", fontVariant: ["tabular-nums"], includeFontPadding: false },
});
