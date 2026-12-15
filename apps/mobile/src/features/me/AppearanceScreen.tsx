import { PHONE_APP_ICON } from "@agenteschat/client/lib/app-icons";
import { SOUND_GROUPS } from "@agenteschat/client/lib/sounds";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { setSoundGroupOn, useSoundChoice, useSoundPrefs } from "@/lib/sounds";
import { useOrg } from "@/providers/org";
import { GroupedHeader, GroupedList, GroupedRow, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { AppIconPicture, useAppIconName } from "./AppIconPage";
import { useAppIcon } from "./app-icon";
import { Page } from "./parts";
import { useMePickers } from "./pickers";

/**
 * Aparência, pushed from Você: how the app looks and sounds on this phone and how conversations read, in one place, so
 * Você's preferences stay a short list. Theme and Sounds change in their row's menu (Sounds' kinds by their switch); the
 * others push their page.
 */
export function AppearancePage() {
  const { t } = useTranslation();
  const org = useOrg();
  const theme = useTheme();
  const appIcon = useAppIcon();
  const appIconName = useAppIconName(appIcon.icon ?? PHONE_APP_ICON);
  const { pickSound, pickVolume, pickTheme, soundValue, volumeValue, themeValue } = useMePickers();
  const sounds = useSoundChoice();
  const prefs = useSoundPrefs();
  const silent = sounds === "off";
  const push = (href: string) => () => router.push(href as never);
  return (
    <Page title={t("mobile.me.appearance")}>
      <View style={styles.gap} />
      <GroupedList>
        <GroupedRow
          icon={theme.scheme === "dark" ? "moon" : "sun"}
          label={t("shell.theme")}
          value={themeValue}
          menu
          onPress={pickTheme}
        />
        {/* The app icon (ADR 0179): only where this build carries the others. */}
        {appIcon.supported && appIcon.icon ? (
          <GroupedRow
            leading={<AppIconPicture icon={appIcon.icon} />}
            label={t("appIcon.title")}
            value={appIconName}
            chevron
            onPress={push("/me/app-icon")}
          />
        ) : null}
        {org.org ? (
          <GroupedRow icon="text" label={t("settings.account.chat.title")} chevron onPress={push("/me/chat-look")} />
        ) : null}
        {org.org ? (
          <GroupedRow
            icon="agent"
            label={t("mobile.me.agentStyle")}
            value={
              org.org.agentStyle === "technical"
                ? t("settings.account.agentStyleTechnical")
                : t("settings.account.agentStyleSimple")
            }
            chevron
            onPress={push("/me/agent-style")}
          />
        ) : null}
        {/* What Conversas shows and in what order, kept on this phone (`useHomeLayout`). */}
        <GroupedRow icon="filter" label={t("mobile.homeLayout.title")} chevron onPress={push("/me/home-layout")} />
      </GroupedList>
      {/* Sons, kept on this phone (ADR 0070): the style (or none), how loud, and each kind on or off. */}
      <GroupedHeader>{t("settings.sounds.title")}</GroupedHeader>
      <GroupedList>
        <GroupedRow label={t("settings.sounds.style")} value={soundValue} menu onPress={pickSound} />
        <GroupedRow
          label={t("settings.sounds.volume")}
          value={volumeValue}
          menu
          disabled={silent}
          onPress={pickVolume}
        />
        {SOUND_GROUPS.map((group) => {
          const on = !silent && !prefs.off.includes(group);
          return (
            <GroupedRow
              key={group}
              label={t(`settings.sounds.group.${group}`)}
              toggle={on}
              disabled={silent}
              onPress={() => setSoundGroupOn(group, !on)}
            />
          );
        })}
      </GroupedList>
    </Page>
  );
}

const styles = StyleSheet.create({
  gap: { height: 16 },
});
