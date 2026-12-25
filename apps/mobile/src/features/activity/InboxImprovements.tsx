import type { useProposals } from "@agenteschat/client";
import { proposalWhy } from "@agenteschat/client/lib/proposals";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, SCREEN_X, SkeletonList, Text } from "@/ui";
import { ProposalRowsCard } from "../agents/InstructionProposalCard";
import { ChangeRequestRow } from "../right-hand/SettingsCard";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { RetryLine } from "../shared/TeamSkyEmpty";
import { improvementHistory } from "./logic";

/** Cards shown at first and added by "Show more" (the server sends the newest 200). */
const PAGE = 20;

/** The inbox's improvements filter keeps the changes and their actions right on the cards (ADR 0219). */
export function InboxImprovements({
  proposals,
  onClear,
}: {
  proposals: ReturnType<typeof useProposals>;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(PAGE);
  const history = useMemo(() => improvementHistory(proposals.data ?? []), [proposals.data]);
  if (proposals.isPending) return <SkeletonList rows={3} />;
  if (proposals.isError && history.length === 0)
    return <LoadFailed onRetry={() => void proposals.refetch()} size="page" />;
  if (history.length === 0)
    return (
      <NoResults
        size="page"
        icon="filter"
        title={t("mobile.proposals.emptyTitle")}
        subtitle={t("mobile.proposals.empty")}
        label={t("filters.clearAll")}
        onPress={onClear}
      />
    );
  return (
    <View style={styles.list}>
      {proposals.isError ? <RetryLine onRetry={() => void proposals.refetch()} /> : null}
      {history.slice(0, shown).map((p, i, list) => {
        const why = proposalWhy(t, p);
        // A reason shared by cards in a row is said once, over the first.
        const prev = i > 0 ? list[i - 1] : undefined;
        const said = prev !== undefined && proposalWhy(t, prev) === why;
        return (
          <View key={p.id} style={styles.item}>
            {why && !said ? (
              <Text variant="subhead" tone="muted">
                {why}
              </Text>
            ) : null}
            {p.target.type === "agent_settings" ? (
              <ChangeRequestRow p={p} />
            ) : (
              <ProposalRowsCard id={p.id} rows={[p]} />
            )}
          </View>
        );
      })}
      {history.length > shown ? (
        <View style={styles.more}>
          <Button
            variant="secondary"
            size="sm"
            centered
            label={t("mobile.proposals.more")}
            onPress={() => setShown((n) => n + PAGE)}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 24, paddingHorizontal: SCREEN_X },
  item: { gap: 8 },
  more: { alignItems: "center" },
});
