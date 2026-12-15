import type { ArtifactDetail } from "@agenteschat/client";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { CHROME_MAX_SCALE, Icon, PressScale, Text, TOUCH, useFontScale, useTheme } from "@/ui";
import { FileTalkLine } from "../live-files/talk/TalkLine";
import { pageStep, viewerToolbar } from "./logic";

const MAX_WIDTH = 560;

/** Media pages turn sideways over a dark backdrop. PDFs scroll vertically over the document's own surface. */
export function ViewerToolbar({
  file,
  index,
  count,
  width,
  onTurn,
  media,
}: {
  file: ArtifactDetail | undefined;
  index: number;
  count: number;
  width: number;
  onTurn: (page: number) => void;
  media?: { onLine: () => void; share: ReactNode };
}) {
  const { t } = useTranslation();
  const { colors, shadows } = useTheme();
  const scale = Math.min(useFontScale(), CHROME_MAX_SCALE);
  const place = (page: number) => t("mobile.files.place", { index: page, count });
  const pageLabel = (at: number) => t("mobile.files.talk.pdfPage", { page: at + 1, count });
  const paging = count > 1;
  const { counter, talk } = viewerToolbar(
    Math.min(MAX_WIDTH, width),
    TOUCH,
    paging ? place(count) : "",
    scale,
    !!media,
  );
  const lifted = !media && { boxShadow: shadows.e1 };
  return (
    <View style={styles.tools}>
      {paging ? (
        <View style={[styles.group, { backgroundColor: colors.glassSolid }, lifted]}>
          <Step
            icon={media ? "left" : "up"}
            label={media ? t("mobile.files.previous") : pageLabel(Math.max(0, index - 1))}
            page={pageStep(index, -1, count)}
            onTurn={onTurn}
          />
          <Text
            variant="footnote"
            tone="ink"
            accessibilityLiveRegion="polite"
            accessibilityLabel={media ? place(index + 1) : pageLabel(index)}
            numberOfLines={1}
            adjustsFontSizeToFit
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={[styles.counter, { width: counter }]}
          >
            {place(index + 1)}
          </Text>
          <Step
            icon={media ? "right" : "down"}
            label={media ? t("mobile.files.next") : pageLabel(Math.min(count - 1, index + 1))}
            page={pageStep(index, 1, count)}
            onTurn={onTurn}
          />
        </View>
      ) : null}
      {media || file ? (
        <View style={[styles.conversation, lifted]}>
          {file ? <FileTalkLine file={file} viewer={talk} {...(media && { onOpen: media.onLine })} /> : null}
        </View>
      ) : null}
      {media?.share}
    </View>
  );
}

/** Keep both hit targets in place when the first or last page is reached. */
function Step({
  icon,
  label,
  page,
  onTurn,
}: {
  icon: "left" | "right" | "up" | "down";
  label: string;
  page: number | null;
  onTurn: (page: number) => void;
}) {
  const { colors } = useTheme();
  return (
    <PressScale
      to={0.88}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: page === null }}
      disabled={page === null}
      onPress={() => {
        if (page !== null) onTurn(page);
      }}
      style={[styles.round, page === null && styles.dimmed]}
      contentStyle={styles.center}
    >
      <Icon name={icon} size={18} color={colors.ink} weight="semibold" />
    </PressScale>
  );
}

const styles = StyleSheet.create({
  tools: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    maxWidth: MAX_WIDTH,
    width: "100%",
    alignSelf: "center",
  },
  group: { flexDirection: "row", alignItems: "center", height: TOUCH, borderRadius: TOUCH / 2 },
  round: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2 },
  center: { alignItems: "center", justifyContent: "center" },
  conversation: { flex: 1, minWidth: TOUCH, borderRadius: TOUCH / 2 },
  counter: { textAlign: "center", fontWeight: "600", fontVariant: ["tabular-nums"] },
  dimmed: { opacity: 0.36 },
});
