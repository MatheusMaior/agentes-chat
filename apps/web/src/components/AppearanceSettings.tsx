import { useSetChatPrefs } from "@agenteschat/client";
import {
  agentListOf,
  CHAT_AGENT_LISTS,
  CHAT_LIST_STYLES,
  type ChatAgentList,
  type ChatListStyle,
  listStyleOf,
} from "@agenteschat/client/lib/chat-look";
import { SOUND_GROUPS, SOUND_VOLUMES, type SoundVolume } from "@agenteschat/client/lib/sounds";
import { Card, CardHeader, Disclosure, Segmented, SettingRow, SettingRows, Switch } from "@agenteschat/ui";
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { AppIconDialog, AppIconPicture, useAppIcon, useAppIconName } from "@/components/AppIconPicker";
import { ChatLookSettings } from "@/components/ChatLookSettings";
import { useOrg } from "@/components/org-context";
import { picksAppIcon } from "@/lib/app-icon";
import { type MenuLook, menuLook, onMenuLookChange, setMenuLook } from "@/lib/context-menu";
import { inDesktopApp } from "@/lib/desktop";
import {
  onSoundChoiceChange,
  type SoundChoice,
  setSoundChoice,
  setSoundGroupOn,
  setSoundVolume,
  soundChoice,
  soundPrefs,
} from "@/lib/sounds";
import { type ThemePreference, useTheme } from "@/lib/theme";
import { useToast } from "@/lib/toast";

/**
 * Configurações › Aparência (ADR 0159 addendum of 2026-12-13): every choice of how the app and conversations look to
 * me, in one place, one control each, as the phone's Você › Aparência. What this device keeps for itself (theme, the app
 * icon of ADR 0179, the desktop app's menus), its sounds, then how conversations read on every device, then the
 * sidebar's list.
 */
export function AppearanceSection() {
  return (
    <>
      <DeviceLook />
      <SoundSettings />
      <ChatLookSettings />
      <SidebarLook />
    </>
  );
}

/** Neste aparelho: kept in this browser or app alone. */
function DeviceLook() {
  const { t } = useTranslation();
  const theme = useTheme();
  const look = useSyncExternalStore(onMenuLookChange, menuLook, () => "ours" as const);
  const icon = useAppIcon();
  const iconName = useAppIconName(icon);
  const [iconPicker, setIconPicker] = useState(false);
  return (
    <Card aria-labelledby="look-device">
      <CardHeader id="look-device" title={t("settings.account.device")} />
      <SettingRows>
        <SettingRow id="look-theme" title={t("shell.theme")}>
          <Segmented
            size="sm"
            label={t("shell.theme")}
            value={theme.preference}
            onValueChange={(v) => theme.setPreference(v as ThemePreference)}
            options={[
              { value: "system", label: t("shell.themeSystem") },
              { value: "light", label: t("shell.themeLight") },
              { value: "dark", label: t("shell.themeDark") },
            ]}
          />
        </SettingRow>
        {picksAppIcon() && (
          <SettingRow
            id="look-app-icon"
            lead={<AppIconPicture pick={icon} className="app-icon-pic--row" />}
            title={t("appIcon.title")}
            value={iconName}
            onOpen={() => setIconPicker(true)}
          />
        )}
        {inDesktopApp() && (
          <SettingRow id="look-menus" title={t("contextMenu.look")}>
            <Segmented
              size="sm"
              label={t("contextMenu.look")}
              value={look}
              onValueChange={(v) => setMenuLook(v as MenuLook)}
              options={[
                { value: "ours", label: t("contextMenu.lookOurs") },
                { value: "system", label: t("contextMenu.lookSystem") },
              ]}
            />
          </SettingRow>
        )}
      </SettingRows>
      <AppIconDialog open={iconPicker} onClose={() => setIconPicker(false)} />
    </Card>
  );
}

/**
 * Sons, kept on this device (ADR 0070): the style (or none), how loud, and, folded, each kind on or off. Off, the rest stays in
 * sight, shown and not changed.
 */
