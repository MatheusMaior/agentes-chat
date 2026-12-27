import type { TFunction } from "i18next";
import type { CustomServer } from "../api/types";
import { formatInt } from "./format";

/**
 * Classification of a custom MCP server's tools ("O que {{name}} faz"). Each
 * tool is on or off, and when on it reads, writes, or always asks for
 * approval. Tools come in working at the backend's level (ADR 0016 addendum of
 * 2026-12-09); a person changes any of them.
 */

/** `list_tickets`, `github.list-tickets` → `List tickets`, `Github list tickets` (when the server gives no name). */
export const humanize = (name: string) => {
  const words = name
    .replace(/[_.-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * Tools stored with no level: only rows from before tools came in with one, until the server's next listing gives
 * them one (ADR 0016 addendum of 2026-12-09).
 */
export const toolsToReview = (server: CustomServer) => server.tools.filter((t) => t.access === null).length;

/** What agents can see: the tools that are on. */
export const exposedTools = (server: CustomServer) =>
  server.tools.filter((t) => t.access !== null && t.access !== "off");

export const isHttpsUrl = (v: string) => /^https:\/\/[^\s/]+/.test(v.trim());

/**
 * A git host's address as the server takes it: an https:// address, or a bare host it puts https:// before. No other
 * scheme, and no user or password in it. The server is still the one that checks where it resolves.
 */
export const isGitHostAddress = (v: string) => {
  const s = v.trim();
  if (!s) return false;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
};

/**
 * An address a custom MCP server may have: https://, or http:// for a self-hosted server whose operator listed that
 * private host (the server decides and says why it refuses one).
 */
export const isServerUrl = (v: string) => /^https?:\/\/[^\s/]+/i.test(v.trim());

/**
 * Where a one-click server connects when the person typed an address of their own (a self-hosted copy, an
 * organization's address): that address, with the one-click server's path after it when it has none. Null when the
 * address isn't one (`isServerUrl`).
 */
export function ownServerUrl(presetUrl: string, typed: string): string | null {
  const s = typed.trim();
  if (!isServerUrl(s) || !URL.canParse(s)) return null;
  const url = new URL(s);
  if (url.pathname === "/" && !url.search) url.pathname = new URL(presetUrl).pathname;
  return url.toString();
}

/** Same MCP address, ignoring a trailing slash and case. */
export const sameServer = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b) && (a ?? "").replace(/\/+$/, "").toLowerCase() === (b ?? "").replace(/\/+$/, "").toLowerCase();

/** One-click servers whose key takes steps at the vendor (`connectFlow.keyGuide.<id>`), and where those steps start. */
export const KEY_GUIDES = { planetscale: "https://app.planetscale.com" } as const;
export type KeyGuideId = keyof typeof KEY_GUIDES;
export const keyGuideOf = (id: string | null | undefined): KeyGuideId | null =>
  id && Object.hasOwn(KEY_GUIDES, id) ? (id as KeyGuideId) : null;

/**
 * The page where each service makes the key its form asks for, by connector id: linked under the field. Only a page
 * that opens for any account: a service with its keys inside an organization's or a region's address has none.
 */
const KEY_PAGES: Record<string, string> = {
  airtable: "https://airtable.com/create/tokens",
  apify: "https://console.apify.com/settings/integrations",
  bitbucket: "https://id.atlassian.com/manage-profile/security/api-tokens",
  cloudflare: "https://dash.cloudflare.com/profile/api-tokens",
  "cloudflare-bindings": "https://dash.cloudflare.com/profile/api-tokens",
  "cloudflare-browser": "https://dash.cloudflare.com/profile/api-tokens",
  "cloudflare-observability": "https://dash.cloudflare.com/profile/api-tokens",
  digitalocean: "https://cloud.digitalocean.com/account/api/tokens",
  exa: "https://dashboard.exa.ai/api-keys",
  github: "https://github.com/settings/tokens",
  gitlab: "https://gitlab.com/-/user_settings/personal_access_tokens",
  huggingface: "https://huggingface.co/settings/tokens",
  neon: "https://console.neon.tech/app/settings/api-keys",
  render: "https://dashboard.render.com/settings#api-keys",
  resend: "https://resend.com/api-keys",
  stripe: "https://dashboard.stripe.com/apikeys",
  supabase: "https://supabase.com/dashboard/account/tokens",
  "supabase-readonly": "https://supabase.com/dashboard/account/tokens",
  telegram: "https://t.me/BotFather",
};
/** `address`: the person's own server (a GitLab of theirs), whose keys aren't made on the service's page. */
export const keyPageOf = (id: string | null | undefined, address = ""): string | null =>
  id && !address && Object.hasOwn(KEY_PAGES, id) ? (KEY_PAGES[id] ?? null) : null;

/**
 * Whether a listed server is the one at `url`. Who can't manage connectors is told only a server's origin, so a
 * listed address with no path or query also stands for any address on that host.
 */
export const serverCovers = (listed: string | null | undefined, url: string | null | undefined) => {
  if (sameServer(listed, url)) return true;
  const origin = (listed ?? "").replace(/\/+$/, "").toLowerCase();
  if (!/^https:\/\/[^\s/?#]+$/.test(origin)) return false;
  const rest = (url ?? "").trim().toLowerCase();
  return rest.startsWith(origin) && /^[/?#]/.test(rest.slice(origin.length));
};

/**
 * A server by address's own instructions under its tools (web and phone, ADR 0016 addendum of 2026-11-22): nothing for
 * an older server that doesn't say; one line when it sends none; else the setting (its ⓘ, its status: the size as
 * agents read it, cut at the limit, or off) and the text, faded while agents don't get it.
 */
export type InstructionsView =
  | { kind: "hidden" }
  | { kind: "none"; title: string; status: string }
  | { kind: "shown"; title: string; hint: string; status: string; text: string; faded: boolean };

export function instructionsView(
  t: TFunction,
  locale: string,
  server: Pick<CustomServer, "instructions" | "via">,
  on: boolean,
): InstructionsView {
  const said = server.instructions;
  // A service through Composio has no `initialize`: nothing to show there either.
  if (said === undefined || server.via === "composio") return { kind: "hidden" };
  const title = t("toolReview.instructions.title");
  if (!said) return { kind: "none", title, status: t("toolReview.instructions.none") };
  const max = formatInt(locale, said.maxChars);
  const status = !on
    ? t("toolReview.instructions.off")
    : said.cut
      ? t("toolReview.instructions.cut", { max })
      : t("toolReview.instructions.chars", { used: formatInt(locale, said.text.length), max });
  return { kind: "shown", title, hint: t("toolReview.instructions.hint"), status, text: said.text, faded: !on };
}

/**
 * What the review's save says of the instructions: whether agents get them, only when the person moved the switch
 * (`startedOn`: where it was), so a save that didn't never undoes what another device set meanwhile.
 */
export const instructionsSave = (server: Pick<CustomServer, "instructions">, on: boolean, startedOn: boolean) =>
  server.instructions && on !== startedOn ? { useInstructions: on } : {};
