import type { OrgSummary } from "@agenteschat/client";
import { settingsSectionNameKey } from "@agenteschat/client/lib/personal-view";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import type { IconName } from "@/ui";
import { SUPPORT_CHAT_ROUTE } from "../me/support-chat";
import { fold } from "../search/logic";
import {
  groupLabel,
  PERSONAL_ICON,
  personalSections,
  SECTION_SHORT,
  type SettingsEntry,
  visibleSections,
} from "./logic";

/*
 * Every setting the phone has, found by its name (Você's search and the Buscar tab's Configurações group): the
 * person's own, as Você lists them, and the workspace's, as its settings list them for this person (ADR 0085: what the
 * person may open, nothing more). Each with where it lives ("Você › Preferências"), the words it also answers to, and
 * where a tap goes: its screen, or the menu it changes in (Sons, Aparência, which have no screen). Pure, so the tests
 * run it; the screens hand it the workspace and what this phone offers.
 */

/** Whose setting: the person's own (Você) or the workspace's (its settings). */
export type SettingScope = "me" | "workspace";

/** A setting that changes in a menu, with no screen of its own. */
export type SettingPick = "sounds" | "appearance";

export interface SettingEntry {
  id: string;
  scope: SettingScope;
  icon: IconName;
  /** The i18n key of its name. */
  label: string;
  /** The i18n keys of where it lives, from the top. */
  path: readonly string[];
  /** Its screen. */
  href?: string;
  /** Or the menu it changes in. */
  pick?: SettingPick;
  /** The i18n key of the other words it answers to, comma-separated ("senha, foto"). */
  words?: string;
}

/** What decides which settings this person has here. */
export interface SettingsReach {
  org: OrgSummary | null | undefined;
  /** People other than me in a personal workspace (its People row), unknown while loading. */
  others?: number | undefined;
  /** This build carries other app icons (ADR 0179). */
  appIcon?: boolean;
  /** The server has an About page. */
  about?: boolean;
  /** The server has a support chat (Contact us) and takes feedback (Send feedback): Você's Help sheets. */
  contact?: boolean;
  feedback?: boolean;
  /** They have anything in Você's Linked accounts (`useLinksShown`). */
  links?: boolean;
}

const ME = "mobile.me.title";
const PREFERENCES = "mobile.me.preferences";
const ACCOUNT = "mobile.me.account.title";
const SETTINGS = "settings.title";
const ADVANCED = "settings.advanced";
const WORDS = "mobile.settingsSearch.words";
const HELP = "mobile.me.help";

