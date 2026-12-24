import { openConversationThreads, useConversationCoding, useThreadList } from "@agenteschat/client";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { Button, EmptyState, GroupedList, GroupedRow, Icon, ProviderLogo, ROW_TILE, SkeletonList } from "@/ui";
import { router } from "@/ui/navigation";
import { controlRadius } from "@/ui/radius";
import { openThreadLine } from "../coding/logic";
import { chatHref } from "../links/logic";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { Tile } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";

/** The thread list scoped to this conversation. A coding summary adds context without fetching each session. */
export function OpenThreadsSheet({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const colors = useColors();
  const orgId = useOrgId();
  const sheet = useSheet();
  const list = useThreadList(orgId, { channelId, tab: "all", limit: 100 });
  const coding = useConversationCoding(orgId, channelId);
  const rows = openConversationThreads(
    list.data?.pages.flatMap((page) => page.threads) ?? [],
    coding.isSuccess ? coding.data : [],
    channelId,
  );
  const failed = list.isError && !list.isFetchNextPageError;
  return (
    <>
      <SheetTitle leading={<Tile icon="reply" />} title={t("coding.openThreads")} />
      {failed ? (
        <LoadFailed onRetry={() => void list.refetch()} />
      ) : list.isPending || list.isPlaceholderData || coding.isLoading ? (
        <SkeletonList rows={3} />
      ) : rows.length > 0 ? (
        <GroupedList>
          {rows.map((row) => {
            const line = openThreadLine(t, row);
            const mark = line.provider ? (
              <ProviderLogo id={line.provider} size="row" />
            ) : (
              <Tile size={ROW_TILE}>
                <Icon name="reply" size={Math.round(ROW_TILE * 0.55)} />
              </Tile>
            );
            return (
              <GroupedRow
                key={row.id}
                leading={
                  Platform.OS === "android" ? (
                    <View>
                      {mark}
                      <View pointerEvents="none" style={[styles.edge, { borderColor: colors.line2 }]} />
                    </View>
                  ) : (
                    mark
                  )
                }
                label={line.label}
                labelLines={2}
                sub={line.sub}
                subLines={0}
                subTone={line.attention ? "amber" : "faint"}
                chevron
                onPress={() => sheet.close(() => router.push(chatHref(channelId, row.id)))}
              />
            );
          })}
        </GroupedList>
      ) : !list.hasNextPage ? (
        <EmptyState size="inline" title={t("coding.noOpenThreads")} />
      ) : null}
      {!failed && list.hasNextPage ? (
        <Button
          variant="text"
          label={t(list.isFetchNextPageError ? "common.retry" : "threads.loadMore")}
          loading={list.isFetchingNextPage}
          onPress={() => void list.fetchNextPage()}
        />
      ) : null}
    </>
  );
}

// Android's flat sheet has the same tone as the tiles. Draw the edge inside their existing bounds.
const styles = StyleSheet.create({
  edge: { ...StyleSheet.absoluteFill, borderRadius: controlRadius(ROW_TILE), borderWidth: 1 },
});
