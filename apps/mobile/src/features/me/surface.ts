import type { Agent, SurfaceLink, SurfaceLinks } from "@agenteschat/client";
import { formatTimeLeft } from "@agenteschat/client/lib/actions";
import { rightHandName } from "@agenteschat/client/lib/right-hand";
import {
  hourLabel,
  isSurfaceLinkResult,
  RENEW_BEFORE_MS,
  type SurfaceLinkResult,
  type SurfaceRow,
  surfaceEntryOf,
  surfaceMarkUrl,
  surfaceViaName,
} from "@agenteschat/client/lib/surface-links";
import { surfaceVia } from "@agenteschat/client/lib/via";
import { formatPhone } from "@agenteschat/i18n/format";
import type { TFunction } from "i18next";

/** Linking the outside chat surface (ADR 0187) on the phone: the row in Notificações and its sheet. */

export type LinkStep = "code" | "confirm" | "linked";

/** The sheet's step: a pending link waits on the person's confirm, whatever else is linked. */
export function linkStep(row: SurfaceRow, linked: boolean): LinkStep {
  if (linked) return "linked";
  return row.kind === "pending" ? "confirm" : "code";
}

/**
 * Back from a surface's sign-in page, the params name the surface whose row opens its sheet and the result it shows
 * (an unknown one reads as none). Null when they name another surface or none.
 */
export const surfaceReturnOf = (
  params: { surface?: string; result?: string },
  id: string,
): { result: SurfaceLinkResult | undefined } | null =>
  params.surface === id ? { result: isSurfaceLinkResult(params.result) ? params.result : undefined } : null;

/** No code yet, or the shown one is about to run out. */
export const codeIsStale = (deadline: number | null, now: number) =>
  deadline === null || deadline - now <= RENEW_BEFORE_MS;

/** "Valid for 9:41" under the code. */
export const codeLeftText = (t: TFunction, deadline: number, now: number) =>
  t("openOnPhone.validFor", { time: formatTimeLeft(Math.max(0, deadline - now)) });

/**
 * Who the consent line and the sheet name: undefined only while the agents load. A workspace with no right hand, or
 * agents that failed to load, gets null (the generic label), and the server's confirm says why when it refuses.
 */
export const linkAssistant = (agents: {
  isPending: boolean;
  data?: readonly Pick<Agent, "builtin" | "name">[] | undefined;
}) => (agents.isPending ? undefined : rightHandName(agents.data));

/** A pending link whose 10 minutes ran out on this device's clock; a link removed by "Not me" has not. */
export const linkRanOut = (link: Pick<SurfaceLink, "expiresAt">, now: number) =>
  link.expiresAt !== null && Date.parse(link.expiresAt) <= now;

/**
 * Whether the code step says the emailed request ran out: the sheet still holds `asked` (opened from that email, and
 * nothing since started again) and no error says why instead, as one that ran out while the sheet was open does.
 */
export const askExpiredShown = (asked: boolean, error: string | null) => asked && !error;

/** The sender the confirm step names: the number formatted, and the surface's profile name. */
export const surfaceSenderText = (link: Pick<SurfaceLink, "display" | "profileName">) => ({
  display: link.display ? formatPhone(link.display) : null,
  profileName: link.profileName,
});

/**
 * What the row says beside the surface's name: a state under it (`sub`, `below`), what linking does behind its ⓘ
 * (`hint`).
 */
export function surfaceRowText(
  t: TFunction,
  row: Exclude<SurfaceRow, { kind: "hidden" }>,
  assistant: string | null,
  chat = true,
): { sub?: string; below?: string; hint?: string; value?: string } {
  if (row.kind === "pending") return { sub: t(chat ? "surface.row.pending" : "surface.app.pending") };
  if (row.kind === "active") {
    const { display, profileName } = row.link;
    return {
      sub: display ? formatPhone(display) : (profileName ?? undefined),
      ...(display && profileName ? { below: profileName } : {}),
      value: t("mobile.surface.on"),
    };
  }
  const none = chat ? "surface.row.none" : "surface.app.none";
  return {
    ...(assistant ? { hint: t(none, { assistant, surface: row.surface }) } : {}),
    value: t("surface.row.link"),
  };
}

/**
 * The workspace that answers on the surface, as its row shows it: its name among the ones the link can answer in
 * (`surfaceWorkspacesOf`), and "Choose a workspace" once it is none of them.
 */
export const surfaceWorkspaceText = (
  t: TFunction,
  link: Pick<SurfaceLink, "orgId">,
  workspaces: readonly { orgId: string; name: string }[],
) => workspaces.find((w) => w.orgId === link.orgId)?.name ?? t("surface.workspace.choose");

/**
 * The tag on a person's message written on the surface, or null. `data`: the links answer, for the surface's name.
 * `mark`: the surface's logo's path, for one written there (a forwarded one keeps the quote glyph). `href`: the
 * person's own post there, which a tap opens (ADR 0322).
 */
export function surfaceTagText(
  t: TFunction,
  meta: Record<string, unknown> | null | undefined,
  person: string,
  data: SurfaceLinks | null | undefined,
  locale?: string,
): { label: string; hint: string; mark: string | null; href: string | null } | null {
  const via = surfaceVia(meta);
  if (!via) return null;
  const surface = surfaceViaName(via.surface, surfaceEntryOf(data, via.surface)?.surface?.name, locale);
  return via.forwarded
    ? {
        label: t("surface.forwarded", { surface }),
        hint: t("surface.forwardedTip", { person, surface }),
        mark: null,
        href: via.url,
      }
    : {
        label: t("surface.via", { surface }),
        hint: t("surface.viaTip", { person, surface }),
        mark: surfaceMarkUrl(via.surface),
        href: via.url,
      };
}

/** The quiet hours as the nudge row shows them: "22:00 to 8:00" on the reader's clock (ADR 0234). */
export const quietHoursText = (t: TFunction, locale: string, nudge: SurfaceLink["nudge"]) =>
  t("surface.nudge.quietRange", { from: hourLabel(locale, nudge.quietFrom), to: hourLabel(locale, nudge.quietTo) });