function SoundSettings() {
  const { t } = useTranslation();
  const style = useSyncExternalStore(onSoundChoiceChange, soundChoice, soundChoice);
  const prefs = useSyncExternalStore(onSoundChoiceChange, soundPrefs, soundPrefs);
  const off = style === "off";
  return (
    <Card aria-labelledby="look-sounds">
      <CardHeader id="look-sounds" title={t("settings.sounds.title")} />
      <SettingRows>
        <SettingRow id="look-sound-style" title={t("settings.sounds.style")}>
          <Segmented
            size="sm"
            label={t("settings.sounds.style")}
            value={style}
            onValueChange={(v) => setSoundChoice(v as SoundChoice)}
            options={[
              { value: "tactile", label: t("shell.soundTactile") },
              { value: "sky", label: t("shell.soundSky") },
              { value: "pixel", label: t("shell.soundPixel") },
              { value: "off", label: t("shell.soundOff") },
            ]}
          />
        </SettingRow>
        <SettingRow id="look-sound-volume" title={t("settings.sounds.volume")}>
          <Segmented
            size="sm"
            label={t("settings.sounds.volume")}
            value={prefs.volume}
            disabled={off}
            onValueChange={(v) => setSoundVolume(v as SoundVolume)}
            options={SOUND_VOLUMES.map((v) => ({ value: v, label: t(VOLUME_LABEL[v]) }))}
          />
        </SettingRow>
      </SettingRows>
      <Disclosure summary={t("settings.sounds.which")}>
        <SettingRows>
          {SOUND_GROUPS.map((group) => (
            <SettingRow key={group} id={`look-sound-${group}`} title={t(`settings.sounds.group.${group}`)}>
              <Switch
                checked={!off && !prefs.off.includes(group)}
                disabled={off}
                onCheckedChange={(on) => setSoundGroupOn(group, on)}
              />
            </SettingRow>
          ))}
        </SettingRows>
      </Disclosure>
    </Card>
  );
}

const VOLUME_LABEL = {
  quiet: "settings.sounds.volumeQuiet",
  normal: "settings.sounds.volumeNormal",
  loud: "settings.sounds.volumeLoud",
} as const satisfies Record<SoundVolume, string>;

/**
 * Barra lateral: how its list of people and agents reads (the last message under each name, or one line) and where it
 * lists agents. The same choices in either workspace mode: the mode picks defaults, never takes a look away.
 */
function SidebarLook() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const set = useSetChatPrefs(org.id);
  const toast = useToast();
  const prefs = org.chatPrefs;
  const save = (patch: Parameters<typeof set.mutate>[0]) =>
    set.mutate(patch, { onError: () => toast.show(t("settings.account.activityFailed")) });
  return (
    <Card aria-labelledby="look-sidebar">
      <CardHeader id="look-sidebar" title={t("settings.account.chat.sidebar")} />
      <SettingRows>
        <SettingRow id="look-list" title={t("settings.account.chat.list")} hint={t("settings.account.chat.listHelp")}>
          <Segmented
            size="sm"
            label={t("settings.account.chat.list")}
            value={listStyleOf(prefs)}
            onValueChange={(v) => save({ listStyle: v as ChatListStyle })}
            options={CHAT_LIST_STYLES.map((v) => ({ value: v, label: t(`settings.account.chat.list_${v}`) }))}
          />
        </SettingRow>
        <SettingRow
          id="look-agents"
          title={t("settings.account.chat.agents")}
          hint={t("settings.account.chat.agentsHelp")}
        >
          <Segmented
            size="sm"
            label={t("settings.account.chat.agents")}
            value={agentListOf(prefs)}
            onValueChange={(v) => save({ agentList: v as ChatAgentList })}
            options={CHAT_AGENT_LISTS.map((v) => ({ value: v, label: t(`settings.account.chat.agents_${v}`) }))}
          />
        </SettingRow>
      </SettingRows>
    </Card>
  );
}
