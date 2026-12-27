import {
  type AgentAction,
  type Message,
  useAgentActions,
  useApi,
  useAskUndo,
  useCardProposalRows,
  useSetChatPrefs,
} from "@agenteschat/client";
import {
  hookToCopy,
  isScheduled,
  type ReceiptRow,
  receiptLines,
  receiptPieces,
  receiptRows,
  receiptUnder,
  unaskedPeople,
} from "@agenteschat/client/lib/actions";
import { managesAgent, managesRoutinesOf } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { setFor } from "@agenteschat/client/lib/format";
import { receiptProposalId } from "@agenteschat/client/lib/shown-receipts";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type GestureResponderEvent, Platform, StyleSheet, View } from "react-native";
import Animated, { FadeIn, LayoutAnimationConfig } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { Disclosure, GroupedFooter, LineIcon, Pressable, RowAction, Text, useReducedMotion, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { CHAT_CARD_EDGES } from "@/ui/rhythm";
import { ChangeInChat } from "../agents/InstructionProposalCard";
import { agoOf } from "../agents/logic";
import { agoText } from "../agents/work";
import { useColors, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { ActionList, copyText, tapHaptic } from "../shared/parts";
import { useSheetIfAny } from "../shared/SheetHost";
import { groupStart, receiptIcon, receiptLayout, targetHref } from "./actions";
import { DOUBLE_TAP_MS } from "./logic";
import { useCardTop, useMessageCardFrame } from "./look";
import { useRowDirectory, useRowMeId } from "./row-data";

/**
 * What the agent changed with this reply (ADR 0037 round 2), on the card of the reply's tools (a hairline, the cut
 * corner): one change is a row (A); two or more are a group with "N mudanças · há X" and a row each, those of one kind
 * said once ("Criei as tarefas #58, #59 e #60") (B). Every row and every line under it wraps whole, on a card as wide
 * as its words. The bold part of a sentence opens the thing itself, where it is fixed or removed; a tap on the rest of
 * its words lists each change whole in a sheet. One undone elsewhere stays as history: struck through, with
 * "Desfeito por …". A change of an agent's setup the person may read (`agent.settings_changed`, its proposal behind it)
 * is the agent's change bubble instead, the one way it reads wherever it shows (ADR 0092, amendment of 2026-12-08), as
 * on the web: who may not read that change keeps its row, its sentence alone.
 */
export function Receipts(props: ReceiptsProps) {
  const orgId = useOrgId();
  const ids = props.list.flatMap((a) => receiptProposalId(a) ?? []);
  const { rows: changes, settled } = useCardProposalRows(orgId, ids);
  const drawn = new Set(changes.map((p) => p.id));
  // Neither, until the server answers whose change it is: a row turning into a bubble would move the conversation.
  const list = props.list.filter((a) => {
    const id = receiptProposalId(a);
    return !id || (settled && !drawn.has(id));
  });
  return (
    <>
      {list.length > 0 ? <ReceiptsCard {...props} list={list} /> : null}
      {changes.length > 0 ? <ChangeInChat rows={changes} /> : null}
    </>
  );
}

interface ReceiptsProps {
  message: Message;
  list: readonly AgentAction[];
  /** The message's own: a double tap reacts and a long press opens its menu, on a receipt as on its words. */
  onTap?: (e: GestureResponderEvent) => void;
  onLongPress?: () => void;
}

function ReceiptsCard({ message: m, list, onTap, onLongPress }: ReceiptsProps) {
  const { t } = useTranslation();
  const c = useColors();
  const card = useMessageCardFrame();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const sheet = useSheetIfAny();
  const layout = receiptLayout(list);
  // A card under the message's words: the body's card gap above it, as every card in a message.
  const cardTop = useCardTop();
  if (layout === "none") return null;
  const rows = receiptRows(list, t, meId ?? undefined);
  const title = t("agentActions.group", { name: dir.nameOf(m.author) });
  const undoneName = (a: AgentAction) =>
    a.undoneByUserId && a.undoneByUserId === meId
      ? t("agentActions.you")
      : dir.nameOf({ type: "user", id: a.undoneByUserId }) || t("mobile.chat.someone");
  const row = (r: ReceiptRow, size: "one" | "item") => {
    const a = r.actions[0] as AgentAction;
    const lines = receiptUnder(r, t, a.undoneAt ? undoneName(a) : null);
    const under = [lines.own, lines.undone].filter((line): line is string => line !== null);
    const whole = sheet
      ? () => {
          tapHaptic();
          sheet.open(<ChangesSheet row={r} channelId={m.channelId} title={title} under={under} close={sheet.close} />);
        }
      : undefined;
    return (
      <View style={styles.fit}>
        <Sentence
          row={r}
          channelId={m.channelId}
          struck={Boolean(a.undoneAt)}
          size={size}
          whole={whole}
          onTap={onTap}
          onLongPress={onLongPress}
        />
        {lines.files ? <UnderLine text={lines.files} /> : null}
        {lines.own ? <UnderLine text={lines.own} /> : null}
        {lines.undone ? <UndoneLine text={lines.undone} /> : r.refs ? null : <CopyHook action={a} />}
        {r.refs ? null : <UnaskedActions action={a} message={m} />}
        {!r.refs && isScheduled(a) && !a.undoneAt ? <UndoScheduled action={a} channelId={m.channelId} /> : null}
      </View>
    );
  };
  const start = groupStart(list);
  // In a conversation of bubbles, a bubble of the message it came with (its fill, joined to it); else the card.
  const frame = [styles.card, card.style];
  const inset = { paddingHorizontal: CHAT_CARD_EDGES[card.bubble ? "bubbles" : "lines"].x };
  // What changes while it shows (undone from somewhere else) fades in; what is there when it mounts just shows.
  return (
    <View style={cardTop}>
      {card.face}
      <LayoutAnimationConfig skipEntering>
        {layout === "one" ? (
          <View style={[styles.one, inset, frame]}>
            <LineIcon name={receiptIcon((list[0] as AgentAction).kind)} size={15} color={c.muted} variant="small" />
            {row(rows[0] as ReceiptRow, "one")}
          </View>
        ) : (
          <View style={[styles.group, frame]}>
            <View style={[styles.hd, inset]}>
              <Text variant="small" tone="muted" style={styles.fit}>
                <Text variant="small" tone="ink" style={styles.bold}>
                  {t("agentActions.changes", { count: list.length })}
                </Text>
                {start ? ` · ${agoText(t, agoOf(start))}` : ""}
              </Text>
            </View>
            {rows.map((r) => (
              <View key={r.actions[0]?.id} style={[styles.it, inset, { borderTopColor: c.line2 }]}>
                <LineIcon
                  name={receiptIcon((r.actions[0] as AgentAction).kind)}
                  size={13}
                  color={c.muted}
                  variant="footnote"
                />
                {row(r, "item")}
              </View>
            ))}
          </View>
        )}
      </LayoutAnimationConfig>
    </View>
  );
}

/**
 * The sentence, whole ("Criei a tarefa **#23** · …"): its bold parts open their own thing when the phone has its
 * screen ("Criei as tarefas **#58**, **#59**"), as do a memory's words; a tap on the rest of its words lists each change
 * whole (`whole`), once the message's double tap can no longer be what it was.
 */
function Sentence({
  row,
  channelId,
  struck,
  size,
  whole,
  onTap,
  onLongPress,
}: {
  row: ReceiptRow;
  channelId: string;
  struck: boolean;
  size: "one" | "item";
  whole?: () => void;
  onTap?: (e: GestureResponderEvent) => void;
  onLongPress?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const meId = useRowMeId();
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (waiting.current) clearTimeout(waiting.current);
    },
    [],
  );
  const press = (e: GestureResponderEvent) => {
    onTap?.(e);
    if (!whole) return;
    // A second tap in the window is the message's double tap: no list.
    if (waiting.current) {
      clearTimeout(waiting.current);
      waiting.current = null;
      return;
    }
    if (!onTap) return whole();
    waiting.current = setTimeout(() => {
      waiting.current = null;
      whole();
    }, DOUBLE_TAP_MS);
  };
  const variant = size === "one" ? "small" : "footnote";
  return (
    <Text
      variant={variant}
      tone={struck ? "faint" : "ink2"}
      style={struck && styles.struck}
      onPress={whole || onTap ? press : undefined}
      onLongPress={onLongPress}
      accessibilityRole={whole ? "button" : undefined}
      suppressHighlighting
    >
      {receiptPieces(row, t, meId ?? undefined, { when: (iso) => setFor(t, i18n.language, iso) }).map((p, i) => {
        if (!p.bold && !p.opens) return p.text;
        const href = p.opens ? targetHref(p.opens.target, channelId) : null;
        return (
          <Text
            key={String(i)}
            variant={variant}
            tone={struck ? "faint" : p.bold ? "ink" : "ink2"}
            style={p.bold && styles.bold}
            onPress={href ? () => router.push(href) : undefined}
            // A nested Text with a press of its own takes the touch: one that opens nothing leaves it to the sentence.
            onLongPress={href ? onLongPress : undefined}
            accessibilityRole={href ? "link" : undefined}
            suppressHighlighting
          >
            {p.text}
          </Text>
        );
      })}
    </Text>
  );
}

/**
 * A row's changes whole, one a line, each opening its own thing where the phone has it (no tip on a phone): the
 * sheets' own list (`ActionList`), its words wrapping whole, the row's own lines under it as the list's footer.
 */
function ChangesSheet({
  row,
  channelId,
  title,
  under,
  close,
}: {
  row: ReceiptRow;
  channelId: string;
  title: string;
  /** The row's own lines, whole here: what a routine does on its own, who undid it. */
  under: string[];
  close: (then?: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const meId = useRowMeId();
  return (
    <>
      <SheetTitle title={title} />
      <ActionList
        items={receiptLines(row, t, meId ?? undefined, { when: (iso) => setFor(t, i18n.language, iso) }).map((l) => {
          const href = targetHref(l.action.target, channelId);
          return {
            key: l.action.id,
            icon: receiptIcon(l.action.kind),
            label: l.text,
            ...(l.files ? { hint: l.files } : {}),
            // A change that opens its own thing says so with the chevron on iOS (Android's rows open with no mark, so
            // no room is kept for one); one with nowhere to go is only read.
            ...(href
              ? {
                  ...(Platform.OS === "ios" ? { trailing: <Disclosure /> } : {}),
                  onPress: () => close(() => router.push(href)),
                }
              : {}),
          };
        })}
      />
      {under.map((line) => (
        <GroupedFooter key={line}>{line}</GroupedFooter>
      ))}
    </>
  );
}

/**
 * A webhook routine the agent just made: its address, kept out of the message text, copied from here by who may
 * manage the routine (the person who asked, who sets up that agent's routines; the server checks again).
 */
function CopyHook({ action: a }: { action: AgentAction }) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const meId = useRowMeId();
  const manages = managesRoutinesOf(useRowDirectory().agentById.get(a.agentId));
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const routineId = hookToCopy(a, { userId: meId, managesRoutines: manages });
  if (!routineId) return null;
  const copy = async () => {
    tapHaptic();
    setBusy(true);
    try {
      const hook = await api.routines.hook(orgId, routineId);
      // The copy's word is copyText's to say (Android 13 and later say it themselves); a refusal is said everywhere.
      const ok = await copyText(hook.url, {
        sensitive: true,
        confirm: () => toast({ title: t("routines.webhookCopied"), icon: "check" }),
      });
      if (!ok) toast({ title: t("agentActions.errors.generic"), icon: "x" });
    } catch {
      toast({ title: t("agentActions.errors.generic"), icon: "x" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Pressable
      onPress={() => void copy()}
      disabled={busy}
      accessibilityRole="button"
      hitSlop={12}
      style={({ pressed }) => [styles.copyHook, pressed && styles.pressed]}
    >
      <Text variant="footnote" tone="ink" style={styles.bold}>
        {t("agentActions.copyWebhook")}
      </Text>
    </Pressable>
  );
}

/**
 * An approval the agent's own rules send to the people who set it to never ask, done at once (`approval.unasked`):
 * for them, Undo (a reply asking the agent to put it back) and "Ask me next time" (such approvals come as a card).
 */
function UnaskedActions({ action: a, message }: { action: AgentAction; message: Message }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const meId = useRowMeId();
  const toast = useToast();
  const undo = useAskUndo(orgId);
  const prefs = useSetChatPrefs(orgId);
  if (!meId || !org || !unaskedPeople(a).includes(meId)) return null;
  const cards = org.chatPrefs?.approvalCards === true;
  const failed = (error: unknown) => toast({ title: errorText(t, error), icon: "x" });
  const summary = typeof a.params.summary === "string" ? a.params.summary : (a.target.title ?? "");
  return (
    <>
      {undo.isSuccess ? <UnderLine text={t("agentActions.approval.undoSent")} /> : null}
      {cards ? <UnderLine text={t("agentActions.approval.askNextOn")} /> : null}
      <View style={styles.acts}>
        {undo.isSuccess ? null : (
          <RowAction
            label={t("agentActions.approval.undo")}
            disabled={undo.isPending}
            onPress={() =>
              undo.mutate({ message, body: t("agentActions.approval.undoMessage", { summary }) }, { onError: failed })
            }
          />
        )}
        <RowAction
          label={t(cards ? "agentActions.approval.dontAsk" : "agentActions.approval.askNext")}
          disabled={prefs.isPending}
          onPress={() => prefs.mutate({ approvalCards: !cards }, { onError: failed })}
        />
      </View>
    </>
  );
}

/** An action set for its time (a post), taken back in one tap until it goes out, by who may undo it. */
function UndoScheduled({ action: a, channelId }: { action: AgentAction; channelId: string }) {
  const { t } = useTranslation();
  const { undo } = useAgentActions(useOrgId(), channelId);
  const meId = useRowMeId();
  const agent = useRowDirectory().agentById.get(a.agentId);
  const toast = useToast();
  const may = a.requestedByUserId === meId || agent?.owns === true || managesAgent(agent);
  if (!may || Date.parse(a.undoableUntil) <= Date.now()) return null;
  return (
    <View style={styles.acts}>
      <RowAction
        label={t("agentActions.approval.undo")}
        disabled={undo.isPending}
        onPress={() => undo.mutate(a.id, { onError: (error) => toast({ title: errorText(t, error), icon: "x" }) })}
      />
    </View>
  );
}

/** A line under the row ("Anexei …", "Faz sozinha, sem pedir: …"), whole. */
const UnderLine = ({ text }: { text: string }) => (
  <Text variant="caption" tone="faint" style={styles.under}>
    {text}
  </Text>
);

/** "Desfeito por você" / "Desfeito por Ana", fading in when it happens while the row shows. */
function UndoneLine({ text }: { text: string }) {
  const reduced = useReducedMotion();
  return (
    <Animated.View entering={reduced ? undefined : FadeIn.duration(160)}>
      <UnderLine text={text} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // The words in a card as wide as they are: they shrink and wrap where the column ends (`flex: 1` would collapse them).
  fit: { flexShrink: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  struck: { textDecorationLine: "line-through" },
  // The tool block's card (ToolCalls.tsx): a hairline and the cut corner, top left. As wide as its words.
  card: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    borderWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderBottomLeftRadius: 14,
  },
  // The icon on the sentence's line (as the conversation's event lines): a list row's 12 above and below, one line 44.
  one: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 12,
  },
  pressed: { opacity: 0.6 },
  under: { marginTop: 2 },
  copyHook: { alignSelf: "flex-start", marginTop: 6, paddingVertical: 2 },
  acts: { flexDirection: "row", flexWrap: "wrap", columnGap: 12, marginTop: 4, marginLeft: -4 },
  group: { overflow: "hidden" },
  hd: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 },
  it: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
