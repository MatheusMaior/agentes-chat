import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import {
  GroupedList,
  GroupedRow,
  haptics,
  Icon,
  IconButton,
  ProviderLogo,
  ROW_MARK,
  ROW_TILE,
  Sheet,
  SheetBar,
  useTheme,
} from "@/ui";
import { type AgentAccountOption, accountCaption, accountPickerState } from "./logic";

interface Props {
  rows: readonly AgentAccountOption[];
  canEdit: boolean;
  busy: boolean;
  add: { label: string; onPress: () => void } | null;
  /** When offered as the first account to try at a limit, its shortcut opens the same confirmation. */
  ownFirst: string | null;
}

function accountLabel(row: AgentAccountOption, compact = false) {
  return {
    label: row.label,
    labelLines: 0,
    ...(row.mark ? { leading: <ProviderLogo id={row.mark} size="row" off={row.off} /> } : {}),
    ...(row.icon ? { icon: row.icon } : {}),
    ...accountCaption(row, compact),
  };
}

/** The page shows the current account. Only the sheet owns a draft, so closing it never changes the agent. */
export function AgentAccountPicker({ rows, canEdit, busy, add, ownFirst }: Props) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const { active, selected, confirm } = accountPickerState(rows, draft);
  const editable = canEdit && rows.length > 0;
  // A sign-in opens another screen. Wait for the native sheet to finish dismissing first.
  const after = useRef<(() => void) | null>(null);
  const leave = (action: () => void) => {
    if (after.current) return;
    after.current = action;
    setOpen(false);
  };
  const show = (key: string | null) => {
    if (!editable || busy || after.current) return;
    setDraft(key);
    setOpen(true);
  };
  const pick = (row: AgentAccountOption) => {
    if (!canEdit || busy || row.off || after.current) return;
    if (row.onPress && (row.act === "again" || row.act === "also" || row.act === "current")) {
      leave(row.onPress);
      return;
    }
    if (row !== selected) haptics.selection();
    setDraft(row.key);
  };
  const close = () => setOpen(false);
  if (!active && !editable && !add) return null;
  return (
    <>
      <GroupedList>
        {active || editable ? (
          <GroupedRow
            {...(active ? accountLabel(active, true) : { label: t("agentSetup.choose"), icon: "sparkle" as const })}
            {...(editable ? { chevron: true, onPress: () => show(null) } : {})}
            disabled={busy}
          />
        ) : null}
        {editable && ownFirst ? (
          <GroupedRow
            icon="laptop"
            label={t("agentPage.work.brain.limit.ownFirst")}
            labelLines={0}
            disabled={busy}
            onPress={() => show(ownFirst)}
          />
        ) : null}
        {!editable && add ? (
          <GroupedRow icon="plus" label={add.label} labelLines={0} chevron onPress={add.onPress} disabled={busy} />
        ) : null}
      </GroupedList>
      <Sheet
        open={open}
        onClose={close}
        onGone={() => {
          const action = after.current;
          after.current = null;
          action?.();
        }}
        header={
          <SheetBar
            title={t("mobile.aiHub.choice.account")}
            onClose={close}
            trailing={
              <IconButton
                bar
                icon="check"
                label={t("common.save")}
                disabled={!confirm || busy || !canEdit}
                onPress={() => {
                  if (!confirm || busy || !canEdit || after.current) return;
                  close();
                  confirm();
                }}
              />
            }
          />
        }
      >
        <GroupedList>
          {rows.map((row) => (
            <GroupedRow
              key={row.key}
              {...accountLabel(row)}
              selected={selected === row}
              valueLeading={
                <View style={styles.end}>
                  {selected === row ? <Icon name="checkc" filled size={ROW_MARK.check} color={colors.agent} /> : null}
                </View>
              }
              disabled={row.off || busy || !canEdit}
              onPress={() => pick(row)}
            />
          ))}
          {add ? (
            <GroupedRow
              icon="plus"
              label={add.label}
              labelLines={0}
              chevron
              disabled={busy || !canEdit}
              onPress={() => leave(add.onPress)}
            />
          ) : null}
        </GroupedList>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  // Match the provider tile even on a tall row, and keep the same text width when the check moves.
  end: { width: ROW_MARK.check, height: ROW_TILE, justifyContent: "center", alignItems: "center" },
});
