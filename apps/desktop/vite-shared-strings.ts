import { readFile } from "node:fs/promises";
import { en } from "@agenteschat/i18n/en";
import type { LocaleStrings } from "@agenteschat/i18n/plurals";
import { ptBR } from "@agenteschat/i18n/pt-BR";
import type { Plugin } from "vite";

// The app layer, popover and notch use these shared groups in addition to their own desktop strings.
// Keep whole groups, including the keys constructed by helpers, every plural form and errorText's
// translations of server codes. The workspace itself loads its own complete languages from the server.
const groups = [
  "agentPackage",
  "agentPage",
  "aiAccounts",
  "audience",
  "auth",
  "brain",
  "browser",
  "call",
  "callMeeting",
  "channel",
  "chat",
  "coding",
  "common",
  "computerSetup",
  "connectAi",
  "dashboards",
  "database",
  "devices",
  "emailUndo",
  "errors",
  "filters",
  "format",
  "githubApp",
  "jev",
  "limits",
  "machines",
  "mail",
  "meetingGoogle",
  "newAgent",
  "oauthReturn",
  "plugins",
  "presence",
  "publicLink",
  "resetOrg",
  "run",
  "settings",
  "shell",
  "signIns",
  "standing",
  "talkAsk",
  "vault",
  "voice",
  "widgets",
  "wiki",
  "work",
] satisfies (keyof typeof en)[];
const keep = new Set<string>(groups);

export const desktopShared = (tree: LocaleStrings): LocaleStrings =>
  Object.fromEntries(Object.entries(tree).filter(([group]) => keep.has(group)));

/** A new dependency can introduce shared words, even if no window calls t() with the key directly. */
export function missingGroup(source: string): string | undefined {
  const all: LocaleStrings = en;
  for (const [, group, key] of source.matchAll(/["'`]([a-zA-Z]\w*)\.(\w+|(?=\$\{))/g)) {
    if (!group || group === "desktop" || keep.has(group) || !Object.hasOwn(all, group)) continue;
    const section = all[group];
    // A server code like "calendar.not_found" can share a prefix with a translation.
    if (
      section &&
      typeof section !== "string" &&
      (!key || Object.hasOwn(section, key) || Object.hasOwn(section, `${key}_other`))
    )
      return group;
  }
}

/** Keep the normal per-language imports and fallback order. Only the desktop build's shared data changes. */
export function desktopLanguages(): Plugin {
  return {
    name: "agentes:desktop-languages",
    apply: "build",
    enforce: "pre",
    async load(id) {
      const match = /\/packages\/i18n\/src\/(?:locales\/[\w-]+\.json|(en|pt-BR)\.ts)$/.exec(id.replaceAll("\\", "/"));
      if (!match) return;
      if (match[1]) {
        const english = match[1] === "en";
        return `export const ${english ? "en" : "ptBR"} = ${JSON.stringify(desktopShared(english ? en : ptBR))};`;
      }
      return JSON.stringify(desktopShared(JSON.parse(await readFile(id, "utf8"))));
    },
    generateBundle(_, bundle) {
      for (const out of Object.values(bundle)) {
        if (out.type !== "chunk" || out.facadeModuleId?.replaceAll("\\", "/").includes("/i18n/")) continue;
        const missing = missingGroup(out.code);
        if (missing)
          this.error(`Include the shared "${missing}" strings used by ${out.fileName} in the desktop build.`);
      }
    },
  };
}
