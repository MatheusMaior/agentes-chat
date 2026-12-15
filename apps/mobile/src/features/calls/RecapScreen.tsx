import { recapStateOf } from "@agenteschat/client/lib/call-card";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { EmptyState, GroupedHeader, Segmented, SkeletonList, Text, useTheme } from "@/ui";
import { SCREEN_X, SPACE } from "@/ui/rhythm";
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
  const when = card.startedAt
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(card.startedAt),
      )
    : "";
  return (
    <>
      <PushedHeader title={card.title || t("mobile.phoneCall.recap.title")} />
      <ScrollView contentContainerStyle={styles.page}>
        <Text variant="footnote" tone="muted">
          {[when, t("mobile.phoneCall.recap.minutes", { count: callMinutes(card.durationMs) })]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <RecapFaces card={card} ground={colors.bg} size={28} max={card.participants.length} />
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
                {card.actionItems.map((item) => (
                  <ActionItemRow key={item.id} card={card} item={item} big />
                ))}
              </View>
            ) : null}
            {card.decisions.length > 0 ? (
              <View style={styles.block}>
                <GroupedHeader>{t("mobile.phoneCall.recap.decisions")}</GroupedHeader>
                {card.decisions.map((d, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the recap's decisions, fixed once posted
                  <Text key={i} variant="body">
                    {d}
                  </Text>
                ))}
              </View>
            ) : null}
            {card.sections.length > 0 ? (
              <View style={styles.block}>
                <GroupedHeader>{t("mobile.phoneCall.recap.summary")}</GroupedHeader>
                {card.sections.map((s, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the recap's sections, fixed once posted
                  <View key={i} style={styles.section}>
                    <Text variant="title">
                      {s.title}
                      {s.atMs !== null ? <Text variant="footnote" tone="muted">{`  ${callClock(s.atMs)}`}</Text> : null}
                    </Text>
                    <Text variant="body">{s.text}</Text>
                  </View>
                ))}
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
          transcriptParagraphs(transcript.data?.items ?? []).map((p) => {
            const who = identityOf(p.speaker);
            return (
              <View key={`${p.speaker}:${p.startMs}`} style={styles.paragraph}>
                <Text variant="label">
                  {who ? dir.nameOf({ type: who.kind, id: who.id }) : ""}
                  <Text variant="footnote" tone="muted">{`  ${callClock(p.startMs)}`}</Text>
                </Text>
                <Text variant="body">{p.text}</Text>
              </View>
            );
          })
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SCREEN_X, paddingVertical: SPACE[4], gap: SPACE[4] },
  block: { gap: SPACE[3] },
  section: { gap: SPACE[1] },
  paragraph: { gap: SPACE[1] },
});
