import { usePrefetchConversation } from "@agenteschat/client";
import { upperFirst } from "@agenteschat/client/lib/format";
import { Link } from "expo-router";
import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Dimensions, Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { TAB_BADGE } from "@/lib/nav";
import { hydrateSavedChat } from "@/lib/snapshot";
import {
  Count,
  haptics,
  LIST_PREVIEW,
  LIST_TITLE_VARIANT,
  LineIcon,
  ListRow,
  POP_IN,
  ROOMY_ROW,
  Tag,
  TakesOver,
  Text,
  type TextTone,
  useChanges,
  useRowSize,
  useTheme,
  weights,
} from "@/ui";
import { router } from "@/ui/navigation";
import { withAlpha } from "@/ui/palette";
import type { RowAction } from "../channel-sectors/menus";
import { chatHref } from "../links/logic";
import { AgentFace, Face } from "../shared/Face";
import { GroupFace } from "../shared/GroupFace";
import { useColors, useOrgId } from "../shared/hooks";
import { ChannelTile, PickMark } from "../shared/parts";
import type { ConversationRow } from "./logic";
import { chatPress, openChatRow, startChatPush } from "./push";
import { lineWords, type RowFacts, type RowLine } from "./rowFacts";
import { chatOfRow, useChatOpener, useIsChosen } from "./split";
import { useOwnWords } from "./useOwnWords";

/** The open conversation's row beside the list (ADR 0212): the ink this faint over the page, in both themes. */
const CHOSEN_TINT = 0.08;
/**
 * How tall the conversation shows in the iPhone's press preview: its last messages, over its actions. As tall as the
 * screen, which is what the system asks for by itself, a short one stood at the foot of an empty plate.
 */
const PEEK_H = 440;

export interface ConversationItemProps {
  /** A row of a list of conversations (`ROOMY_ROW`); else its page's, among other kinds of results. */
  roomy?: boolean;
  row: ConversationRow;
  /** What it says, worked out once per screen (`useRowFacts`). */
  facts: RowFacts;
  /** A hairline above (every row but the first). */
  divider?: boolean;
  /** Its agent's face moves (the first rows only); further down it holds still. An aura turns on every row. */
  live?: boolean;
  /** A row on the home: its menu (Fixar no topo, or Tirar do topo, a channel's Mover para), given the row. */
  onHold?: (row: ConversationRow) => void;
  /** What the long press does, for screen readers. */
  holdLabel?: string;
  /** An agent with no conversation yet (`channelId: ""`): opens one with it, given the agent (stable, memoized row). */
  onStart?: (agentId: string) => void;
  /** In the time's place: the right hand's label (ADR 0137). */
  meta?: string;
  /** Not opened yet on this phone: the dot. */
  fresh?: boolean;
  /** Told when the row opens its conversation. */
  onOpen?: () => void;
  /** The long press's actions for iOS's own menu under the preview (`onHold`'s sheet elsewhere). */
  holdActions?: (row: ConversationRow) => RowAction[];
  /** A small pin at its end: one of Favoritos leading Recentes while their strip is hidden. */
  pinned?: boolean;
  /** "Selecionar": a press picks the row instead of opening it, its end says whether it is picked. */
  onPick?: (row: ConversationRow) => void;
  picked?: boolean;
}

/**
 * One conversation in the list, in the shared `ListRow`: the agent's living body (moving while it works), a person's
 * face, or who is in a channel; the name and the time; then one line that says one thing, cut where it runs out: the
 * conversation has the rest, and the list stays one row per conversation. That line is the last message ("Nome: …"),
 * or what matters more (`facts`): something there waits on you ("**Tito espera seu ok:** fazer o merge do PR #131"),
 * its agent waits for its offline computer (dozing, "Esperando o MacBook Air"), or what it is doing, its face in its
 * aura; or what is only on this phone (`useOwnWords`): the words left in its field ("**Rascunho:** …"), my message that
 * waits for the connection. The list has no colour of its own (ADR 0084 §40): quiet until read, in the ink when it is
 * new or waits on you, and red only on a count that called on you by name.
 *
 * In a list of conversations (`roomy`) the row holds the name and the time alone on its first line: an agent's role is
 * on its profile, and read aloud here; elsewhere it is a tag beside the name. Threads and missions add a faint line
 * with what and where ("Missão · #canal"): a mission shows its agent, its state and items ("Esperando você · 4 de 9
 * itens"); a thread shows the face and the line of its last reply, its worker's face while it works. `live`: the
 * agent's face moves (the first rows only; an aura always turns). A DM's face carries the presence badge (ADR 0084; no
 * status emoji in the list). Drawn from plain values the screen worked out once (`facts`): memoized, it draws again
 * only when its row or its words change.
 */
