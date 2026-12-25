import {
  type CodingFile,
  type CodingSessionView,
  type CodingTask,
  linesOf,
  pullName,
  type Stretch,
  sessionApp,
  sessionChecks,
  sessionMs,
  sessionPlace,
  sessionSize,
  stretchText,
} from "@agenteschat/client";
import { durationText, formatInt } from "@agenteschat/client/lib/format";
import { useTranslation } from "react-i18next";
import { Linking, StyleSheet, View } from "react-native";
import { Icon, type IconName, PressScale, Text, TOUCH, useToast } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useColors, useNow } from "../../shared/hooks";
import { SessionLogo } from "./SessionLogo";

/** "+17 −5", inside a line of words or alone. */
export function LineCounts({ additions, deletions }: { additions: number; deletions: number }) {
  const { i18n } = useTranslation();
  const c = useColors();
  if (!additions && !deletions) return null;
  return (
    <Text variant="footnote" style={styles.counts}>
      {additions > 0 ? (
        <Text variant="footnote" style={{ color: c.ok }}>{`+${formatInt(i18n.language, additions)}`}</Text>
      ) : null}
      {additions > 0 && deletions > 0 ? " " : null}
      {deletions > 0 ? (
        <Text variant="footnote" style={{ color: c.danger }}>{`−${formatInt(i18n.language, deletions)}`}</Text>
      ) : null}
    </Text>
  );
}

/** Where the work is or, with a finger on the trace, what that moment holds. */
export function SessionPlace({ task, peek }: { task: CodingTask; peek?: Stretch | null }) {
  const { t, i18n } = useTranslation();
  return (
    <View style={styles.place}>
      <SessionLogo app={sessionApp(task)} label={sessionApp(task).name} />
      <Text variant="footnote" tone={peek ? "ink" : "muted"} numberOfLines={1} style={styles.shrink}>
        {peek ? stretchText(t, i18n.language, peek) : sessionPlace(task)}
      </Text>
      {peek ? <LineCounts {...linesOf(peek.steps)} /> : null}
    </View>
  );
}

export function SessionTime({ session, data }: { session: CodingSessionView; data: CodingTask }) {
  const { t } = useTranslation();
  const now = useNow(session.live ? 1000 : 3_600_000);
  const ms = sessionMs(data, session.steps, now);
  return ms === null ? null : (
    <Text variant="footnote" style={styles.counts}>
      {durationText(t, ms)}
    </Text>
  );
}

const CHECK_ICON = {
  merged: "checks",
  passed: "check",
  pending: "clock",
  failed: "x",
} as const satisfies Record<string, IconName>;

export function ChecksFact({ task }: { task: CodingTask }) {
  const { t } = useTranslation();
  const c = useColors();
  const checks = sessionChecks(t, task);
  if (!checks) return null;
  if (checks.kind === "closed") return <Text variant="footnote">{checks.label}</Text>;
  const { kind, label } = checks;
  const color = kind === "failed" ? c.danger : kind === "pending" ? c.muted : c.ok;
  return (
    <View style={styles.fact}>
      <Icon name={CHECK_ICON[kind]} size={14} color={color} />
      <Text variant="footnote" style={{ color }}>
        {label}
      </Text>
    </View>
  );
}

export function PullFact({ url }: { url: string | null }) {
  const { t } = useTranslation();
  const c = useColors();
  const open = useOpenUrl();
  if (!url) return null;
  return (
    <PressScale
      haptic={false}
      fill={false}
      onPress={() => open(url)}
      accessibilityRole="link"
      hitSlop={(TOUCH - LINE) / 2}
      contentStyle={styles.fact}
    >
      <Icon name="gitPull" size={14} color={c.ink2} />
      <Text variant="footnote" tone="ink2" style={styles.link}>
        {pullName(t, url)}
      </Text>
    </PressScale>
  );
}

export function FilesFact({ task, files }: { task: CodingTask; files: readonly CodingFile[] }) {
  const { t } = useTranslation();
  const size = sessionSize(task, files);
  if (!size) return null;
  return (
    <View style={styles.fact}>
      {size.count ? <Text variant="footnote">{t("coding.session.files", { count: size.count })}</Text> : null}
      <LineCounts {...size} />
    </View>
  );
}

/** Opens an address outside the app, and says so when the phone can't. */
export function useOpenUrl() {
  const { t } = useTranslation();
  const toast = useToast();
  return (url: string) => void Linking.openURL(url).catch(() => toast({ title: t("mobile.app.failed"), icon: "x" }));
}

/** A line of facts, about. */
const LINE = 18;

export const factStyles = StyleSheet.create({
  /** Facts one after the other, wrapping between them. */
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE[3], rowGap: SPACE[1] },
});

const styles = StyleSheet.create({
  place: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  shrink: { flexShrink: 1 },
  fact: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  counts: { fontVariant: ["tabular-nums"] },
  link: { textDecorationLine: "underline" },
});
