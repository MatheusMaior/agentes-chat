import type { TFunction } from "i18next";
import type { ApprovalsLevel } from "../api/types";
import type { PluginField, PluginId, PluginInstall, PluginRecipe, PluginStep } from "../plugins/types";
import { askingCapability } from "./approvals-level";

/*
 * Plugins (ADR 0280) as the web and the phone say them: each plugin's words, what agents could do with it, the store's
 * other way to its service, the steps an install's bars count, and what an install that stopped says. Pure, no React.
 */

/** Each plugin's words under `plugins.<key>` (an i18n key can't hold the id's dash). */
const WORDS = {
  whatsapp: "whatsapp",
  "x-api": "xApi",
  telegram: "telegram",
  "app-store-connect": "appStoreConnect",
  "google-play": "googlePlay",
  heygen: "heygen",
} as const satisfies Record<PluginId, string>;

export type PluginWords = (typeof WORDS)[PluginId];

export const pluginWords = (id: PluginId): PluginWords => WORDS[id];

export const pluginName = (t: TFunction, id: PluginId) => t(`plugins.${WORDS[id]}.name`);

/** A plugin's key in the store (`plugin:<id>`), beside the catalog's connector ids. */
export const pluginKey = (id: PluginId) => `plugin:${id}`;

/** The store's other way to a plugin's service: the official app, or the connector with its use included. */
export const PLUGIN_OTHER: Partial<Record<PluginId, string>> = { whatsapp: "whatsapp", "x-api": "x" };

/**
 * A plugin's capability lines (`plugins.<id>.can`): "1", "2", "3", and "ask" for what asks approval, at the
 * workspace's level (`askingCapability`).
 */
export function pluginCapabilities(
  t: TFunction,
  exists: (key: string) => boolean,
  id: PluginId,
  level: ApprovalsLevel | null | undefined,
) {
  const tt = t as unknown as (key: string) => string;
  const base = `plugins.${WORDS[id]}.can`;
  const lines = (["1", "2", "3"] as const)
    .filter((n) => exists(`${base}.${n}`))
    .map((n) => ({ text: tt(`${base}.${n}`), asks: false }));
  if (exists(`${base}.ask`)) lines.push(askingCapability(t, tt(`${base}.ask`), level));
  return lines;
}

/** What the person gives before the server starts: not the server's steps. */
export const PLUGIN_INPUT_STEPS: readonly PluginStep[] = ["keys", "file", "token"];

/** The steps an install's bars count: the server's and the person's part on the way (a code, a sign-in, an invitation). */
export const drivenSteps = (recipe: Pick<PluginRecipe, "steps">) =>
  recipe.steps.filter((s) => !PLUGIN_INPUT_STEPS.includes(s));

/**
 * The words of an install that stopped or broke, by its code; the computer by name where the line says it. One still
 * waiting is a sign-in that ran out (`pluginStopped`).
 */
export function pluginErrorText(
  t: TFunction,
  exists: (key: string) => boolean,
  install: Pick<PluginInstall, "status" | "error" | "machine">,
) {
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const key = `plugins.error.${install.error ?? (install.status === "waiting" ? "signin_failed" : "failed")}`;
  return tt(exists(key) ? key : "plugins.error.failed", {
    computer: install.machine?.name ?? t("plugins.flow.theComputer"),
  });
}

/** A Google service account's address, from its key's JSON; null for anything else. */
export function serviceAccountEmail(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { type?: unknown; client_email?: unknown };
    return parsed.type === "service_account" && typeof parsed.client_email === "string" ? parsed.client_email : null;
  } catch {
    return null;
  }
}

/** Where a key a plugin needs goes: the Vault, and the computer only where the program reads it there. */
export const keyOnComputer = (recipe: Pick<PluginRecipe, "steps" | "keyOnServer">) =>
  recipe.steps.includes("configure") && !recipe.keyOnServer;

/** WhatsApp's code to type on the phone, as it shows: letters and digits alone, upper case ("ABCD1234"). */
export const pairingCode = (code: string | undefined) => code?.replace(/[^A-Za-z0-9]/g, "").toUpperCase() ?? "";

/** A field's label in the person's words. */
export function pluginFieldLabel(t: TFunction, plugin: PluginId, field: Pick<PluginField, "id" | "accept">): string {
  const words = WORDS[plugin];
  if (words === "xApi") return field.id === "clientId" ? t("plugins.xFlow.clientId") : t("plugins.xFlow.clientSecret");
  if (words === "telegram") return t("plugins.telegramFlow.token");
  if (words === "appStoreConnect") {
    if (field.id === "issuerId") return t("plugins.ascFlow.issuerId");
    if (field.id === "keyId") return t("plugins.ascFlow.keyId");
    return t("plugins.flow.fileLabel", { label: t("plugins.ascFlow.file"), ext: field.accept ?? "" });
  }
  return t("plugins.flow.fileLabel", { label: t("plugins.playFlow.file"), ext: field.accept ?? "" });
}
