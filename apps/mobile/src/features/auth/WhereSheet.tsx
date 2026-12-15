import { CLOUD_SERVER, helpUrl } from "@agenteschat/client/lib/server";
import { DOWNLOAD_URL } from "@agenteschat/i18n/docs";
import type { Hosting } from "@agenteschat/ui/sky/team";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { setServer } from "@/lib/server";
import { useOnCloud } from "@/ui/auth/ServerLine";
import { Button } from "@/ui/Button";
import { haptics } from "@/ui/haptics";
import { router } from "@/ui/navigation";
import { SheetScreen } from "@/ui/SheetScreen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { openPage } from "../ai/parts";
import { whereAction } from "./where";

/** One option: its name and pill (what it costs shows: the Cloud's plan, the own server free), and its one line. No radio dot. */
function Option({ hosting, on, onPress }: { hosting: Hosting; on: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  const { colors, fieldEdges } = useTheme();
  const cloud = hosting === "cloud";
  return (
    <Pressable
      onPress={() => {
        // A new choice ticks, as the system's pickers do; the one already chosen gives nothing.
        if (!on) haptics.selection();
        onPress();
      }}
      accessibilityRole="radio"
      accessibilityState={{ selected: on }}
      style={({ pressed }) => [
        styles.option,
        { backgroundColor: colors.raised, borderColor: on ? colors.ink : colors.outline },
        on ? styles.optionOn : fieldEdges?.border,
        pressed && !on ? styles.pressed : null,
      ]}
    >
      <View style={styles.optionHead}>
        <Text variant="callout" style={styles.optionName}>
          {t(`hosting.${hosting}.name`)}
        </Text>
        <View style={[styles.pill, { backgroundColor: cloud ? colors.agentSoft : colors.chip }]}>
          <Text variant="caption" style={[styles.pillText, { color: cloud ? colors.agent : colors.muted }]}>
            {t(cloud ? "hosting.recommended" : "hosting.free")}
          </Text>
        </View>
      </View>
      <Text variant="footnote" tone="muted">
        {t(`hosting.${hosting}.short`)}
      </Text>
      {cloud ? <Text variant="caption">{t("hosting.cloud.price")}</Text> : null}
    </Pressable>
  );
}

/**
 * "Onde fica o seu workspace?" (the web's sheet, from the sign-in's Trocar): the Cloud chosen and recommended, one's
 * own server free beside it, each said by what it takes on. One's own server goes to its address screen (which scans
 * a QR code too); "Don't have one yet?" lists the two ways to have one, and a way back to the Cloud (`get`: opened
 * there, from the sign-in's menu). The Cloud goes back to it.
 */
export function WhereSheet({ get = false }: { get?: boolean }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const onCloud = useOnCloud();
  // From the sign-in's menu, "Ter o seu servidor": open on the ways to have one, one's own server picked.
  const [pick, setPick] = useState<Hosting>(get ? "own" : onCloud ? "cloud" : "own");
  const [getting, setGetting] = useState(get);
  const go = () => {
    const action = whereAction(pick, onCloud);
    if (action === "address") return router.replace("/server");
    if (action === "cloud") void setServer(CLOUD_SERVER);
    router.back();
  };
  return (
    <SheetScreen fit>
      <Text variant="title" accessibilityRole="header">
        {t("hosting.title")}
      </Text>
      <View accessibilityRole="radiogroup" style={styles.options}>
        {(["cloud", "own"] as const).map((h) => (
          <Option key={h} hosting={h} on={pick === h} onPress={() => setPick(h)} />
        ))}
      </View>
      {pick === "own" ? (
        getting ? (
          <View style={[styles.get, { borderColor: colors.line }]}>
            <Text variant="label">{t("hosting.get.server")}</Text>
            <Text variant="footnote" tone="muted">
              {t("hosting.get.serverText")}
            </Text>
            <Button
              variant="secondary"
              size="sm"
              label={t("hosting.get.serverAction")}
              onPress={() => openPage(helpUrl("install-on-a-server", i18n.language))}
            />
            <Text variant="label" style={styles.getNext}>
              {t("hosting.get.here")}
            </Text>
            <Text variant="footnote" tone="muted">
              {t("hosting.get.hereText")}
            </Text>
            <View style={styles.getActs}>
              <Button
                variant="secondary"
                size="sm"
                label={t("hosting.get.download")}
                onPress={() => openPage(DOWNLOAD_URL)}
              />
              <Button
                variant="secondary"
                size="sm"
                label={t("hosting.get.how")}
                onPress={() => openPage(helpUrl("run-on-your-computer", i18n.language))}
              />
            </View>
            <Pressable
              onPress={() => {
                setGetting(false);
                setPick("cloud");
              }}
              accessibilityRole="button"
              hitSlop={12}
              style={({ pressed }) => [styles.getNext, pressed && styles.pressed]}
            >
              <Text variant="footnote" tone="muted">
                {t("hosting.get.foot")}{" "}
                <Text variant="footnote" tone="ink2" style={styles.bold}>
                  {t("hosting.get.footLink")}
                </Text>
              </Text>
            </Pressable>
          </View>
        ) : (
          <Pressable
            onPress={() => setGetting(true)}
            accessibilityRole="button"
            hitSlop={12}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text variant="footnote" tone="muted">
              {t("hosting.own.none")}{" "}
              <Text variant="footnote" tone="ink2" style={styles.bold}>
                {t("hosting.own.noneLink")}
              </Text>
            </Text>
          </Pressable>
        )
      ) : null}
      <Button
        variant="primary"
        wide
        label={pick === "cloud" ? t("hosting.cloud.enter") : t("hosting.own.connect")}
        onPress={go}
      />
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  options: { gap: 8 },
  option: { borderRadius: 14, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  optionOn: { borderWidth: 1.5 },
  optionHead: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  optionName: { fontWeight: "600", flexShrink: 1 },
  pill: { marginLeft: "auto", height: 22, paddingHorizontal: 8, borderRadius: 11, justifyContent: "center" },
  pillText: { fontWeight: "600" },
  bold: { fontWeight: "600" },
  get: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 4 },
  getNext: { marginTop: 12 },
  getActs: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  pressed: { opacity: 0.6 },
});
