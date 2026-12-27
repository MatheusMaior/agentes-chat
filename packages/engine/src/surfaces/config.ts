/**
 * The outside chat surfaces this server bridges to (ADR 0187, several since ADR 0322), set once at boot from
 * `SURFACE_*` and `SURFACES`. Process-wide like the operator events switch: none means the bridge is off and nothing
 * about it shows.
 */

/** Versioned because the service that calls it deploys apart from this server. */
export const SURFACE_PREFIX = "/api/surface/v1";

/**
 * What a linked person sends on the surface to see their workspaces and move to another. The service owns it and
 * answers it without the model (bridge `GET /senders/{externalId}/workspaces`, `PUT /links/{linkId}/workspace`); core
 * only tells the assistant its name, so it can point the person to it.
 */
export const SURFACE_SWITCH_COMMAND = "/workspaces";

/**
 * The right hand's tool that sends a link to a page of ours with its reply (`surfaces/views.ts`). Named here, where
 * nothing is imported, for the turn's instruction.
 */
export const SEND_VIEW_LINK_TOOL = "send_view_link";

/** The right hand's tool that undoes what it just did at once for the person on the surface (`surfaces/setup-words.ts`). */
export const SURFACE_UNDO_TOOL = "undo_last_change";

/**
 * The `workspace.changed` receipts (`params.action`) of what a surface turn made at once through a card's own flow:
 * a new agent from its proposal, and a team from its card (`after.messageId`). Only undone (`workspace-actions.ts`).
 */
export const CREATED_AGENT_ACTION = "create_agent";
export const CREATED_TEAM_ACTION = "create_team";

/**
 * Where what Lodi answers on a surface's turn is read (ADR 0322). `chat`: on the surface itself, through deliveries its
 * service pulls (ADR 0187 §4 and §5). `app`: in agentes.chat alone, as an ordinary message with its ordinary
 * notification, since the surface is a public place (posts on a social network) where nothing of a workspace may go:
 * nothing is ever queued for such a surface.
 */
export type SurfaceReply = "chat" | "app";

export interface SurfaceConfig {
  /** What rows and `meta.via` store: the config's `id`, else the lower-cased name. */
  id: string;
  name: string;
  /** Holds `{text}` once. */
  openUrl: string;
  /** Lower-cased emails that may link while the operator tries it; null: everyone. */
  only: string[] | null;
  /** Absent: `chat`. */
  reply?: SurfaceReply;
}

// ponytail: at most one `chat` surface per server (config refuses more): deliveries, nudges, reactions, relays and
// views all speak for that one. Several would first need a rule for which chat a relay or an unprompted message uses.
let all: readonly SurfaceConfig[] = [];

/** Every surface this server bridges, set once at boot. */
export function setSurfaces(list: readonly SurfaceConfig[]): void {
  all = list;
}

/** One surface or none: what a test (or a server with only `SURFACE_*`) sets. */
export function setSurface(config: SurfaceConfig | null): void {
  setSurfaces(config ? [config] : []);
}

export const allSurfaces = (): readonly SurfaceConfig[] => all;

export const surfaceById = (id: string | null | undefined): SurfaceConfig | null =>
  all.find((s) => s.id === id) ?? null;

export const replyInApp = (surface: Pick<SurfaceConfig, "reply"> | null | undefined) => surface?.reply === "app";

/**
 * The surface replies are read on (`chat`): the one every delivery, nudge, reaction, relay and view is for. Null when
 * the server bridges none, or only surfaces whose replies stay in the app.
 */
export function surfaceOn(): SurfaceConfig | null {
  return all.find((s) => !replyInApp(s)) ?? null;
}

/**
 * The surface a message was bridged from (`meta.via`), null for any other message. A mark without its surface is the
 * chat surface's, the only one a server had before ADR 0322.
 */
export function surfaceOfMessage(meta: Record<string, unknown> | null | undefined): SurfaceConfig | null {
  const via = meta?.via as { kind?: unknown; surface?: unknown } | undefined;
  if (via?.kind !== "surface") return null;
  return typeof via.surface === "string" ? surfaceById(via.surface) : surfaceOn();
}

/** Whether the person forwarded the message on the surface it came through: its words are someone else's. */
export const forwardedThrough = (meta: Record<string, unknown> | null | undefined): boolean =>
  (meta?.via as { forwarded?: unknown } | undefined)?.forwarded === true;

export function surfaceAllowed(email: string, surface: SurfaceConfig | null = surfaceOn()): boolean {
  if (!surface) return false;
  return surface.only === null || surface.only.includes(email.toLowerCase());
}

/** One more surface of `SURFACES` (ADR 0322), as the config reads it. */
export interface ExtraSurface {
  token: string;
  id?: string;
  name: string;
  openUrl: string;
  only?: string[];
  reply?: SurfaceReply;
}

const surfaceOf = (s: {
  id?: string;
  name: string;
  openUrl: string;
  only?: string[];
  reply?: SurfaceReply;
}): SurfaceConfig => ({
  id: s.id ?? s.name.toLowerCase(),
  name: s.name,
  openUrl: s.openUrl,
  only: s.only?.length ? s.only : null,
  ...(s.reply === "app" ? { reply: "app" as const } : {}),
});

/**
 * Every surface from the server's config with the bridge token that speaks for it: `SURFACE_*` first (a `chat`
 * surface), then each of `SURFACES`. Empty without any.
 */
export function surfacesFromConfig(config: {
  SURFACE_BRIDGE_TOKEN?: string;
  SURFACE_NAME?: string;
  SURFACE_OPEN_URL?: string;
  SURFACE_ONLY?: string[];
  SURFACES?: ExtraSurface[];
}): { surface: SurfaceConfig; token: string }[] {
  const first = surfaceFromConfig(config);
  return [
    ...(first && config.SURFACE_BRIDGE_TOKEN ? [{ surface: first, token: config.SURFACE_BRIDGE_TOKEN }] : []),
    ...(config.SURFACES ?? []).map((s) => ({ surface: surfaceOf(s), token: s.token })),
  ];
}

/** The surface of `SURFACE_*`, or null without its token. */
export function surfaceFromConfig(config: {
  SURFACE_BRIDGE_TOKEN?: string;
  SURFACE_NAME?: string;
  SURFACE_OPEN_URL?: string;
  SURFACE_ONLY?: string[];
}): SurfaceConfig | null {
  if (!config.SURFACE_BRIDGE_TOKEN || !config.SURFACE_NAME || !config.SURFACE_OPEN_URL) return null;
  return surfaceOf({ name: config.SURFACE_NAME, openUrl: config.SURFACE_OPEN_URL, only: config.SURFACE_ONLY });
}
