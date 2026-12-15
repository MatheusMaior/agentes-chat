import { SOUND_VOLUMES, type SoundVolume } from "@agenteschat/client/lib/sounds";
import { useTranslation } from "react-i18next";
import { type SoundChoice, setSoundChoice, setSoundVolume, useSoundChoice, useSoundPrefs } from "@/lib/sounds";
import { type ThemePreference, useTheme } from "@/ui";
import { pickOne } from "../shared/PickerSheet";
import { useSoundLabel } from "./PreferencePages";

/**
 * Sons (its style and volume) and Aparência, a few fixed choices each, change through the app's picker (the one in use checked), with no
 * screen of their own: from their rows in Você, and from a setting found by the search. Their values, as the rows
 * show them.
 */
export function useMePickers() {
  const { t } = useTranslation();
  const theme = useTheme();
  const sounds = useSoundChoice();
  const { volume } = useSoundPrefs();
  const styleLabel = useSoundLabel();
  const pickSound = () => {
    const choices: SoundChoice[] = ["tactile", "sky", "pixel", "off"];
    void pickOne({
      title: t("mobile.me.sounds"),
      value: sounds,
      options: choices.map((choice) => ({
        key: choice,
        label: choice === "off" ? t("mobile.me.soundsOff") : styleLabel(choice),
      })),
    }).then((key) => {
      if (key) setSoundChoice(key as SoundChoice);
    });
  };
  const pickVolume = () => {
    void pickOne({
      title: t("settings.sounds.volume"),
      value: volume,
      options: SOUND_VOLUMES.map((v) => ({ key: v, label: t(VOLUME_LABEL[v]) })),
    }).then((key) => {
      if (key) setSoundVolume(key as SoundVolume);
    });
  };
  const pickTheme = () => {
    const choices: ThemePreference[] = ["system", "light", "dark"];
    void pickOne({
      title: t("mobile.me.appearance"),
      value: theme.preference,
      options: choices.map((choice) => ({ key: choice, label: t(`mobile.theme.${choice}`) })),
    }).then((key) => {
      if (key) theme.setPreference(key as ThemePreference);
    });
  };
  return {
    pickSound,
    pickVolume,
    pickTheme,
    soundValue: sounds === "off" ? t("mobile.me.soundsOff") : styleLabel(sounds),
    volumeValue: t(VOLUME_LABEL[volume]),
    themeValue: t(`mobile.theme.${theme.preference}`),
  };
}

const VOLUME_LABEL = {
  quiet: "settings.sounds.volumeQuiet",
  normal: "settings.sounds.volumeNormal",
  loud: "settings.sounds.volumeLoud",
} as const satisfies Record<SoundVolume, string>;