/** The person's own settings, in Você's order, with the rows Você shows only here and now. */
function mine(reach: SettingsReach): SettingEntry[] {
  const org = reach.org;
  const pref = [ME, PREFERENCES];
  const rows: (SettingEntry | false)[] = [
    {
      id: "status",
      scope: "me",
      icon: "smile",
      label: "presence.setStatus",
      path: [ME],
      href: "/me/status",
      words: `${WORDS}.status`,
    },
    {
      id: "account",
      scope: "me",
      icon: "person",
      label: ACCOUNT,
      path: [ME],
      href: "/me/account",
      words: `${WORDS}.account`,
    },
    {
      id: "deleteAccount",
      scope: "me",
      icon: "trash",
      label: "mobile.me.deleteAccount",
      path: [ME, ACCOUNT],
      href: "/account-delete",
      words: `${WORDS}.deleteAccount`,
    },
    {
      id: "workspaces",
      scope: "me",
      icon: "home",
      label: "mobile.me.workspaces",
      path: [ME],
      href: "/me/workspaces",
      words: `${WORDS}.workspaces`,
    },
    {
      id: "notifications",
      scope: "me",
      icon: "bell",
      label: "mobile.me.notifications",
      path: pref,
      href: "/me/notifications",
      words: `${WORDS}.notifications`,
    },
    reach.links === true && {
      id: "links",
      scope: "me",
      icon: "link",
      label: "settings.section.links",
      path: pref,
      href: "/me/linked-accounts",
      words: "meetingGoogle.none",
    },
    !!org && {
      id: "start",
      scope: "me",
      icon: "home",
      label: "mobile.me.start",
      path: pref,
      href: "/me/start",
      words: `${WORDS}.start`,
    },
    {
      id: "homeLayout",
      scope: "me",
      icon: "filter",
      label: "mobile.homeLayout.title",
      path: [ME, PREFERENCES, "mobile.me.appearance"],
      href: "/me/home-layout",
      words: `${WORDS}.homeLayout`,
    },
    !!org && {
      id: "activity",
      scope: "me",
      icon: "eye",
      label: "mobile.me.activity",
      path: pref,
      href: "/me/activity",
      words: `${WORDS}.activity`,
    },
    !!org && {
      id: "chatLook",
      scope: "me",
      icon: "text",
      label: "settings.account.chat.title",
      path: [ME, PREFERENCES, "mobile.me.appearance"],
      href: "/me/chat-look",
      words: `${WORDS}.chatLook`,
    },
    !!org && {
      id: "wallpaper",
      scope: "me",
      icon: "image",
      label: "settings.account.chat.wallpaper.title",
      path: [ME, PREFERENCES, "mobile.me.appearance", "settings.account.chat.title"],
      href: "/me/chat-wallpaper",
      words: `${WORDS}.wallpaper`,
    },
    !!org && {
      id: "agentStyle",
      scope: "me",
      icon: "agent",
      label: "mobile.me.agentStyle",
      path: [ME, PREFERENCES, "mobile.me.appearance"],
      href: "/me/agent-style",
      words: `${WORDS}.agentStyle`,
    },
    {
      id: "sounds",
      scope: "me",
      icon: "sound",
      label: "mobile.me.sounds",
      path: [ME, PREFERENCES, "mobile.me.appearance"],
      pick: "sounds",
      words: `${WORDS}.sounds`,
    },
    {
      id: "appearance",
      scope: "me",
      icon: "sun",
      label: "shell.theme",
      path: [ME, PREFERENCES, "mobile.me.appearance"],
      pick: "appearance",
      words: `${WORDS}.appearance`,
    },
    reach.appIcon === true && {
      id: "appIcon",
      scope: "me",
      icon: "image",
      label: "appIcon.title",
      path: [ME, PREFERENCES, "mobile.me.appearance"],
      href: "/me/app-icon",
      words: `${WORDS}.appIcon`,
    },
    {
      id: "language",
      scope: "me",
      icon: "globe",
      label: "mobile.me.language",
      path: pref,
      href: "/me/language",
      words: `${WORDS}.language`,
    },
    reach.about === true && {
      id: "about",
      scope: "me",
      icon: "info",
      label: "settings.section.about",
      path: pref,
      href: "/me/about",
      words: `${WORDS}.about`,
    },
    reach.contact === true && {
      id: "contact",
      scope: "me",
      icon: "comment",
      label: "supportChat.open",
      path: [ME, HELP],
      href: SUPPORT_CHAT_ROUTE,
      words: `${WORDS}.contact`,
    },
    reach.feedback === true && {
      id: "feedback",
      scope: "me",
      icon: "message",
      label: "feedback.open",
      path: [ME, HELP],
      href: "/feedback",
      words: `${WORDS}.feedback`,
    },
  ];
  return rows.filter((r): r is SettingEntry => r !== false);
}

/**
 * The workspace's settings this person opens, named as its settings list them: a team's by group ("Configurações ›
 * Pessoas"), a personal workspace's short list straight under Configurações and the rest under Avançado (ADR 0159 §3);
 * and, under IA e uso, the AI accounts and how much was used, each on its tab.
 */