export const ConversationItem = memo(function ConversationItem({
  row: r,
  facts: read,
  roomy: asked,
  divider = false,
  live = false,
  onHold,
  holdLabel,
  onStart,
  meta,
  fresh = false,
  onOpen,
  holdActions,
  pinned = false,
  onPick,
  picked = false,
}: ConversationItemProps) {
  const { t } = useTranslation();
  const c = useColors();
  const size = useRowSize(asked);
  const { avatar } = size;
  const roomy = size === ROOMY_ROW;
  // Beside the list (ADR 0212) the open conversation's row stays lit, and a press opens it there: nothing is pushed.
  // Conversas and Threads each light their own (the opener's split).
  const opener = useChatOpener();
  const chosen = useIsChosen(opener, chatOfRow(r));
  const facts = useOwnWords(r, read);
  const agentDm = r.kind === "dm" && r.with.type === "agent";
  // An agent's role (its Função, "Ops") beside its name as a tag, as the web's lists show it: read once for the list
  // with the row's other facts, never by the row itself. The row's one badge: its status under it is words.
  const role = facts.role;
  // At work, an agent's face wears its aura (`AgentFace` in "run", the web's lists' too), the one sign of work on a row
  // (ADR 0084 §26): a DM's and a mission's agent, a thread's worker in its last reply's place, a channel's agents in
  // its group's face, each its own.
  const worker = r.kind === "thread" ? (facts.working[0] ?? null) : null;
  const leading =
    r.kind === "dm" ? (
      agentDm ? (
        <AgentFace agentId={r.with.id} size={avatar} mode={facts.face} live={live} presence />
      ) : (
        <Face who={{ type: r.with.type, id: r.with.id }} size={avatar} live={false} presence />
      )
    ) : r.kind === "mission" && r.mission ? (
      <AgentFace agentId={r.mission.agentId} size={avatar} mode={facts.face} live={live} />
    ) : worker ? (
      <AgentFace agentId={worker} size={avatar} mode="run" live={live} />
    ) : r.kind === "thread" || r.kind === "mission" ? (
      <Face who={r.face} size={avatar} live={live} />
    ) : r.kind === "channel" && r.face ? (
      // Who is in it, agents first, in place of a # (ADR 0159, amendment of 2026-11-29).
      <GroupFace agentIds={r.face.agentIds} personIds={r.face.personIds} size={avatar} working={facts.working} />
    ) : (
      <ChannelTile size={avatar} />
    );
  // A thread on a GIF or a sticker has no words of its own to title it (ADR 0091).
  const name = r.kind === "channel" ? r.name : r.kind === "dm" ? r.with.name : r.title || t("mobile.chat.thread");
  const muted = r.kind === "channel" && r.muted === true;
  const { badge, mention } = facts;
  const counted = useChanges(badge > 0);
  const a11y = [
    name,
    role,
    muted ? t("mobile.chats.mutedMark") : null,
    pinned ? t("sidebarFavorites.marked") : null,
    meta ?? null,
    facts.presence,
    facts.status,
    facts.place,
    facts.label,
    facts.time,
    r.unread > 0 ? t("mobile.chats.unreadLabel", { count: r.unread }) : null,
    mention && r.kind === "channel" ? t("shell.unreadForYou", { count: badge }) : null,
    r.kind === "mission" && badge > 0
      ? t("mobile.tabs.withCount", { label: t("mobile.home.waiting"), count: badge })
      : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <OpensConversation
      row={r}
      label={a11y}
      picking={Boolean(onPick)}
      onStart={onStart}
      onOpen={onOpen}
      onHold={onHold}
      holdLabel={holdLabel ?? name}
      holdActions={holdActions}
    >
      {({ press, warm, hold }) => (
        <ListRow
          onPress={press}
          onTouchStart={warm}
          {...chatPress}
          {...hold}
          accessibilityRole="button"
          accessibilityLabel={a11y}
          divider={divider}
          unread={r.unread > 0}
          opens={!opener}
          {...(chosen ? { background: withAlpha(c.ink, CHOSEN_TINT), accessibilityState: { selected: true } } : {})}
          {...(onPick
            ? {
                onPress: () => onPick(r),
                opens: false,
                background: undefined,
                accessibilityRole: "checkbox" as const,
                accessibilityState: { checked: picked },
              }
            : {})}
          roomy={roomy}
          leading={leading}
          title={name}
          {...(muted ? { titleAside: <MutedMark /> } : role && !roomy ? { titleAside: <Tag label={role} /> } : {})}
          time={meta ?? facts.time}
          pinned={pinned}
          dot={fresh && badge === 0}
          over={
            // A closed thread isn't marked here: it goes to the end of its list, and screen readers hear it.
            facts.place ? (
              <Text variant="footnote" tone="faint" numberOfLines={1}>
                {facts.place}
              </Text>
            ) : null
          }
          sub={(lines) => <SecondLine line={facts.line} fresh={r.unread > 0} lines={lines} />}
          trailing={
            onPick ? (
              <PickMark on={picked} />
            ) : badge > 0 ? (
              <RowCount value={badge} mention={mention} pops={counted > 0} />
            ) : null
          }
        />
      )}
    </OpensConversation>
  );
});

