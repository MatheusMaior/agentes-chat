import { Icon, type IconName, matchesWords, SearchSuggest } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../../app";
import { homeServer } from "../../control/server";
import { orgName } from "../../control/store";
import { useLocalServer } from "../../hooks";
import type { LayerSection } from "../../host/types";
import { OrgTile } from "../../ui/bits";
import { ESSENTIAL_TITLE, essentialRows } from "./AlwaysOn";
import type { SettingsContext } from "./Settings";
import { workspaceAccessId, workspacePlace } from "./ThisMac";
import { CLIS } from "./Tools";

export const SECTION_ICONS: Record<LayerSection, IconName> = {
  overview: "computer",
  folders: "drive",
  server: "database",
  activity: "activity",
  app: "settings",
};

interface Destination {
  section: LayerSection;
  label: string;
  focus?: string;
  value: string;
  workspace?: { logo?: string | null; description: string };
}

/** Search the sections this computer has, without mounting hidden pages or asking their runners for data. */
export function SettingsSearch({
  shown,
  ctx,
  onPick,
}: {
  shown: LayerSection[];
  ctx: SettingsContext;
  onPick: (section: LayerSection, focus?: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { platform } = useHost();
  const local = useLocalServer();
  const [query, setQuery] = useState("");
  const works = ctx.homes.length > 0;
  const here = ctx.essentials.server;
  const title = (id: LayerSection) => t(`desktop.settings.nav.${id}`);
  const results: Destination[] = [];
  if (query.trim()) {
    // Prefer the setting's own name over a mention in another row. A singular Portuguese query
    // like "notificacao" also finds a plural label like "Notificações".
    const related: Destination[] = [];
    const matches = (text: string) =>
      matchesWords(text, query) || (i18n.language === "pt-BR" && matchesWords(text.replace(/ões\b/gi, "ão"), query));
    const add = (section: LayerSection, label: string, focus?: string, keywords?: string[]) => {
      if (!shown.includes(section)) return;
      const destination = { section, label, focus, value: `${section}/${focus ?? ""}` };
      if (matches(label)) results.push(destination);
      else if (keywords && matches([label, ...keywords].join(" "))) related.push(destination);
    };
    for (const id of shown) add(id, title(id));
    const name = ctx.homes.find((home) => home.status?.machine)?.status?.machine?.name;
    if (name)
      add("overview", t("desktop.settings.overview.rename"), "rename", [name, t("desktop.prefs.general.nameLabel")]);
    add("overview", t("desktop.settings.overview.who"), "workspaces", [
      t("desktop.prefs.thisMac.addWorkspace"),
      t("desktop.settings.overview.withoutAccess"),
    ]);
    // A name takes the person straight to that workspace's control, even in a long, folded list.
    for (const item of [...ctx.homes, ...(ctx.offers ?? [])]) {
      const connected = "homeId" in item;
      const label = connected ? orgName(item) : item.name;
      if (!matches(label)) continue;
      const focus = workspaceAccessId(item);
      const place = workspacePlace(t, local, connected ? homeServer(item) : item.server);
      const access = t(connected ? "desktop.settings.overview.who" : "desktop.settings.overview.withoutAccess");
      results.push({
        section: "overview",
        label,
        focus,
        value: `overview/${focus}`,
        workspace: { logo: item.logo, description: [access, place].filter(Boolean).join(" · ") },
      });
    }
    const rows = essentialRows(ctx.essentials.list);
    if (rows.length)
      add("overview", t("desktop.settings.overview.always"), "essentials", [
        t("desktop.settings.essentials.active"),
        t("desktop.settings.essentials.optional"),
      ]);
    for (const { id } of rows) {
      // These have controls of their own, so go straight to them.
      if (id === "launchAtLogin" || id === "reach" || id === "backup" || id === "autoUpdate") continue;
      const names =
        id === "permissions"
          ? [t("desktop.prepare.disk"), t("desktop.prepare.screen"), t("desktop.prepare.notifications")]
          : [];
      add("overview", t(ESSENTIAL_TITLE[id]), `essential-${id}`, names);
    }
    // A tool can be installed even before a workspace can use it.
    add("folders", t("desktop.tools.browserName"), "tool-browser");
    add("folders", t("desktop.programs.tools"), "tool-tools", ["Git", "ripgrep", "Python 3", "Node.js"]);
    if (platform === "linux")
      add("folders", t("desktop.programs.desktop"), "tool-desktop", ["TigerVNC", "Xvnc", "XFCE"]);
    for (const { tool } of CLIS) add("folders", t(`desktop.tools.${tool}Name`), `tool-${tool}`);
    if (works) {
      add("folders", t("desktop.settings.access.folders"), "folders");
      add("folders", t("desktop.prefs.advanced.folder"), "agentfolders");
      add("folders", t("desktop.tools.commandsName"), "commands");
      const installed = ctx.homes.find((h) => h.status)?.status?.executors;
      if (installed?.claude) add("folders", t("desktop.prefs.accounts.titleClaude"), "accounts-claude");
      if (installed?.codex)
        add("folders", t("desktop.prefs.accounts.titleCodex"), "accounts-codex", [t("desktop.tools.codexName")]);
      add("folders", t("desktop.prefs.thisMac.phones"), "phone");
    }
    if (here) {
      add("server", t("desktop.server.backups"), "backups", [t("desktop.settings.essentials.backup")]);
      add("app", t("desktop.here.reach"), "here-reach", [
        t("desktop.settings.essentials.reach"),
        t("desktop.settings.server.devices"),
        t("desktop.settings.server.wayTailscale"),
      ]);
      add("app", t("desktop.here.usage"), "here-usage-prefs");
    }
    add("app", t("desktop.settings.app.notifications"), "notifications", [
      t("shell.notifications"),
      t("desktop.prefs.general.notifySiteTitle"),
      ...(works ? [t("desktop.prefs.general.notifyTitle"), t("desktop.prefs.general.notifyBrowserTitle")] : []),
    ]);
    add("app", t("shell.language"), "language");
    add("app", t("desktop.prefs.general.launchTitle"), "launch", [t("desktop.settings.essentials.launchAtLogin")]);
    if (platform === "mac") {
      add("app", t("desktop.prefs.general.menuBarTitle"), "menu-bar");
      if (works) add("app", t("desktop.prefs.general.notchTitle"), "notch");
    }
    if (platform === "linux") add("app", t("desktop.prefs.general.compatTitle"), "compat");
    add("app", t("desktop.settings.app.servers"), "servers");
    add("app", t("desktop.prefs.updates.title"), "updates", [
      t("desktop.settings.essentials.autoUpdate"),
      t(here ? "desktop.prefs.updates.autoInstall" : "desktop.prefs.updates.autoInstallAway"),
    ]);
    add("app", t("settings.section.about"), "about");
    if (works)
      add("app", t("desktop.settings.app.advanced"), "advanced", [
        t("desktop.prefs.advanced.longJobs"),
        t("desktop.prefs.advanced.claude"),
        t("desktop.prefs.advanced.maxTime"),
      ]);
    results.push(...related);
  }

  const choose = (result?: Destination) => {
    if (!result) return;
    setQuery("");
    onPick(result.section, result.focus);
  };
  const search = t("desktop.settings.nav.search");
  return (
    <SearchSuggest
      size="sm"
      value={query}
      onValueChange={setQuery}
      options={results.map(({ section, label, focus, value, workspace }) => ({
        value,
        leading: workspace ? (
          <OrgTile logo={workspace.logo} size="sm" />
        ) : (
          <Icon name={SECTION_ICONS[section]} size={16} />
        ),
        label,
        description: workspace?.description ?? (focus && title(section)),
      }))}
      onPick={({ value }) => choose(results.find((r) => r.value === value))}
      onSubmit={() => choose(results[0])}
      emptyText={!results.length && t("common.noMatch", { q: query.trim() })}
      placeholder={search}
      labels={{ search, list: t("desktop.settings.nav.label"), clear: t("desktop.settings.nav.clearSearch") }}
    />
  );
}
