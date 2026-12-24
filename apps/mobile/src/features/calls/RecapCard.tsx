import type { Message } from "@agenteschat/client";
import { recapStateOf } from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { Button, FacePile, ItemRows, PixelOrbit, Text, textLineOf, useTheme, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { AskButtons } from "../chat/asks";
import { Face } from "../shared/Face";
import { useDirectory } from "../shared/hooks";
import { callMinutes, callRecapOf, mayMakeTasks } from "./logic";
import { useMakeTasks } from "./queries";
import type { CallRecapCard } from "./types";

/** Action items the card lists before "and N more" (the full recap has them all). */
const ITEMS_ON_CARD = 3;
/**
 * An action item: its words (its task and due date under them, muted), and whose it is in a column at the row's end,
 * on the words' first line, never on a line of its own under them (the web's `.ac-itemrow`). On the card and on the full
 * recap. On the card, as narrow as a phone, the owner is a face alone, its name said to VoiceOver; on the full recap the
 * face and the name start one column every row shares, so the faces line up.
 */
export function ActionItemRow({
  card,
  item,
  big,
}: {
  card: CallRecapCard;
  item: CallRecapCard["actionItems"][number];
  big?: boolean;
}) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const { fontScale } = useWindowDimensions();
  const variant = "subhead";
  const owner = ownerName(t, dir.nameOf, card, item);
  const facts = [
    item.taskNumber !== null ? t("mobile.phoneCall.recap.task", { number: item.taskNumber }) : null,
    item.due ? t("mobile.phoneCall.recap.due", { date: item.due }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={styles.item}>
      <View style={styles.itemText}>
        <Text variant={variant}>{item.text}</Text>
        {facts ? (
          <Text variant="footnote" tone="muted">
            {facts}
          </Text>
        ) : null}
      </View>
      <View
        style={[styles.by, big && styles.byColumn, { minHeight: textLineOf(variant, fontScale).height }]}
        accessible={!big && Boolean(item.owner)}
        accessibilityLabel={owner}
      >
        {item.owner ? <Face who={{ type: item.owner.kind, id: item.owner.id }} size={18} live={false} /> : null}
        {big || !item.owner ? (
          <Text variant="footnote" tone="muted" style={styles.byName}>
            {owner}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** Faces the card's head shows before "+N". */
const FACES_ON_CARD = 5;

/** Who was in the call, as a face pile on `ground` (what is under them). */
export function RecapFaces({
  card,
  ground,
  size = 22,
  max = FACES_ON_CARD,
}: {
  card: CallRecapCard;
  ground: string;
  size?: number;
  max?: number;
}) {
  const shown = card.participants.slice(0, max);
  return (
    <FacePile size={size} ground={ground} more={card.participants.length - shown.length}>
      {shown.map((p) => (
        <Face key={`${p.kind}:${p.id}`} who={{ type: p.kind, id: p.id }} size={size} live={false} />
      ))}
    </FacePile>
  );
}

/** Recaps opened from their card, for the full recap's screen (it opens from the card, never on its own). */
const opened = new Map<string, CallRecapCard>();
export const recapOpened = (callId: string) => opened.get(callId) ?? null;
export function openRecap(card: CallRecapCard) {
  opened.set(card.callId, card);
  router.push(`/call-recap/${card.callId}`);
}

/** Who an action item is for, in words. */
export function ownerName(
  t: TFunction,
  nameOf: (who: { type: string; id: string }) => string,
  card: CallRecapCard,
  item: CallRecapCard["actionItems"][number],
) {
  if (!item.owner) return t("mobile.phoneCall.recap.noOwner");
  const named = card.participants.find((p) => p.kind === item.owner?.kind && p.id === item.owner.id)?.name;
  return named || nameOf({ type: item.owner.kind, id: item.owner.id });
}

/**
 * A call's recap in its conversation (ADR 0297), posted with no sender (`isSystemLine`): there the moment the call
 * ends, writing, then its title wrapping whole, when, the call's length and who was in it, their faces under that line,
 * action items with who they are for, "Make tasks" once for everyone and the whole recap with its transcript a tap away,
 * side by side. A recap that couldn't be written opens on the transcript.
 */
export function RecapCard({ message, time }: { message: Message; time?: string }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const toast = useToast();
  const posted = callRecapOf(message.meta);
  const make = useMakeTasks(posted?.callId ?? "");
  // "Make tasks" answers with the card as it is now (its task numbers): shown at once, before the message's update.
  const card = (make.data ? callRecapOf({ callRecap: make.data }) : null) ?? posted;
  if (!card) return null;
  const state = recapStateOf(card);
  const items = card.actionItems.slice(0, ITEMS_ON_CARD);
  const rest = card.actionItems.length - items.length;
  const open = () => openRecap(card);
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
      <View style={styles.head}>
        <Text variant="cardTitle">{card.title || t("mobile.phoneCall.recap.title")}</Text>
        <Text variant="footnote" tone="muted">
          {[
            time,
            card.outside ? t("mobile.phoneCall.recap.outside") : "",
            t("mobile.phoneCall.recap.meta", { count: callMinutes(card.durationMs), people: card.participants.length }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <RecapFaces card={card} ground={colors.raised} />
      </View>
      {state === "writing" ? (
        <View style={styles.state} accessibilityRole="progressbar" accessibilityLiveRegion="polite">
          <PixelOrbit color="sky" size={14} />
          <Text variant="subhead" tone="muted">
            {t("mobile.phoneCall.recap.writing")}
          </Text>
        </View>
      ) : state === "failed" ? (
        <Text variant="subhead" tone="muted" accessibilityLiveRegion="polite">
          {t("mobile.phoneCall.recap.failed")}
        </Text>
      ) : null}
      {items.length > 0 ? (
        <View style={styles.items}>
          <Text variant="label" tone="muted">
            {t("mobile.phoneCall.recap.actionItems")}
          </Text>
          <ItemRows>
            {items.map((item) => (
              <ActionItemRow key={item.id} card={card} item={item} />
            ))}
          </ItemRows>
          {rest > 0 ? (
            <Text variant="footnote" tone="muted">
              {t("mobile.phoneCall.recap.more", { count: rest })}
            </Text>
          ) : null}
        </View>
      ) : null}
      {mayMakeTasks(card) ? (
        <AskButtons
          primary={
            <Button
              variant="primary"
              size="card"
              wide
              label={t("mobile.phoneCall.recap.makeTasks")}
              loading={make.isPending}
              onPress={() =>
                make.mutate(undefined, {
                  onError: (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
                })
              }
            />
          }
          secondary={
            <Button variant="secondary" size="card" wide label={t("mobile.phoneCall.recap.open")} onPress={open} />
          }
        />
      ) : (
        <Button
          variant="secondary"
          size="card"
          wide
          label={state === "failed" ? t("mobile.phoneCall.recap.readTranscript") : t("mobile.phoneCall.recap.open")}
          disabled={state === "writing"}
          onPress={open}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: SPACE[3],
    borderWidth: StyleSheet.hairlineWidth,
    padding: SPACE[4],
    gap: SPACE[3],
  },
  head: { gap: SPACE[1] },
  items: { gap: SPACE[2] },
  state: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  item: { flexDirection: "row", gap: SPACE[3], alignItems: "flex-start" },
  itemText: { flex: 1, minWidth: 0, gap: SPACE[1] },
  by: { flexDirection: "row", alignItems: "center", gap: SPACE[1], maxWidth: "45%" },
  byColumn: { width: "35%" },
  byName: { flexShrink: 1 },
});
