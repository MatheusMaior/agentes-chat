import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  autoLocale,
  createDesktopI18n,
  keepSiteLocale,
  LOCALE_PREF,
  SITE_LOCALE_PREF,
  systemLocale,
} from "../src/i18n";

const pref = (key: string) => `agentes.desktop.${key}`;

/** Waits for the language change, which loads that language's strings first. */
async function speaks(instance: { language: string }, lng: string) {
  const end = performance.now() + 5_000;
  while (instance.language !== lng && performance.now() < end) await new Promise((r) => setTimeout(r, 10));
  expect(instance.language).toBe(lng);
}

afterEach(() => localStorage.clear());

test("the app's windows speak as the site does while no language is picked in its settings", async () => {
  expect(systemLocale()).toBe("en");
  const i18n = createDesktopI18n("en", "mac");
  keepSiteLocale(i18n, "pt-BR", "mac");
  expect(localStorage.getItem(pref(SITE_LOCALE_PREF))).toBe('"pt-BR"');
  expect([systemLocale(), autoLocale()]).toEqual(["pt-BR", "pt-BR"]);
  await speaks(i18n, "pt-BR");
  expect(document.documentElement.lang).toBe("pt-BR");
});

test("a language picked in the app's settings wins; Automatic follows the site again", async () => {
  const i18n = createDesktopI18n("de", "mac");
  localStorage.setItem(pref(LOCALE_PREF), '"de"');
  keepSiteLocale(i18n, "es", "mac");
  expect(systemLocale()).toBe("de");
  expect(autoLocale()).toBe("es");
  await new Promise((r) => setTimeout(r, 50));
  expect(i18n.language).toBe("de");
  localStorage.setItem(pref(LOCALE_PREF), '"auto"');
  expect(systemLocale()).toBe("es");
});
