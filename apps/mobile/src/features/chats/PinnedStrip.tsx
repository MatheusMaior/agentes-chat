import { memo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { TAB_BADGE } from "@/lib/nav";
import { CHROME_MAX_SCALE, Count, LineIcon, PAGE_X, PressScale, SideScroll, Text, TextCap, weights } from "@/ui";
import type { RowAction } from "../channel-sectors/menus";
import { WaitMark } from "../chat/WaitMark";
import { AgentFace, Face } from "../shared/Face";
import { GroupFace } from "../shared/GroupFace";
import { useColors } from "../shared/hooks";
import { ChannelTile } from "../shared/parts";
import { OpensConversation } from "./ConversationRowView";
import { CollapsibleSection, type SectionHold } from "./HomeSection";
import type { ConversationRow } from "./logic";
import { faceMark, type RowFacts } from "./rowFacts";

/**
 * A face on the strip, the same for an agent, a person and a channel: larger than a row's (40), as the faces people
 * keep at hand are, but no heavier than the strip's names under them (at 60 the strip read as a row of big tiles).
 */
const FACE = 48;
/** Each one's column, the same for every face: room for a short name under it, and the next face peeks past the edge. */
const ITEM = 64;
const GAP = 8;
/**
 * The strip's start: the column centres its face, so this much in puts the first face's edge on the list's margin, in
 * line with the rows' faces under it. The faces keep to the left with the same room between them, however few.
 */
const SIDE = PAGE_X - (ITEM - FACE) / 2;
/** The marks before the name: the footnote's own height, so they read as part of its line. */
const MARK = 12;

/** One conversation on the strip, with what its row would say (`useRowFacts`) and whether its face moves. */
export interface PinnedItem {
  row: ConversationRow;
  facts: RowFacts;
  live: boolean;
}

export interface PinnedStripProps {
  items: readonly PinnedItem[];
  collapsed: boolean;
  onToggle: () => void;
  /** An agent with no conversation yet: starts one (stable). */
  onStart: (agentId: string) => void;
  /** The row's long press: its sheet, its actions for iOS's own menu, and what it does, for screen readers. */
  onHold: (row: ConversationRow) => void;
  holdActions: (row: ConversationRow) => RowAction[];
  holdLabel: string;
  /** Its header's hold: Conversas' menu for this part (hide it, arrange them). */
  sectionHold?: SectionHold;
}

/**
 * Favoritos, under Início's widgets: what the person keeps there (the web sidebar's Favoritos, ADR 0260), side by side
 * from the left, the first face in line with the rows' faces, on a strip that scrolls sideways once they pass the edge.
 * It has no title: the faces say what it is. Each is the app's own face for it, all of one size: an agent's living body (at work,
 * dozing while it waits for its offline computer, its presence on the corner), a person's photo, a channel's tile; its
 * name under it on one line, after the mark its row's second line would carry (a small square for what waits on you, a
 * clock for a wait elsewhere; at work its face wears its aura), and its unread count on the face's corner. A tap
 * opens the conversation as its row does (an agent with none yet starts one); the long press is the row's own (iOS's
 * menu under the conversation's preview, the sheet elsewhere), with Tirar do topo. Closed on this phone before, its
 * title stands in its place and opens it. Nothing pinned: no strip.
 */
export function PinnedStrip({
  items,
  collapsed,
  onToggle,
  onStart,
  onHold,
  holdActions,
  holdLabel,
  sectionHold,
}: PinnedStripProps) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  return (
    <CollapsibleSection
      title={t("mobile.chats.favorites")}
      roomy
      bare
      collapsed={collapsed}
      onToggle={onToggle}
      {...(sectionHold ? { hold: sectionHold } : {})}
    >
      {/* A fade at the edge where more pinned faces wait past it. A name grows only as far as its face's column. */}
      <TextCap max={CHROME_MAX_SCALE}>
        <SideScroll accessibilityLabel={t("mobile.chats.favorites")} contentContainerStyle={styles.strip}>
          {items.map((it) => (
            <PinnedFace
              key={it.row.key}
              row={it.row}
              facts={it.facts}
              live={it.live}
              onStart={onStart}
              onHold={onHold}
              holdActions={holdActions}
              holdLabel={holdLabel}
            />
          ))}
        </SideScroll>
      </TextCap>
    </CollapsibleSection>
  );
}

