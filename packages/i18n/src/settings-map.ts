import map from "./settings-map.json";

/**
 * One place in the settings: a screen, a card on it or a control in that card, as i18n keys. Made from the web app's
 * source by `bun run settings:map` (scripts/settings-map.ts); a web test keeps it current.
 */
export interface SettingsMapEntry {
  /** A settings section's id, or `agent:<tab>` for a tab of an agent's page. */
  screen: string;
  /** Label keys from Settings (or an agent's page) down to the screen, in a team workspace. */
  path: string[];
  /** The same in a personal workspace, where it differs. */
  personalPath?: string[];
  /** The card or dialog it sits in. */
  card?: string;
  /** The control's own title; none for a card's own entry. */
  title?: string;
  /** What it does: the row's (or card's) help line. */
  hint?: string;
  /** The words of its controls: a picker's choices, a button's label. */
  choices?: string[];
  /** The permissions it needs, when not everyone's. */
  may?: string[];
  /** Only on this edition. */
  edition?: "cloud" | "selfhost";
  /** The `offer_open_page` page that opens the screen. */
  page?: string;
}

export const SETTINGS_MAP = map as SettingsMapEntry[];
