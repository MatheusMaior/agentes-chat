import { loadStrings } from "@agenteschat/i18n/load";
import { type AppLocale, DEFAULT_LOCALE, LOCALE_CODES } from "@agenteschat/i18n/locale";
import { fillPluralGaps } from "@agenteschat/i18n/plurals";
import i18next, { type i18n as I18n, type InitOptions } from "i18next";
import { initReactI18next } from "react-i18next";
import type { Platform } from "../control/platform";
import { writePref } from "../prefs";
import type { DesktopTranslations } from "./keys.en";
import { deviceNameFrom, loadDesktopLocale, SITE_LOCALE_PREF, systemLocale } from "./strings";

export {
  type AppLocale,
  autoLocale,
  DEFAULT_LOCALE,
  detectedLocale,
  LOCALE_PREF,
  loadDesktopLocale,
  loadDesktopStrings,
  locales,
  pickLocale,
  SITE_LOCALE_PREF,
  systemLocale,
} from "./strings";

const options = (lng: AppLocale, device: string): InitOptions => ({
  lng,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: LOCALE_CODES,
  load: "currentOnly",
  interpolation: { escapeValue: false, defaultVariables: { device } },
  initAsync: false,
  returnNull: false,
});

const bundleFor = async (lng: AppLocale) => {
  const [shared, desktop] = await Promise.all([loadStrings[lng](), loadDesktopLocale(lng)]);
  return {
    bundle: { ...shared, desktop: fillPluralGaps(lng, desktop) },
    desktop,
  };
};

/** The app's instance with only `lng` and English (every key's fallback) loaded; English if `lng` can't load. */
export async function loadDesktopI18n(lng: AppLocale, platform: Platform): Promise<I18n> {
  const [en, own] = await Promise.all([
    bundleFor(DEFAULT_LOCALE),
    lng === DEFAULT_LOCALE ? null : bundleFor(lng).catch(() => null),
  ]);
  const use = own ? lng : DEFAULT_LOCALE;
  const device = deviceNameFrom(own ? own.desktop : en.desktop, en.desktop as DesktopTranslations, platform);
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({
    ...options(use, device),
    resources: {
      [DEFAULT_LOCALE]: { translation: en.bundle },
      ...(own ? { [lng]: { translation: own.bundle } } : {}),
    },
  });
  return instance;
}

/** The language picked last (a slower download of an earlier pick must not win). */
const wanted = new WeakMap<I18n, AppLocale>();

/** Shows `instance` in `lng`, with `{{device}}` in that language's words. */
export function switchDesktopLocale(instance: I18n, lng: AppLocale, platform: Platform) {
  wanted.set(instance, lng);
  const apply = (device: string) => {
    if (wanted.get(instance) !== lng) return;
    const interpolation = instance.options.interpolation;
    if (interpolation) interpolation.defaultVariables = { device };
    void instance.changeLanguage(lng);
    document.documentElement.lang = lng;
  };
  if (instance.hasResourceBundle(lng, "translation")) {
    void Promise.all([loadDesktopLocale(DEFAULT_LOCALE), loadDesktopLocale(lng)])
      .then(([en, own]) => apply(deviceNameFrom(own, en as DesktopTranslations, platform)))
      .catch(() => {});
    return;
  }
  void Promise.all([loadDesktopLocale(DEFAULT_LOCALE), bundleFor(lng)])
    .then(([en, loaded]) => {
      instance.addResourceBundle(lng, "translation", loaded.bundle);
      apply(deviceNameFrom(loaded.desktop, en as DesktopTranslations, platform));
    })
    .catch(() => {});
}

/**
 * The language the site says it shows (`this_mac` `locale`), kept for every window of the app: the others hear it
 * through `storage`, and `instance`, this window's, changes here, each only while no language is picked in settings.
 */
export function keepSiteLocale(instance: I18n, locale: AppLocale, platform: Platform) {
  writePref(SITE_LOCALE_PREF, locale);
  const now = systemLocale();
  if (instance.language !== now) switchDesktopLocale(instance, now, platform);
}
