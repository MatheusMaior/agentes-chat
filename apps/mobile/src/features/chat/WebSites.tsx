import type { LiveRun } from "@agenteschat/client";
import { webSites } from "@agenteschat/client/lib/web-sites";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { Text, useReducedMotion } from "@/ui";
import { FIELD_COLUMNS } from "@/ui/Composer";
import { SPACE } from "@/ui/rhythm";
import { SiteIcon } from "../shared/SiteIcon";
import { PAGE_UNDER_NAME } from "./logic";
import { useIsPage } from "./look";

const SITE_IN = FadeIn.duration(200);

/**
 * The sites an agent looked at so far, side by side under the line that says it works, on its words' column (the web's
 * `components/WebSites.tsx` is the same): each once, one that didn't open in quiet type where it was. On a page that
 * line names who speaks, and they stand where the reply's words will: on the page's margin, as far under the name. It
 * only grows until the reply takes the line's place, so nothing in it moves. Read as one by a screen reader.
 */
export function WebSites({ run }: { run: LiveRun }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const page = useIsPage();
  const { sites, more } = webSites(run);
  if (sites.length === 0) return null;
  const rest = more > 0 ? t("chat.webSites.more", { count: more }) : null;
  return (
    <View
      style={[styles.sites, page ? styles.page : styles.columns]}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${t("chat.webSites.label")}: ${[...sites.map((s) => s.name), rest].filter(Boolean).join(", ")}`}
    >
      {sites.map((s) => (
        <Animated.View key={s.name} entering={reduced ? undefined : SITE_IN} style={styles.site}>
          <View style={s.state === "failed" ? styles.failed : null}>
            <SiteIcon host={s.host} />
          </View>
          <Text variant="subhead" tone={s.state === "failed" ? "faint" : "ink2"} style={styles.name}>
            {s.name}
          </Text>
        </Animated.View>
      ))}
      {rest ? (
        <Text variant="subhead" tone="muted">
          {rest}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  sites: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE[4], rowGap: SPACE[1] },
  page: { paddingTop: PAGE_UNDER_NAME },
  // From the words' column (the line's own inset, face and gap) to its last word's edge.
  columns: {
    paddingTop: SPACE[1],
    paddingLeft: FIELD_COLUMNS.inset + FIELD_COLUMNS.button + FIELD_COLUMNS.gap,
    paddingRight: FIELD_COLUMNS.inset,
  },
  site: { flexDirection: "row", alignItems: "center", gap: SPACE[2], maxWidth: "100%" },
  name: { flexShrink: 1 },
  failed: { opacity: 0.5 },
});