/** After a channel's name: I muted it. Drawn on the name's own line, read aloud by the name's row (`a11y`). */
function MutedMark() {
  const c = useColors();
  return (
    <View style={styles.muted}>
      <LineIcon name="mute" size={15} color={c.faint} variant={LIST_TITLE_VARIANT} />
    </View>
  );
}

/** The number at a row's end. One that shows up on a row already in the list pops in (`pops`); a list opening has it. */
function RowCount({ value, mention, pops }: { value: number; mention: boolean; pops: boolean }) {
  const { reducedMotion } = useTheme();
  const count = (
    <Count
      value={value}
      max={99}
      inverted
      inRow
      {...(mention ? { fill: TAB_BADGE.background, color: TAB_BADGE.text } : {})}
    />
  );
  return pops && !reducedMotion ? <Animated.View entering={POP_IN}>{count}</Animated.View> : count;
}

/** The second line, whose new words fade in where the old ones stood (what only ticks, as how long, just changes). */
function SecondLine({ line, fresh, lines }: { line: RowLine; fresh: boolean; lines: number }) {
  const changes = useChanges(lineWords(line));
  const words = <LineWords line={line} fresh={fresh} lines={lines} />;
  return changes === 0 ? words : <TakesOver key={changes}>{words}</TakesOver>;
}

