import { recordingLength } from "@agenteschat/client/lib/call-card";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Icon, PixelOrbit, Text, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useFileActions } from "../files/actions";
import { videoHeight } from "../files/logic";
import { MessageFiles } from "../files/MessageFiles";
import { useArtifacts } from "../files/source";
import { useDirectory, useOrgId } from "../shared/hooks";
import type { CallRecordingCard } from "./recording";

/** As wide as a message's video gets: the box saving reserves is the one the video then takes. */
const VIDEO_MAX = 300;

/**
 * A call's recording in its conversation, posted with no sender as it stops: who recorded it and how long, then a box
 * the video's shape that says it is being saved, plays the video in place once it is (its corner opens the viewer,
 * where it also saves and shares), or says why there's none. Download saves the file on the phone.
 */
export function RecordingCard({ card, time }: { card: CallRecordingCard; time?: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const dir = useDirectory();
  const orgId = useOrgId();
  const [width, setWidth] = useState(0);
  const ready = card.state === "ready" && card.artifactId ? card.artifactId : null;
  const detail = useArtifacts(orgId, ready ? [{ id: ready }] : [])[0]?.data;
  const actions = useFileActions(detail);
  const ms = card.durationMs ?? Math.max(0, Date.parse(card.endedAt) - Date.parse(card.startedAt));
  const by = card.by ? card.by.name || dir.nameOf({ type: card.by.kind, id: card.by.id }) : "";
  const length = recordingLength(ms);
  const facts = [time, by, t(`mobile.phoneCall.recap.${length.unit}`, { count: length.count })]
    .filter(Boolean)
    .join(" · ");
  const box = { width: Math.min(width, VIDEO_MAX), height: videoHeight(Math.min(width, VIDEO_MAX)) };
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
      <View style={styles.head}>
        <View style={styles.titleRow}>
          <Icon name="record" size={20} color={colors.danger} />
          <Text variant="cardTitle" style={styles.title}>
            {t("mobile.phoneCall.recording.cardTitle")}
          </Text>
        </View>
        <Text variant="footnote" tone="muted">
          {facts}
        </Text>
      </View>
      <View onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
        {card.state === "failed" ? (
          <Text variant="subhead" tone="muted" accessibilityLiveRegion="polite">
            {t(`mobile.phoneCall.recording.failed.${card.reason ?? "recorder"}`)}
          </Text>
        ) : ready ? (
          <MessageFiles
            files={[
              {
                id: ready,
                title: card.title || t("mobile.phoneCall.recording.cardTitle"),
                name: "recording.mp4",
                contentType: "video/mp4",
                deleted: false,
                ...(card.size !== null ? { size: card.size } : {}),
                ...(card.width !== null && card.height !== null ? { width: card.width, height: card.height } : {}),
              },
            ]}
          />
        ) : width > 0 ? (
          <View
            style={[styles.saving, box, { backgroundColor: colors.sunken, borderColor: colors.line }]}
            accessibilityRole="progressbar"
            accessibilityLiveRegion="polite"
          >
            <PixelOrbit color="sky" size={14} />
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.recording.saving")}
            </Text>
          </View>
        ) : null}
      </View>
      {ready ? (
        <Button
          variant="secondary"
          size="card"
          wide
          icon="download"
          label={t("mobile.phoneCall.recording.download")}
          loading={actions.busy === "download"}
          disabled={!detail || actions.busy !== null}
          onPress={() => void actions.download()}
        />
      ) : null}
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
  titleRow: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  title: { flex: 1, minWidth: 0 },
  saving: {
    borderRadius: SPACE[3],
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE[2],
  },
});