/**
 * One face of the strip. Memoized on plain values and stable handlers, as the rows are: it draws again only when its
 * own conversation or what it says changes. Opening it is plain navigation: the press shows, with no haptic.
 */
const PinnedFace = memo(function PinnedFace({
  row: r,
  facts,
  live,
  onStart,
  onHold,
  holdActions,
  holdLabel,
}: PinnedItem & Omit<PinnedStripProps, "items" | "collapsed" | "onToggle">) {
  const { t } = useTranslation();
  const c = useColors();
  const name = r.kind === "channel" ? r.name : r.kind === "dm" ? r.with.name : r.title;
  // At work, an agent's face wears its aura, as its row's does (a channel's agents each in its group's face).
  const face =
    r.kind === "dm" ? (
      r.with.type === "agent" ? (
        <AgentFace agentId={r.with.id} size={FACE} mode={facts.face} live={live} presence />
      ) : (
        <Face who={{ type: r.with.type, id: r.with.id }} size={FACE} live={false} presence />
      )
    ) : r.kind === "channel" && r.face ? (
      <GroupFace agentIds={r.face.agentIds} personIds={r.face.personIds} size={FACE} working={facts.working} />
    ) : (
      <ChannelTile size={FACE} />
    );
  const mark = faceMark(facts.line);
  const unread = r.unread > 0;
  const a11y = [
    name,
    facts.presence,
    facts.status,
    facts.label,
    unread ? t("mobile.chats.unreadLabel", { count: r.unread }) : null,
    facts.mention && r.kind === "channel" ? t("shell.unreadForYou", { count: facts.badge }) : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <OpensConversation
      row={r}
      label={a11y}
      // Only a pinned agent never talked to starts its conversation; the others open theirs.
      onStart={r.kind === "dm" && !r.channelId ? onStart : undefined}
      onHold={onHold}
      holdLabel={holdLabel}
      holdActions={holdActions}
    >
      {({ press, warm, hold }) => (
        <PressScale
          haptic={false}
          fill={false}
          onPress={press}
          onTouchStart={warm}
          {...hold}
          accessibilityRole="button"
          accessibilityLabel={a11y}
          style={styles.item}
          contentStyle={styles.itemIn}
        >
          <View>
            {face}
            {facts.badge > 0 ? (
              // Ringed in the page's color, as the presence badge is, so it stands apart from the face.
              <View style={[styles.badge, { backgroundColor: c.bg }]}>
                <Count
                  value={facts.badge}
                  max={99}
                  inverted
                  inRow
                  {...(facts.mention ? { fill: TAB_BADGE.background, color: TAB_BADGE.text } : {})}
                />
              </View>
            ) : null}
          </View>
          <View style={styles.name}>
            {mark === "wait" ? (
              <LineIcon variant="footnote" size={7} mark>
                <WaitMark size={7} still color={c.ink} />
              </LineIcon>
            ) : mark === "clock" ? (
              <LineIcon name="clock" size={MARK} color={c.faint} variant="footnote" />
            ) : null}
            <Text
              variant="footnote"
              tone={unread ? "ink" : "ink2"}
              numberOfLines={1}
              style={[styles.shrink, unread && styles.unread]}
            >
              {name}
            </Text>
          </View>
        </PressScale>
      )}
    </OpensConversation>
  );
});

const styles = StyleSheet.create({
  // Room above for a badge standing over a face's corner and for a face's aura (`workAuraWidth`: a 2.5-point line right
  // outside a 48-point face): a strip that scrolls clips what passes its top.
  strip: { paddingHorizontal: SIDE, gap: GAP, paddingTop: 11, paddingBottom: 4 },
  item: { width: ITEM },
  // The name far enough under the face that its aura stays above its letters.
  itemIn: { alignItems: "center", gap: 10, paddingVertical: 4 },
  badge: { position: "absolute", top: -6, right: -8, padding: 2, borderRadius: 999 },
  name: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" },
  shrink: { flexShrink: 1 },
  unread: { fontWeight: weights.semibold },
});