/** What the second line says, in one tone: quiet, or in the ink when it is new or waits on you. */
function LineWords({ line: l, fresh, lines }: { line: RowLine; fresh: boolean; lines: number }) {
  const { i18n } = useTranslation();
  const c = useColors();
  const say = (tone: TextTone, words: ReactNode) => (
    <Text variant="small" tone={tone} numberOfLines={lines} style={[LIST_PREVIEW, styles.shrink]}>
      {words}
    </Text>
  );
  switch (l.kind) {
    case "draft":
      return say(
        "muted",
        <>
          <Text variant="small" tone="ink" style={[LIST_PREVIEW, styles.lead]}>
            {l.lead}
          </Text>
          {` ${l.text}`}
        </>,
      );
    case "wait":
      return say(
        "ink",
        <>
          <Text variant="small" tone="ink" style={[LIST_PREVIEW, styles.lead]}>
            {l.lead}
          </Text>
          {` ${l.text}`}
        </>,
      );
    case "state": {
      // It starts the line: its first letter up, as every status word that does ("Waiting for you").
      const word = (
        <Text
          variant="small"
          tone={l.tone === "quiet" ? "muted" : "ink"}
          style={[LIST_PREVIEW, l.tone === "you" ? styles.lead : null]}
        >
          {upperFirst(l.word, i18n.language)}
        </Text>
      );
      return (
        <View style={styles.marked}>
          {l.clock ? <LineIcon name="clock" size={15} color={c.faint} variant="small" text={LIST_PREVIEW} /> : null}
          {say(
            "muted",
            <>
              {word}
              {l.rest}
            </>,
          )}
        </View>
      );
    }
    case "away":
    case "unsent":
    case "call":
      return (
        <View style={styles.marked}>
          <LineIcon
            name={l.kind === "call" ? "call" : "clock"}
            size={15}
            color={l.kind === "call" ? c.ok : c.faint}
            variant="small"
            text={LIST_PREVIEW}
          />
          {say(fresh ? "ink" : "muted", l.text)}
        </View>
      );
    case "doing":
      return say("ink", l.text);
    default:
      return say(fresh ? "ink" : "muted", l.lead ? `${l.lead}: ${l.text}` : l.text);
  }
}

/** A long press for screen readers and away from iOS: the row's menu (`onHold`'s sheet). */
export interface HoldProps {
  onLongPress?: () => void;
  delayLongPress?: number;
  accessibilityActions?: { name: string; label: string }[];
  onAccessibilityAction?: (e: { nativeEvent: { actionName: string } }) => void;
}

/**
 * How a conversation opens from a list, for its row and for its face on Conversas' pinned strip: a tap opens it (an
 * agent with no conversation yet starts one, `onStart`), and the finger landing on it already asks for what its screen
 * shows first (`warm`, `prefetchConversation`: its messages, or a thread's replies, and the threads' links and agents'
 * questions its rows wait for), so they are on their way, or here, by the time its screen slides in. On touch-down, not
 * after the press delay, which left the read only a few milliseconds ahead of the screen; a finger that only starts a
 * scroll asks for one conversation once, and what is fresh isn't read again. iOS's own long press shows the
 * conversation itself in the system preview (tapping it opens it), with the row's actions (Pin to the top, a channel's
 * Move to) in the system menu under it; an agent with no conversation yet peeks at its profile instead, with Talk
 * first, while a tap still starts the conversation. Elsewhere the long press is `onHold`'s sheet (`hold`).
 */