function workspace(reach: SettingsReach): SettingEntry[] {
  const org = reach.org;
  const personal = isPersonal(org);
  const entry = (s: SettingsEntry, path: readonly string[]): SettingEntry => ({
    id: s.id,
    scope: "workspace",
    icon: (personal ? PERSONAL_ICON[s.id] : undefined) ?? s.icon,
    label: (personal ? undefined : SECTION_SHORT[s.id]) ?? settingsSectionNameKey(org, s.id),
    path,
    href: s.href,
    // IA e uso is found by its name; what people call its tabs finds the tab.
    ...(s.id === "usage" ? {} : { words: `${WORDS}.${s.id}` }),
  });
  const sections = personal
    ? (() => {
        const { main, advanced } = personalSections(org, reach.others);
        return [...main.map((s) => entry(s, [SETTINGS])), ...advanced.map((s) => entry(s, [SETTINGS, ADVANCED]))];
      })()
    : visibleSections(org).map((s) => {
        const group = groupLabel(s.group);
        return entry(s, group ? [SETTINGS, group] : [SETTINGS]);
      });
  const usage = sections.find((s) => s.id === "usage");
  // Under IA e uso, which a team's group already names ("Configurações › IA e uso", not twice).
  const underUsage = usage && (usage.path.at(-1) === usage.label ? usage.path : [...usage.path, usage.label]);
  if (!underUsage) return sections;
  return [
    ...sections,
    {
      id: "aiAccounts",
      scope: "workspace",
      icon: "brain",
      label: "mobile.ai.row",
      path: underUsage,
      href: "/ai-accounts",
      words: `${WORDS}.aiAccounts`,
    },
    {
      id: "aiUsage",
      scope: "workspace",
      icon: "chart",
      label: "aiFlow.tabs.usage",
      path: underUsage,
      href: "/usage",
      words: `${WORDS}.usage`,
    },
  ];
}

/** Every setting this person has here: their own first, then the workspace's. */
export const settingsIndex = (reach: SettingsReach): SettingEntry[] => [...mine(reach), ...workspace(reach)];

/** A setting found: its entry, its name and where it lives in the person's language. */
export interface FoundSetting {
  entry: SettingEntry;
  name: string;
  where: string[];
}

interface PreparedSetting {
  hit: FoundSetting;
  name: string;
  parts: string[];
  words: string;
  where: string;
}

/** One index per language and set of reachable settings. Rows often share the same path. */
export function prepareSettings(entries: readonly SettingEntry[], t: (key: string) => string): PreparedSetting[] {
  const labels = new Map<string, string>();
  const translate = (key: string) => {
    let label = labels.get(key);
    if (label === undefined) {
      label = t(key);
      labels.set(key, label);
    }
    return label;
  };
  return entries.map((entry) => {
    const hit = { entry, name: translate(entry.label), where: entry.path.map(translate) };
    const name = fold(hit.name);
    return {
      hit,
      name,
      parts: name.split(/[\s/-]+/),
      words: entry.words ? fold(translate(entry.words)) : "",
      where: fold(hit.where.join(" ")),
    };
  });
}

/** How well a setting answers: its name first (from its start, a word's start, inside), then its words, then where. */
function rank(term: string, { name, parts, words, where }: PreparedSetting): number | null {
  if (name.startsWith(term)) return 0;
  if (parts.some((w) => w.startsWith(term))) return 1;
  if (name.includes(term)) return 2;
  if (words.includes(term)) return 3;
  if (where.includes(term)) return 4;
  return null;
}

/**
 * The settings `q` finds, best first (each of its words must be in the name, the other words or the path, accents and
 * case aside), in the index's order within the same rank.
 */
export function findSettings(q: string, entries: readonly PreparedSetting[]): FoundSetting[] {
  const terms = fold(q).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const found: { at: number; score: number; hit: FoundSetting }[] = [];
  entries.forEach((entry, at) => {
    let score = 0;
    for (const term of terms) {
      const r = rank(term, entry);
      if (r === null) return;
      score = Math.max(score, r);
    }
    found.push({ at, score, hit: entry.hit });
  });
  return found.sort((a, b) => a.score - b.score || a.at - b.at).map((f) => f.hit);
}
