import { cachePinned, type MessagePin, usePinMessage, usePins } from "@agenteschat/client";
import { textOrMedia } from "@agenteschat/client/lib/media";
import { can } from "@agenteschat/client/lib/permissions";
import { pinsIn } from "@agenteschat/client/lib/pins";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Count,
  EmptyState,
  GroupedList,
  GroupedRow,
  Icon,
  Pressable,
  RowPressable,
  SkeletonList,
  Text,
  TOUCH,
  useToast,
  weights,
} from "@/ui";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useWhen } from "../shared/hooks";
import { previewOf } from "../shared/logic";
import { SheetTitle } from "../shared/PromptForm";
import { Tile } from "../shared/parts";
import { orderPins } from "./logic";

/** How many pinned lines the pull reveals; the rest live in "Fixadas". */
const PEEK_ROWS = 3;

/**
 * The pinned messages revealed by pulling the conversation down past its top (no bar sits under the header any
 * more): "Fixadas" with how many, then up to three compact lines (a 24 face, one line of the message, the pin; each a
 * finger's 44 tall), the latest pin first, and a hairline before the first message. A line goes to its message; the
 * title opens "Fixadas".
 */
export function PinnedLines({
  pins,
  onOpen,
  onPick,
}: {
  pins: MessagePin[];
  onOpen: () => void;
  onPick: (pin: MessagePin) => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={styles.peek} accessibilityLabel={t("mobile.pins.bar", { count: pins.length })}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={t("mobile.pins.title")}
        hitSlop={{ top: 8, bottom: 4 }}
        style={({ pressed }) => [styles.peekHead, pressed && styles.pressed]}
      >
        <Text variant="subhead" tone="ink" style={styles.bold}>
          {t("mobile.pins.peek")}
        </Text>
        <Count value={pins.length} size={15} />
      </Pressable>
      {pins.slice(0, PEEK_ROWS).map((pin) => (
        <RowPressable
          key={pin.message.id}
          onPress={() => onPick(pin)}
          accessibilityRole="button"
          style={styles.peekRow}
        >
          <Face who={pin.message.author} size={24} live={false} />
          <Text variant="subhead" tone="ink2" numberOfLines={1} style={styles.grow}>
            {previewOf(textOrMedia(t, pin.message.body, pin.message.meta)) || t("mobile.chat.approvalPreview")}
          </Text>
          <Icon name="pin" size={13} color={c.faint} />
        </RowPressable>
      ))}
      <View style={[styles.peekRule, { backgroundColor: c.line2 }]} />
    </View>
  );
}

/**
 * "Fixadas": a conversation's pinned messages, the latest pin first, as the sheets' grouped rows (who, the message's
 * line, when); a tap goes to the message, × unpins it. Loading, the rows' shape; failed, the way to ask again.
 */
export function PinsSheet({
  channelId,
  threadId,
  onPick,
}: {
  channelId: string;
  threadId: string | null;
  onPick: (pin: MessagePin) => void;
}) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  // As on the web: unpinning needs "post" (the server answers 403 otherwise).
  const mayUnpin = can(org, "post");
  const toast = useToast();
  const dir = useDirectory();
  const when = useWhen();
  const qc = useQueryClient();
  const pin = usePinMessage(orgId);
  const pins = usePins(orgId, channelId);
  // In a thread, the thread's; the latest pin first.
  const list = useMemo(() => pinsIn(orderPins(pins.data ?? []), threadId), [pins.data, threadId]);
  const unpin = (p: MessagePin) => {
    cachePinned(qc, orgId, channelId, p.messageId, false);
    pin.mutate(
      { channelId, messageId: p.messageId, pinned: false },
      {
        onError: () => {
          cachePinned(qc, orgId, channelId, p.messageId, true);
          toast({ title: t("mobile.app.failed"), icon: "x" });
        },
      },
    );
  };
  return (
    <>
      <SheetTitle leading={<Tile icon="pin" />} title={t("mobile.pins.title")} />
      {pins.isLoading ? (
        <SkeletonList rows={3} />
      ) : pins.isError ? (
        // What happened, and the way to ask again from the sheet itself.
        <LoadFailed onRetry={() => void pins.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState size="inline" title={t("mobile.pins.empty")} />
      ) : (
        <GroupedList>
          {list.map((p) => {
            const name = dir.nameOf(p.message.author) || t("mobile.chat.someone");
            return (
              <GroupedRow
                key={p.messageId}
                leading={<Face who={p.message.author} size={30} live={false} />}
                label={name}
                // A pinned GIF or sticker says which (ADR 0091).
                sub={previewOf(textOrMedia(t, p.message.body, p.message.meta)) || t("mobile.chat.approvalPreview")}
                value={when.short(p.message.createdAt)}
                {...(mayUnpin
                  ? { remove: { label: t("mobile.pins.unpinOf", { name }), onPress: () => unpin(p) } }
                  : {})}
                onPress={() => onPick(p)}
              />
            );
          })}
        </GroupedList>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  bold: { fontWeight: weights.semibold },
  // Revealed by the pull: the title row, compact lines (24 face, one line), a hairline before the conversation.
  peek: { paddingTop: 8, paddingBottom: 4 },
  peekHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 4 },
  peekRow: { flexDirection: "row", alignItems: "center", gap: 12, height: TOUCH, paddingHorizontal: 16 },
  peekRule: { height: StyleSheet.hairlineWidth, marginTop: 8, marginHorizontal: 16 },
  pressed: { opacity: 0.6 },
});
