import { type BrainPickOption, brainPickText, pickGroups } from "@agenteschat/client/lib/brain-picker";
import { matchesWords } from "@agenteschat/ui/search";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import {
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  type IconName,
  ProviderLogo,
  SearchField,
  Text,
} from "@/ui";

export type PickRow = Pick<BrainPickOption, "value" | "label" | "keywords"> &
  Partial<Pick<BrainPickOption, "group" | "mark" | "description" | "hint" | "disabled">> & {
    /** Its logo dims: it can't be used here now, though it still opens. */
    off?: boolean;
    /** What stands before it when no maker's logo does; default: the sparkle. */
    leading?: ReactNode;
    icon?: IconName;
    /** Lines its description may take (default 2). */
    subLines?: number;
    /** A line under its description (a plan's room, a key's budget), as the grouped rows' `belowText`. */
    below?: string;
    /** Its group's own key, where two groups' headings read alike (`pickGroups`). */
    groupKey?: string;
  };

/** One choice from a list, the phone's picker: a search over the rows by their logos, in their groups, the chosen one checked. */
export function PickList<O extends PickRow>({
  options,
  value,
  onPick,
  placeholder,
  searchLabel,
  noResults,
  notes = [],
}: {
  options: readonly O[];
  /** A line under a group (by its key, `pickGroups`), or after them all where that group has no row here. */
  notes?: readonly { key: string; text: string }[];
  value: string | undefined;
  onPick: (option: O) => void;
  placeholder: string;
  searchLabel: string;
  noResults: string;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const groups = useMemo(
    () => pickGroups(q.trim() ? options.filter((o) => matchesWords(brainPickText(o), q)) : options),
    [options, q],
  );
  return (
    <>
      <SearchField
        value={q}
        onChangeText={setQ}
        placeholder={placeholder}
        accessibilityLabel={searchLabel}
        autoCorrect={false}
      />
      {groups.length === 0 ? (
        <Text variant="body" tone="muted" style={styles.empty}>
          {noResults}
        </Text>
      ) : (
        groups.map((g, i) => (
          <Fragment key={g.key ?? `~${i}`}>
            {g.group ? <GroupedHeader>{g.group}</GroupedHeader> : <View style={styles.gap} />}
            <GroupedList>
              {g.options.map((o) => (
                <GroupedRow
                  key={o.value}
                  label={o.label}
                  labelLines={0}
                  {...(o.description ? { status: o.description, subLines: o.subLines ?? 2 } : {})}
                  {...(o.below ? { belowText: o.below } : {})}
                  {...(o.hint ? { hint: { name: t("common.about", { label: o.label }), text: o.hint } } : {})}
                  {...(o.mark
                    ? { leading: <ProviderLogo id={o.mark} size="row" off={o.off ?? false} /> }
                    : o.leading
                      ? { leading: o.leading }
                      : { icon: o.icon ?? ("sparkle" as const) })}
                  checked={o.value === value}
                  disabled={o.disabled ?? false}
                  onPress={() => onPick(o)}
                />
              ))}
            </GroupedList>
            {notes
              .filter((n) => n.key === g.key)
              .map((n) => (
                <GroupedFooter key={n.key}>{n.text}</GroupedFooter>
              ))}
          </Fragment>
        ))
      )}
      {q.trim()
        ? null
        : notes
            .filter((n) => !groups.some((g) => g.key === n.key))
            .map((n) => <GroupedFooter key={n.key}>{n.text}</GroupedFooter>)}
    </>
  );
}

const styles = StyleSheet.create({
  empty: { paddingVertical: 8 },
  gap: { height: 10 },
});
