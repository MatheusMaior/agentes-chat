import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { withoutTrailingSlashes } from "./url-text";

/**
 * The app's places an engine text may send a person to: each with its address inside the workspace and the app's own
 * strings along the way, so an agent names a place as that person's app shows it, with a link that opens it. Texts are
 * English: they take a place from here (`place`, `placeName`), never spell one by hand (`test/places.test.ts`). No engine
 * import here: constants all over the engine read it as they load.
 */
const SETTINGS = "settings.title";
const CONNECTORS = "access.kind.connectors";
const PLACES = {
  about_you: { path: "/settings/general", names: [SETTINGS, "settings.section.generalPersonal"] },
  workspace: { path: "/settings/general", names: [SETTINGS, "settings.group.org"] },
  ai: { path: "/settings/usage", names: [SETTINGS, "settings.section.usage"] },
  /** A part of AI and usage's page, with no line of its own. */
  billing: { path: "/settings/billing", names: [SETTINGS, "settings.section.usage", "settings.section.billing"] },
  connectors: { path: "/settings/connectors", names: [SETTINGS, CONNECTORS] },
  /**
   * The app store, a dialog over any page (ADR 0016, addendum of 2026-12-13), by its row's name in the sidebar and the
   * phone's places: its link opens it over Settings › Apps.
   */
  app_store: { path: "/settings/connectors?apps=store", names: ["shell.appStore"] },
  connectors_address: { path: "/settings/connectors", names: [SETTINGS, CONNECTORS, "connectors.otherConnect"] },
  connectors_who: { path: "/settings/connectors", names: [SETTINGS, CONNECTORS, "connectors.who"] },
  github_repositories: { path: "/settings/connectors", names: [SETTINGS, CONNECTORS, "githubApp.title"] },
  vault: { path: "/settings/vault", names: [SETTINGS, "settings.section.vault"] },
  vault_connections: { path: "/settings/vault", names: [SETTINGS, "settings.section.vault", "vault.tab.connections"] },
  notifications: {
    path: "/settings/notifications",
    names: [SETTINGS, "settings.section.account", "settings.section.notifications"],
  },
  /** The outside apps linked to the person's account (a chat app, a social network): a tab of Your account. */
  linked_accounts: {
    path: "/settings/links",
    names: [SETTINGS, "settings.section.account", "settings.section.links"],
  },
  invites: { path: "/settings/invites", names: [SETTINGS, "settings.section.invites"] },
  devices: { path: "/settings/devices", names: [SETTINGS, "settings.section.devices"] },
  /** A tab of the workspace's page (self-hosted only). */
  voice: { path: "/settings/voice", names: [SETTINGS, "settings.group.org", "settings.section.voice"] },
  routines: { path: "/routines", names: ["shell.routines"] },
  /** Team's Departments view: where sectors are created, renamed, merged and deleted. */
  sectors: { path: "/team?view=sectors", names: ["team.title", "team.view.sectors"] },
  /** On the page of the agent the text is for (`{agentId}`). */
  agent_access: { path: "/agents/{agentId}?tab=access", names: ["agentPage.tabs.access"] },
  agent_usage: { path: "/agents/{agentId}?tab=usage", names: ["agentPage.tabs.usage"] },
} as const satisfies Record<string, { path: string; names: readonly string[] }>;

export type Place = keyof typeof PLACES;
const IDS = Object.keys(PLACES) as Place[];

/**
 * Where the list differs: a self-hosted team's Devices has no line of its own (it is under Advanced), and a personal
 * workspace's page that holds Voice is About you.
 */
const SELF_HOSTED_TEAM: Partial<Record<Place, readonly string[]>> = {
  devices: [SETTINGS, "settings.advanced", "settings.section.devices"],
};
const PERSONAL: Partial<Record<Place, readonly string[]>> = {
  voice: [SETTINGS, "settings.section.generalPersonal", "settings.section.voice"],
};

const nameOf = (names: readonly string[], locale: AppLocale) => names.map((key) => serverText(locale, key)).join(" › ");

/**
 * A place's name as English texts write it ("Settings › Vault", "Configurações › Cofre"), with no link. The same on
 * every server: a text built as the engine loads holds it, and the person reads `shownName`.
 */
export const placeName = (id: Place, locale: AppLocale = "en") => nameOf(PLACES[id].names, locale);

/**
 * A place inside a tool's answer: the Tool Gateway puts it in the words of the person behind the run, with its full
 * address (`localizePlaces`). Where nothing does, it still reads as English.
 */
export const place = (id: Place) => `[${placeName(id)}](${PLACES[id].path})`;

let base = "";
let cloud = false;
/** This server's own address, at boot: what a place's link starts with. `agentesCloud`: whose settings list it shows. */
export function setPlacesUrl(publicUrl: string, agentesCloud = false) {
  base = withoutTrailingSlashes(publicUrl);
  cloud = agentesCloud;
}

interface PlaceFor {
  orgId: string;
  agentId: string;
  /** A personal workspace (ADR 0159): its settings list has its own words and order. */
  personal?: boolean;
}

/** A place's name as this server's app shows it to the person, in their workspace. */
const shownName = (id: Place, locale: AppLocale, { personal }: Pick<PlaceFor, "personal">) =>
  nameOf((personal ? PERSONAL[id] : !cloud && SELF_HOSTED_TEAM[id]) || PLACES[id].names, locale);

const linked = (id: Place, locale: AppLocale, { orgId, agentId, personal }: PlaceFor) =>
  `[${shownName(id, locale, { personal })}](${base}/org/${orgId}${PLACES[id].path.replace("{agentId}", agentId)})`;

/** `text` with each `place` in it as `locale` names it and a link that opens it; anything else is left as it is. */
export const localizePlaces = (text: string, locale: AppLocale, to: PlaceFor) =>
  IDS.reduce((out, id) => (out.includes(place(id)) ? out.split(place(id)).join(linked(id, locale, to)) : out), text);

/** Whether `localizePlaces` has anything to change. */
export const namesPlace = (text: string) => text.includes("](/") && IDS.some((id) => text.includes(place(id)));

/**
 * The places a prompt names, as the person's app shows them. The prompt itself stays English and the same for everyone
 * (its cached prefix), so this goes with what changes per turn. Null when it names none.
 */
export function placesNote(prompt: string, locale: AppLocale, to: PlaceFor): string | null {
  // Longest first, each taken out once found: "Settings › AI and usage › Plan and billing" doesn't name AI and usage too.
  let rest = prompt;
  const named = [...IDS]
    .sort((a, b) => placeName(b).length - placeName(a).length)
    .filter((id) => {
      if (id === "vault") return /\b[Tt]he Vault\b/.test(prompt);
      if (PLACES[id].names[0] !== SETTINGS || !rest.includes(placeName(id))) return false;
      rest = rest.split(placeName(id)).join("");
      return true;
    });
  if (named.length === 0) return null;
  return `# Places in their app\nName these as their app does, with the link:\n${named
    .map((id) =>
      placeName(id) === shownName(id, locale, to)
        ? `- ${linked(id, locale, to)}`
        : `- ${placeName(id)}: ${linked(id, locale, to)}`,
    )
    .join("\n")}`;
}
