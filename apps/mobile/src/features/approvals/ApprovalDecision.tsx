import type { Approval } from "@agenteschat/client";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, DecisionRow, HoldButton, IconButton } from "@/ui";
import type { ButtonSize } from "@/ui/Button";
import { showActionSheet } from "../shared/PickerSheet";
import { approveAlwaysHint, approveAlwaysLabel, approveAlwaysOffered } from "./logic";
import { useWhenAsks } from "./when-asks";

/** One entry of a decision's ⋯: its words, what it does under them, the choice it changes as it is now. */
export interface DecisionEntry {
  label: string;
  sub?: string | undefined;
  value?: string | undefined;
  icon: "check" | "shield";
  onPress: () => void;
}

/**
 * What a request's ⋯ holds, as on the web's card: "Aprovar sempre" ("Aprovar sempre leituras", "Sempre nesta rotina")
 * where the request offers it and the person decides it, with what it covers and where to undo it under its name; and
 * "Mudar quando perguntar" with the agent's choice now, for who decides it and may set the agent's level.
 * `onAlways: null` leaves "Aprovar sempre" out (a row whose run's ⋯ holds it).
 */
export function useApprovalEntries(
  a: Approval | undefined,
  name: string,
  onAlways: (() => void) | null,
): DecisionEntry[] {
  const { t } = useTranslation();
  const when = useWhenAsks(a);
  if (a?.status !== "pending") return [];
  const entries: DecisionEntry[] = [];
  if (onAlways && a.canDecide && approveAlwaysOffered(a))
    entries.push({
      label: approveAlwaysLabel(t, a),
      sub: approveAlwaysHint(t, a, name || t("channel.unknownAgent")),
      icon: "check",
      onPress: onAlways,
    });
  if (when.shown)
    entries.push({ label: t("approvalsLevel.change"), value: when.value, icon: "shield", onPress: when.open });
  return entries;
}

/**
 * A request's decision, the same on every surface of the phone: Refuse, then Approve (held for a second when the risk
 * is high), then the ⋯ with the rest when there is any (`useApprovalEntries`). Side by side each is as wide as its words
 * and they share what is left; when they don't fit (a narrow phone, a long translation, a larger text) Approve and its
 * ⋯ go under Refuse, each line full width, so no label is ever cut.
 *
 * On a request card in the conversation (`request`) it is the request cards' decision (`RequestDecision`).
 */
export function ApprovalDecision({
  high,
  label,
  refuseLabel,
  onApprove,
  onRefuse,
  disabled = false,
  loading = false,
  size = "card",
  more = [],
  moreTitle = "",
  request = false,
}: {
  high: boolean;
  /** Approve's words ("Hold to approve" when held). */
  label: string;
  refuseLabel: string;
  onApprove: () => void;
  onRefuse: () => void;
  disabled?: boolean;
  loading?: boolean;
  size?: ButtonSize;
  more?: DecisionEntry[];
  /** The ⋯ sheet's title: what the request does. */
  moreTitle?: string;
  /** On a request card in the conversation: the request cards' decision, its halves (`RequestDecision`). */
  request?: boolean;
}) {
  const { t } = useTranslation();
  if (request)
    return (
      <RequestDecision
        high={high}
        label={label}
        refuseLabel={refuseLabel}
        onApprove={onApprove}
        onRefuse={onRefuse}
        disabled={disabled}
        loading={loading}
      />
    );
  return (
    <View style={styles.row}>
      <View style={styles.cell}>
        <Button variant="secondary" size={size} wide label={refuseLabel} disabled={disabled} onPress={onRefuse} />
      </View>
      <View style={[styles.cell, styles.approve]}>
        <View style={styles.grow}>
          {high ? (
            <HoldButton size={size} label={label} disabled={disabled} onConfirm={onApprove} />
          ) : (
            <Button
              variant="primary"
              size={size}
              wide
              label={label}
              // Working on it: the spinner says so, without the dimmed look.
              disabled={disabled && !loading}
              loading={loading}
              onPress={onApprove}
            />
          )}
        </View>
        {more.length > 0 ? (
          <IconButton
            icon="more"
            small
            label={t("common.more")}
            disabled={disabled}
            onPress={() => showActionSheet(moreTitle, more)}
          />
        ) : null}
      </View>
    </View>
  );
}

/**
 * The decision on a request card in the conversation (`ApprovalDecision`'s `request`), the kit's `DecisionRow` as
 * every request's (ADR 0273, addendum of 2026-12-14, the second round): Refuse, a key of the card, then Approve at the
 * end, the kit's ink and the card's one strong button (held when the risk is high), as halves of the card's width.
 * What the ⋯ of a request holds is in its details (the request's sheet).
 */
function RequestDecision({
  high,
  label,
  refuseLabel,
  onApprove,
  onRefuse,
  disabled,
  loading,
}: {
  high: boolean;
  label: string;
  refuseLabel: string;
  onApprove: () => void;
  onRefuse: () => void;
  disabled: boolean;
  loading: boolean;
}) {
  return (
    <DecisionRow
      main={
        high ? (
          <HoldButton size="ask" label={label} disabled={disabled} onConfirm={onApprove} />
        ) : (
          <Button
            variant="primary"
            size="ask"
            label={label}
            // Working on it: the spinner says so, without the dimmed look.
            disabled={disabled && !loading}
            loading={loading}
            onPress={onApprove}
          />
        )
      }
      other={<Button variant="secondary" size="ask" label={refuseLabel} disabled={disabled} onPress={onRefuse} />}
    />
  );
}

const styles = StyleSheet.create({
  // Each cell starts at its words' width (flex-basis auto) and grows into what is left; past the row, the second wraps.
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, alignSelf: "stretch" },
  cell: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  approve: { flexDirection: "row", alignItems: "center", gap: 8 },
  grow: { flexGrow: 1, flexShrink: 1 },
});
