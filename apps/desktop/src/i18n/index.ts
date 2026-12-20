import { resources as shared } from "@agenteschat/i18n";
import { type AppLocale, DEFAULT_LOCALE, isAppLocale, LOCALE_CODES } from "@agenteschat/i18n/locale";
import { fillPluralGaps, type LocaleStrings } from "@agenteschat/i18n/plurals";
import { deepMerge } from "@agenteschat/i18n/tree";
import i18next, { type i18n as I18n, type InitOptions } from "i18next";
import { initReactI18next } from "react-i18next";
import type { Platform } from "../control/platform";
import { type DesktopTranslations, desktopEn } from "./keys.en";
import { desktopPtBR } from "./keys.pt-BR";
import de from "./locales/de.json";
import es from "./locales/es.json";
import fr from "./locales/fr.json";
import id from "./locales/id.json";
import it from "./locales/it.json";
import ja from "./locales/ja.json";
import ko from "./locales/ko.json";
import nl from "./locales/nl.json";
import pl from "./locales/pl.json";
import ru from "./locales/ru.json";
import tr from "./locales/tr.json";
import zhHans from "./locales/zh-Hans.json";
import { systemLocale } from "./strings";

export {
  type AppLocale,
  autoLocale,
  DEFAULT_LOCALE,
  detectedLocale,
  keepSiteLocale,
  LOCALE_PREF,
  loadDesktopI18n,
  loadDesktopLocale,
  loadDesktopStrings,
  locales,
  pickLocale,
  SITE_LOCALE_PREF,
  switchDesktopLocale,
  systemLocale,
} from "./runtime";

// All desktop strings loaded synchronously (tests, stories and tooling). Production webviews import `./runtime` or
// `./strings` so each locale loads on demand in its own chunk.
export const DESKTOP_STRINGS: Record<AppLocale, LocaleStrings> = {
  en: desktopEn,
  "pt-BR": desktopPtBR,
  es,
  fr,
  de,
  it,
  nl,
  ja,
  ko,
  "zh-Hans": zhHans,
  id,
  tr,
  pl,
  ru,
};

/** A language's desktop strings with English under every key it lacks (tests and stories). */
export const desktopStrings = (lng: AppLocale): DesktopTranslations => deepMerge(desktopEn, DESKTOP_STRINGS[lng]);

/**
 * The shared resources (locale → namespace → strings) with the app's own strings under `desktop`
 * in every namespace, so `t("desktop.tray.now")` works next to the shared keys.
 */
export function withDesktopKeys(resources: Record<string, Record<string, object>>) {
  const out: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const [locale, namespaces] of Object.entries(resources)) {
    const desktop = isAppLocale(locale) ? fillPluralGaps(locale, DESKTOP_STRINGS[locale]) : {};
    const merged: Record<string, Record<string, unknown>> = {};
    for (const [ns, strings] of Object.entries(namespaces)) merged[ns] = { ...(strings as object), desktop };
    out[locale] = merged;
  }
  return out;
}

/** This computer's name in `lng` ("Mac", "PC", "computador"). */
export const deviceName = (lng: AppLocale, platform: Platform) => desktopStrings(lng).device[platform];

/** `{{device}}` is filled in for every string, so callers never pass it. */
const options = (lng: AppLocale, platform: Platform): InitOptions => ({
  lng,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: LOCALE_CODES,
  load: "currentOnly",
  interpolation: { escapeValue: false, defaultVariables: { device: deviceName(lng, platform) } },
  initAsync: false,
  returnNull: false,
});

/** An instance with every language loaded at once (tests). */
export function createDesktopI18n(lng: AppLocale = systemLocale(), platform: Platform = "mac"): I18n {
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({ ...options(lng, platform), resources: withDesktopKeys(shared) });
  return instance;
}
