import {
  recapStateOf,
  transcriptCsv,
  transcriptFileName,
  transcriptShown,
  transcriptText,
} from "@agenteschat/client/lib/call-card";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Share, StyleSheet, View } from "react-native";
import { Button, EmptyState, GroupedHeader, ItemRows, Segmented, SkeletonList, Text, useTheme } from "@/ui";
import { SCREEN_X, SPACE } from "@/ui/rhythm";
import { shareMade } from "../files/source";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory } from "../shared/hooks";
import { PushedHeader } from "../shared/parts";
import { callClock, callMinutes, identityOf, transcriptParagraphs } from "./logic";
import { useTranscript } from "./queries";
import { ActionItemRow, RecapFaces, recapOpened } from "./RecapCard";

type Tab = "recap" | "transcript";

/**
 * A call's whole recap (ADR 0297), opened from its card: when and how long, who was in it, then Recap (action items
 * first, decisions, the summary by section) or Transcript (what each one said, merged by speaker), as the web's panel.
 */
export function RecapScreen({ callId }: { callId: string }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const dir = useDirectory();
  const card = recapOpened(callId);
  // A recap that couldn't be written opens on what was said.
  const [tab, setTab] = useState<Tab>(card && recapStateOf(card) === "failed" ? "transcript" : "recap");
  const transcript = useTranscript(callId, tab === "transcript");
  if (!card)
    return (
      <>
        <PushedHeader title={t("mobile.phoneCall.recap.title")} />
        <EmptyState icon="call" title={t("mobile.phoneCall.recap.missing")} />
      </>
    );
  const title = card.title || t("mobile.phoneCall.recap.title");
  const turns = transcriptParagraphs(
    transcriptShown(transcript.data?.items ?? [], { handUp: t("callRecap.handUp"), handDown: t("callRecap.handDown") }),
  );
  const nameOf = (line: { speaker: string; name?: string }) => {
    if (line.name) return line.name;
    const who = identityOf(line.speaker);
    return (who && dir.nameOf({ type: who.kind, id: who.id })) || (card.outside ? t("threads.someone") : "");
  };
  // The transcript to keep, made here from what the tab shows: text through the share sheet, or a CSV file.
  const shareText = () => void Share.share({ title, message: transcriptText(title, turns, nameOf) }).catch(() => {});
  const shareCsv = () =>
    void shareMade(
      transcriptFileName(title, card.startedAt, "csv"),
      `\uFEFF${transcriptCsv([t("callRecap.csvTime"), t("callRecap.csvSpeaker"), t("callRecap.csvText")], turns, nameOf)}`,
      "text/csv",
    ).catch(() => {});
  const when = card.startedAt
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(card.startedAt),
      )
    : "";
  return (
    <>
      <PushedHeader title={title} />
      <ScrollView contentContainerStyle={styles.page}>
        <Text variant="footnote" tone="muted">
          {[when, t("mobile.phoneCall.recap.minutes", { count: callMinutes(card.durationMs) })]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <RecapFaces card={card} ground={colors.bg} size={28} max={card.participants.length} />
        {card.outsiders?.length ? (
          <Text variant="footnote" tone="muted">
            {t("callRecap.outsiders", { names: card.outsiders.map((p) => p.name).join(", ") })}
          </Text>
        ) : null}
        <Segmented
          items={[
            { key: "recap", label: t("mobile.phoneCall.recap.tabRecap") },
            { key: "transcript", label: t("mobile.phoneCall.recap.tabTranscript") },
          ]}
          value={tab}
          onChange={(key) => setTab(key as Tab)}
          wide
        />
        {tab === "recap" ? (
          <>
            {card.actionItems.length > 0 ? (
              <View style={styles.block}>
                <GroupedHeader>{t("mobile.phoneCall.recap.actionItems")}</GroupedHeader>
                <ItemRows>
                  {card.actionItems.map((item) => (
                    <ActionItemRow key={item.id} card={card} item={item} big />
                  ))}
                </ItemRows>
              </View>
            ) : null}
            {card.decisions.length > 0 ? (
              <View style={styles.block}>
                <GroupedHeader>{t("mobile.phoneCall.recap.decisions")}</GroupedHeader>
                <ItemRows>
                  {card.decisions.map((d, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the recap's decisions, fixed once posted
                    <Text key={i} variant="subhead">
                      {d}
                    </Text>
                  ))}
                </ItemRows>
              </View>
            ) : null}
            {card.sections.length > 0 ? (
              <View style={styles.block}>
                <GroupedHeader>{t("mobile.phoneCall.recap.summary")}</GroupedHeader>
                <ItemRows>
                  {card.sections.map((s, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the recap's sections, fixed once posted
                    <View key={i} style={styles.section}>
                      <Text variant="title">
                        {s.title}
                        {s.atMs !== null ? (
                          <Text variant="footnote" tone="muted">{`  ${callClock(s.atMs)}`}</Text>
                        ) : null}
                      </Text>
                      <Text variant="subhead">{s.text}</Text>
                    </View>
                  ))}
                </ItemRows>
              </View>
            ) : null}
          </>
        ) : transcript.isPending ? (
          <SkeletonList rows={6} />
        ) : transcript.isError ? (
          <LoadFailed onRetry={() => void transcript.refetch()} />
        ) : (transcript.data?.items.length ?? 0) === 0 ? (
          <EmptyState icon="captions" title={t("mobile.phoneCall.recap.noTranscript")} size="inline" />
        ) : (
          <>
            <View style={styles.shares}>
              <Button
                variant="secondary"
                size="sm"
                icon="share"
                label={t("mobile.phoneCall.recap.shareText")}
                onPress={shareText}
              />
              <Button
                variant="secondary"
                size="sm"
                icon="share"
                label={t("mobile.phoneCall.recap.shareCsv")}
                onPress={shareCsv}
              />
            </View>
            {turns.map((p) => (
              <View key={`${p.speaker}:${p.startMs}`} style={styles.paragraph}>
                <Text variant="label">
                  {nameOf(p)}
                  <Text variant="footnote" tone="muted">{`  ${callClock(p.startMs)}`}</Text>
                </Text>
                <Text variant="body">{p.text}</Text>
              </View>
            ))}
          </>
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SCREEN_X, paddingVertical: SPACE[4], gap: SPACE[4] },
  block: { gap: SPACE[2] },
  section: { gap: SPACE[1] },
  paragraph: { gap: SPACE[1] },
  shares: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] },
});