export function OpensConversation({
  row: r,
  label,
  picking = false,
  onStart,
  onOpen,
  onHold,
  holdLabel,
  holdActions,
  children,
}: {
  row: ConversationRow;
  label: string;
  picking?: boolean;
  onStart?: ((agentId: string) => void) | undefined;
  onOpen?: (() => void) | undefined;
  onHold?: ((row: ConversationRow) => void) | undefined;
  /** What the long press does, for screen readers. */
  holdLabel: string;
  holdActions?: ((row: ConversationRow) => RowAction[]) | undefined;
  children: (how: { press: () => void; warm: () => void; hold: HoldProps }) => ReactNode;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const opener = useChatOpener();
  const starts = Boolean(onStart && r.kind === "dm");
  const href = r.channelId
    ? chatHref(r.channelId, r.kind === "thread" || r.kind === "mission" ? r.threadId : null)
    : null;
  const open = () => {
    if (r.channelId) hydrateSavedChat(orgId, r.channelId);
    onOpen?.();
    if (onStart && r.kind === "dm") onStart(r.with.id);
    else if (opener && r.channelId) {
      const chat = chatOfRow(r);
      if (chat) opener.open(chat);
    } else if (href) {
      // Android opens here. On iOS the native preview below owns this tap and its fallback link.
      if (Platform.OS === "android" && (r.kind === "dm" || r.kind === "channel"))
        return openChatRow(r.channelId, () => router.push(href));
      startChatPush(r.channelId);
      router.push(href);
    }
  };
  const prefetch = usePrefetchConversation(orgId);
  const warm = () => {
    if (r.channelId) hydrateSavedChat(orgId, r.channelId);
    if (r.channelId) prefetch(r.channelId, r.kind === "thread" || r.kind === "mission" ? r.threadId : null);
  };
  const peekHref = starts && r.kind === "dm" ? (`/agent/${r.with.id}` as const) : href;
  // Beside the list (ADR 0212) the conversation opens next to it: no preview to peek at, the long press is the menu.
  const peeks = Platform.OS === "ios" && peekHref !== null && !opener;
  // The menu is felt as the hold takes, as the system's own long press is (iOS's preview gives its own).
  const hold: HoldProps =
    onHold && !peeks
      ? {
          onLongPress: () => {
            haptics.medium();
            onHold(r);
          },
          delayLongPress: 380,
          accessibilityActions: [{ name: "menu", label: holdLabel }],
          onAccessibilityAction: (e) => {
            if (e.nativeEvent.actionName === "menu") onHold(r);
          },
        }
      : {};
  const item = (press: () => void) => children({ press, warm, hold });
  if (!peeks || !peekHref || picking) return item(open);
  const actions = holdActions?.(r) ?? [];
  // The native preview swallows the trigger in the iOS accessibility tree. Make its whole row a single
  // button, with the same name and actions. A thread picker keeps its own checkbox and never previews.
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      onAccessibilityTap={open}
      accessibilityActions={actions.map(({ key, label }) => ({ name: key, label }))}
      onAccessibilityAction={(e) => actions.find((a) => a.key === e.nativeEvent.actionName)?.run()}
    >
      <Link href={peekHref} asChild>
        <Link.Trigger>
          {/* A conversation that starts keeps its own press; the link only serves its preview. */}
          <RowTrigger
            row={item}
            onOpen={onOpen}
            own={starts ? open : undefined}
            orgId={orgId}
            channelId={r.channelId}
            direct={r.kind === "dm" || r.kind === "channel"}
          />
        </Link.Trigger>
        <Link.Preview {...(starts ? {} : { style: { width: Dimensions.get("window").width, height: PEEK_H } })} />
        {starts || actions.length > 0 ? (
          <Link.Menu>
            {starts ? (
              <Link.MenuAction icon="bubble.left" onPress={open}>
                {t("mobile.agent.talk")}
              </Link.MenuAction>
            ) : null}
            {actions.map((a) => (
              <Link.MenuAction key={a.key} icon={a.symbol} destructive={a.danger} onPress={a.run}>
                {a.label}
              </Link.MenuAction>
            ))}
          </Link.Menu>
        ) : null}
      </Link>
    </View>
  );
}

/**
 * What sits under the link's trigger: the link's press opens the conversation, after the row's own `onOpen`; `own`
 * replaces it (a conversation that starts, whose link is only its preview).
 */
function RowTrigger({
  row,
  orgId,
  channelId,
  direct,
  onOpen,
  own,
  onPress,
}: {
  row: (press: () => void) => ReactNode;
  orgId: string;
  channelId: string;
  direct: boolean;
  onOpen?: (() => void) | undefined;
  own?: (() => void) | undefined;
  onPress?: () => void;
}) {
  return row(
    own ??
      (() => {
        hydrateSavedChat(orgId, channelId);
        onOpen?.();
        if (!onPress) return;
        if (direct) return openChatRow(channelId, onPress);
        startChatPush(channelId);
        onPress();
      }),
  );
}

const styles = StyleSheet.create({
  // The line of the name aligns its parts by their words; a mark has none, so it stands at that line's top.
  muted: { alignSelf: "flex-start" },
  shrink: { flexShrink: 1 },
  // The mark is as tall as a line of the words and stays on their first.
  marked: { flexDirection: "row", alignItems: "flex-start", gap: 4, minWidth: 0 },
  lead: { fontWeight: weights.semibold },
});
