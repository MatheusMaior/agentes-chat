import { type AppLocale, appLocale, DEFAULT_LOCALE, isAppLocale, readyLocales } from "@agenteschat/i18n/locale";
import type { LocaleStrings } from "@agenteschat/i18n/plurals";
import { deepMerge } from "@agenteschat/i18n/tree";
import type { Platform } from "../control/platform";
import type { DesktopTranslations } from "./keys.en";

export type { AppLocale };
export { DEFAULT_LOCALE };

/** This computer's choice in Preferences (`agentes.desktop.locale`, shared by every window): a code or "auto". */
export const LOCALE_PREF = "locale";

/**
 * The language the person reads the site in, as the site last said it (`this_mac` `locale`, main_window.rs): the app's
 * own windows follow it, like the account's, until a language is picked in the app's settings.
 */
export const SITE_LOCALE_PREF = "siteLocale";

/** The languages people can pick, each by its own name. */
export const locales = readyLocales().map((l) => ({ code: l.code, label: l.native }));

/** The system's languages (most preferred first) mapped to ours: "pt-PT" → pt-BR, "en-GB" → en, else English. */
export function pickLocale(tags: readonly (string | null | undefined)[]): AppLocale {
  return appLocale(tags) ?? DEFAULT_LOCALE;
}

export function detectedLocale(): AppLocale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  return pickLocale(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

/** One of the app's languages kept under `agentes.desktop.<pref>`, if one is. */
function storedLocale(pref: string): AppLocale | null {
  try {
    const raw = localStorage.getItem(`agentes.desktop.${pref}`);
    const choice = raw ? JSON.parse(raw) : null;
    return isAppLocale(choice) ? choice : null;
  } catch {
    // No storage: none.
    return null;
  }
}

/** With no language picked: the one the person reads the site in, else the system's. */
export function autoLocale(): AppLocale {
  return storedLocale(SITE_LOCALE_PREF) ?? detectedLocale();
}

/** The language picked in Preferences, else the site's, else the system's. */
export function systemLocale(): AppLocale {
  return storedLocale(LOCALE_PREF) ?? autoLocale();
}

const desktopLoaders: Record<AppLocale, () => Promise<LocaleStrings>> = {
  en: () => import("./keys.en").then((m) => m.desktopEn),
  "pt-BR": () => import("./keys.pt-BR").then((m) => m.desktopPtBR),
  es: () => import("./locales/es.json").then((m) => m.default),
  fr: () => import("./locales/fr.json").then((m) => m.default),
  de: () => import("./locales/de.json").then((m) => m.default),
  it: () => import("./locales/it.json").then((m) => m.default),
  nl: () => import("./locales/nl.json").then((m) => m.default),
  ja: () => import("./locales/ja.json").then((m) => m.default),
  ko: () => import("./locales/ko.json").then((m) => m.default),
  "zh-Hans": () => import("./locales/zh-Hans.json").then((m) => m.default),
  id: () => import("./locales/id.json").then((m) => m.default),
  tr: () => import("./locales/tr.json").then((m) => m.default),
  pl: () => import("./locales/pl.json").then((m) => m.default),
  ru: () => import("./locales/ru.json").then((m) => m.default),
};

/** Dynamic imports cache the module. A failed request can be retried on a later language change. */
export function loadDesktopLocale(lng: AppLocale): Promise<LocaleStrings> {
  return desktopLoaders[lng]();
}

/** Loads one language's desktop strings with English fallback (used by cover.html without i18next or React). */
export async function loadDesktopStrings(lng: AppLocale): Promise<DesktopTranslations> {
  const [en, own] = await Promise.all([
    loadDesktopLocale(DEFAULT_LOCALE),
    lng === DEFAULT_LOCALE ? null : loadDesktopLocale(lng).catch(() => null),
  ]);
  return (own ? deepMerge(en, own) : en) as DesktopTranslations;
}

/** Device name (`Mac`, `PC`, `computer`) resolved from already-loaded desktop strings. */
export function deviceNameFrom(strings: LocaleStrings, en: DesktopTranslations, platform: Platform): string {
  const device = (strings as Partial<DesktopTranslations>).device;
  return device?.[platform] ?? en.device[platform];
}
