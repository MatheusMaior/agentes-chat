import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { useOrgIfAny } from "@/components/org-context";
import { PRODUCT_NAME } from "@/i18n";
import { useDocumentTitle } from "./desktop";

/** A piece of a tab's title. One not known yet (still loading) is left out. */
export type TitlePart = string | null | undefined | false;

/** Between a title's pieces, as a channel's "#loja · Acme". */
const SEPARATOR = " · ";
/** A piece longer than this (a thread named by its first message) is cut at a word. */
const PART_MAX = 80;

/** One line, cut at the last word before `PART_MAX` with "…", never inside an emoji. */
function titlePart(part: TitlePart): string {
  const line = part ? part.replace(/\s+/g, " ").trim() : "";
  if (line.length <= PART_MAX) return line;
  let head = line.slice(0, PART_MAX);
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  const at = head.lastIndexOf(" ");
  return `${(at > PART_MAX * 0.6 ? head.slice(0, at) : head).trimEnd()}…`;
}

/** A tab's title from its pieces, most specific first: "Onboarding · Wiki · Acme". Empty pieces are left out. */
export const tabTitle = (parts: readonly TitlePart[]) => parts.map(titlePart).filter(Boolean).join(SEPARATOR);

/**
 * The tab's title (the window's name in the desktop app) while a page is on screen: what it shows, most specific
 * first, then where it is. In a team's workspace the workspace's name ends it ("Onboarding · Wiki · Acme"). A
 * personal workspace's name says nothing to anyone (ADR 0159), so there, as outside any workspace, the product's name
 * ends it ("Início · agentes.chat"; a registered host's own name in its place, `brandTabTitle`).
 *
 * One component per screen names it: the page itself, never a part of it, nor a page shown in a side panel (`null`:
 * the page beside it keeps the tab). With no piece known yet the app's own title stays until one is.
 */
export function usePageTitle(parts: readonly TitlePart[] | null) {
  const org = useOrgIfAny()?.org;
  const what = parts ? tabTitle(parts) : "";
  const where = titlePart(org && !isPersonal(org) ? org.name : PRODUCT_NAME);
  useDocumentTitle(what ? [what, where].filter(Boolean).join(SEPARATOR) : undefined);
}
