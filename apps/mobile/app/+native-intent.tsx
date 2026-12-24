import type { Href } from "expo-router";
import { sectionSheetHref, withPath } from "@/features/dock/logic";
import { placeNow } from "@/features/dock/sheets";
import { appLinkFromUrl, liveActivityLinkHref } from "@/features/links/app-links";
import { workspaceOnScreen } from "@/features/links/on-screen";
import { openOwnPage } from "@/features/links/own-page";
import { rememberLink } from "@/features/links/pending";
import { firstRunReturn, onboardingNow } from "@/features/onboarding/draft";
import { SHARE_ROUTE } from "@/features/share/inbox";
import { somethingHeld } from "@/features/shared/hold-screen";
import { router } from "@/ui/navigation";

/** The app's own scheme, before the path a URL in it carries (`agenteschat://chat/<id>`). */
const OWN_SCHEME = /^agenteschat:\/\/\/?/i;

/**
 * A path of the app sent where the app's own link to it goes on this phone now (`placeNow`): while a section sheet is
 * up, a conversation or a tab's root opens under it and the sheet closes; on the iPhone's toolbar a section's tab root
 * opens its sheet. A URL from outside is followed by expo-router itself, never by the app's router
 * (`@/ui/navigation`), so in one action: the sheet is never closed first with the link followed after it. As a link
 * from outside, it goes back down to a screen already open on its way, a tab's root included, and a conversation takes
 * the place of one in front under the sheet, as it does with no sheet up. That one action would take the sheet with
 * what isn't saved in it: then the app's router follows it, which asks first, and the URL opens nothing by itself.
 */
function placed(href: string): string {
  const place = placeNow(href);
  if (place.kind === "base" || place.kind === "leave") {
    if (!somethingHeld()) return String(withPath(href, place.path));
    router.navigate(href as Href);
    return "";
  }
  if (place.kind === "sheet") return String(withPath(href, sectionSheetHref(place.section)));
  return href;
}

/**
 * Every URL the system opens the app with (a universal link / App Link to the website, or `agenteschat://`), before
 * expo-router reads it: the website's address becomes the app's screen (`appLinkFromUrl`), and a page the app has no
 * screen for opens in the browser, the app staying where it was (on its start at launch). A screen of the workspace on
 * screen opens straight away; another workspace's, or one that needs a lookup, goes through `/link`. What another app
 * shared through the system's share sheet opens "Compartilhar com…"; the agents' island, the conversation it shows.
 * Each screen opens where the app's own link to it would (`placed`).
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  try {
    // A sign-in coming back to the first run (Android hands the browser session's return to the app as a link too):
    // the step that opened it has it already, so nothing opens.
    if (firstRunReturn(path, onboardingNow() !== null)) return initial ? "/" : "";
    // The share extension opens the app with `agenteschat://dataUrl=…` (expo-share-intent): "Compartilhar com…".
    if (path.includes("dataUrl=")) return SHARE_ROUTE;
    // A tap on the agents' island (ADR 0210): the conversation it shows.
    const island = liveActivityLinkHref(path, workspaceOnScreen());
    if (island) return placed(island);
    const link = appLinkFromUrl(path, workspaceOnScreen());
    if (!link) {
      // The app's own scheme: its path, placed; the URL as it came where nothing changes.
      const own = OWN_SCHEME.test(path) ? `/${path.replace(OWN_SCHEME, "")}` : null;
      const there = own === null ? null : placed(own);
      return there !== null && there !== own ? there : path;
    }
    if ("web" in link) {
      openOwnPage(path);
      return initial ? "/" : "";
    }
    // Signed out, the sign-in comes first; the link is opened right after it.
    if (link.href.startsWith("/link?")) rememberLink(link.href);
    return placed(link.href);
  } catch {
    return initial ? "/" : path;
  }
}
