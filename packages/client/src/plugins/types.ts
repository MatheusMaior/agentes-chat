/**
 * Plugins (ADR 0280): programs set up on one agent's computer from the connector store, as the server's
 * `apps/server/src/routes/app/plugins.ts` sends them, field for field.
 */

export const PLUGIN_IDS = ["whatsapp", "x-api", "telegram", "app-store-connect", "google-play", "heygen"] as const;
export type PluginId = (typeof PLUGIN_IDS)[number];
export const isPluginId = (v: unknown): v is PluginId => PLUGIN_IDS.some((id) => id === v);

/** A step of the flow: a person's (`keys`, `file`, `token`, `scan`, `signIn`, `ask`, `device`) or the server's. */
export type PluginStep =
  | "keys"
  | "file"
  | "token"
  | "program"
  | "configure"
  | "scan"
  | "signIn"
  | "ask"
  | "device"
  | "check";

/** What a person fills in: `text` (an id, shown back), `secret` (never shown again), `file` (a key file's text). */
export interface PluginField {
  id: string;
  kind: "text" | "secret" | "file";
  accept?: string;
  maxBytes?: number;
}

export interface PluginRecipe {
  id: PluginId;
  category: "messaging" | "social" | "appStores" | "marketing";
  /** Its mark, `/connectors/<brand>.svg`, in `brandColor` (the ink when null). */
  brand: string;
  brandColor: string | null;
  program: { name: string; version: string; source: string; license: string } | null;
  steps: PluginStep[];
  fields: PluginField[];
  /** `unofficial`: not the service's own app. `paid`: the person's account pays for the use. */
  notice: "unofficial" | "paid" | null;
  /** The person's key never reaches the computer: the server signs short-lived tokens with it (App Store Connect). */
  keyOnServer: boolean;
}

export interface PluginCatalog {
  plugins: PluginRecipe[];
  /** The address a person's X app allows for the sign-in to come back to. */
  xCallbackUrl: string;
}

export type PluginStatus = "installing" | "waiting" | "ready" | "broken" | "failed";

/** What a step shows: nothing secret. */
export interface PluginDetail {
  /** A code to scan with the phone (WhatsApp). */
  qr?: string;
  /** A code to type: on the phone instead of scanning (WhatsApp), or on the service's page (HeyGen). */
  code?: string;
  /** The service's sign-in page (X), or where its code is typed (HeyGen). */
  url?: string;
  callbackUrl?: string;
  /** The phone linked it; `phase` says what follows. */
  linked?: boolean;
  phase?: "linked" | "syncing";
  /** The address to invite in Play Console. */
  email?: string;
  /** What Google Play waits for: the invitation, or its reporting API turned on (`apiLink`). */
  need?: "invite" | "api";
  apiLink?: string;
  /** The program's last words, on a failure. */
  said?: string;
  /** The code or the page ran out: the person asks for a new one. */
  expired?: boolean;
  /** The bot's link (Telegram). */
  link?: string;
  phone?: string;
}

export interface PluginInstall {
  id: string;
  plugin: PluginId;
  agentId: string;
  status: PluginStatus;
  step: PluginStep | null;
  account: string | null;
  /** `plugins.error.<code>` in the apps. */
  error: string | null;
  version: string | null;
  machine: { id: string; name: string } | null;
  detail: PluginDetail;
  installedByUserId: string | null;
  readyAt: string | null;
  checkedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginInstallInput {
  plugin: PluginId;
  agentId: string;
  /** By field id; a key file's text as it is. */
  values?: Record<string, string>;
  phone?: string;
  /**
   * Lodi's card of an installed .agentes package that asked for this plugin on this agent (its message): installed by
   * its sender, a plugin with a program also turns Run code on for the agent (ADR 0301, addendum of 2026-12-15).
   */
  fromPackage?: string;
}

/** Whether the server is still at it or a person has something to do. */
export const pluginBusy = (p: Pick<PluginInstall, "status">) => p.status === "installing" || p.status === "waiting";
