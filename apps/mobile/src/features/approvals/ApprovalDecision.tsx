import type { Approval } from "@agenteschat/client";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, DecisionRow, HoldButton, IconButton } from "@/ui";
import type { ButtonSize } from "@/ui/Button";
import { SPACE } from "@/ui/rhythm";
import { showActionSheet } from "../shared/PickerSheet";
import { approveAlwaysEntry } from "./logic";
import { useWhenAsks } from "./when-asks";

/** One entry of a decision's ⋯: its words, what it does under them, the choice it changes as it is now. */
export interface DecisionEntry {
  label: string;
  sub?: string | undefined;
  icon: "check" | "shield";
  /** Listed but not pickable, faint: `sub` says why ("Aprovar sempre" off for this person). */
  disabled?: boolean | undefined;
  onPress: () => void;
}

/**
 * What a request's ⋯ holds, as on the web's card: "Aprovar sempre" ("Aprovar sempre leituras", "Sempre nesta rotina")
 * for the person who decides it, with what it covers, waiting requests too, under its name where the request offers it,
 * else faint with why it is off for them, never hidden (ADR 0273, addendum of 2026-12-16); and "Mudar quando
 * perguntar" with the agent's choice now, for who decides it and may set the agent's level. `onAlways: null` leaves
 * "Aprovar sempre" out (a row whose run's ⋯ holds it).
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
  const always = onAlways ? approveAlwaysEntry(t, a, name || t("channel.unknownAgent")) : null;
  if (always && onAlways)
    entries.push({
      label: always.label,
      sub: always.sub,
      icon: "check",
      ...(always.offered ? {} : { disabled: true }),
      onPress: always.offered ? onAlways : () => {},
    });
  if (when.shown)
    entries.push({ label: t("approvalsLevel.change"), sub: when.value, icon: "shield", onPress: when.open });
  return entries;
}

/**
 * A request card's ⋯ in the conversation, at the end of its title's line (`AskCard`'s `menu`): what `entries` hold,
 * then the request's details (`details`; none on a card of several, whose lines each open their own). Null with nothing
 * but the details to hold: the card's words open them.
 */
export function decisionMenu(
  t: TFunction,
  title: string,
  entries: readonly DecisionEntry[],
  { details, disabled }: { details: (() => void) | null; disabled: boolean },
): { label: string; onPress: () => void; disabled: boolean } | null {
  if (entries.length === 0) return null;
  return {
    label: t("common.more"),
    disabled,
    onPress: () =>
      showActionSheet(title, [
        ...entries,
        ...(details ? [{ label: t("approval.seeDetails"), icon: "info" as const, onPress: details }] : []),
      ]),
  };
}

/**
 * A request's decision, the same on every surface of the phone (the kit's `DecisionRow`; ADR 0273, addendum of
 * 2026-12-22): Refuse, then Approve at the end, the kit's ink and the one strong button (held for a second when the
 * risk is high), side by side while their words fit, else each a line of its own.
 *
 * What the request's ⋯ holds stands after them where a surface passes it (`more`, `useApprovalEntries`). A request card
 * in the conversation has its ⋯ on its title's line instead (`decisionMenu`).
 */
export function ApprovalDecision({
  high,
  label,
  refuseLabel,
  onApprove,
  onRefuse,
  disabled = false,
  loading = false,
  size = "ask",
  more = [],
  moreTitle = "",
}: {
  high: boolean;
  /** Approve's words ("Hold to approve" when held). */
  label: string;
  refuseLabel: string;
  onApprove: () => void;
  onRefuse: () => void;
  disabled?: boolean;
  loading?: boolean;
  /** A request's own keys, but on a screen whose main action they are. */
  size?: ButtonSize;
  more?: DecisionEntry[];
  /** The ⋯ sheet's title: what the request does. */
  moreTitle?: string;
}) {
  const { t } = useTranslation();
  const decision = (
    <DecisionRow
      main={
        high ? (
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
        )
      }
      other={<Button variant="secondary" size={size} wide label={refuseLabel} disabled={disabled} onPress={onRefuse} />}
    />
  );
  if (more.length === 0) return decision;
  return (
    <View style={styles.row}>
      <View style={styles.grow}>{decision}</View>
      <IconButton
        icon="more"
        small
        label={t("common.more")}
        disabled={disabled}
        onPress={() => showActionSheet(moreTitle, more)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  grow: { flex: 1, minWidth: 0 },
});
