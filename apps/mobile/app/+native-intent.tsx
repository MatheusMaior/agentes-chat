import type { Href } from "expo-router";
import { callAsked, callHref, callPageLeaves, callPageTakes } from "@/features/calls/page";
import { appLinkFromUrl, liveActivityLinkHref } from "@/features/links/app-links";
import { workspaceOnScreen } from "@/features/links/on-screen";
import { openOwnPage } from "@/features/links/own-page";
import { rememberLink } from "@/features/links/pending";
import { goesTo } from "@/features/links/place-asked";
import { firstRunReturn, onboardingNow } from "@/features/onboarding/draft";
import { SHARE_ROUTE } from "@/features/share/inbox";
import { placeKey, signedInServers } from "@/lib/server";
import { router } from "@/ui/navigation";

/**
 * Every URL the system opens the app with (a universal link / App Link to the website, or `agenteschat://`), before
 * expo-router reads it: the website's address becomes the app's screen (`appLinkFromUrl`), and a page the app has no
 * screen for opens in the browser, the app staying where it was (on its start at launch). A screen of the workspace on
 * screen opens straight away; another workspace's, or one that needs a lookup, goes through `/link`. What another app
 * shared through the system's share sheet opens "Compartilhar com…"; the agents' island, the conversation it shows.
 */
export function redirectSystemPath(asked: { path: string; initial: boolean }): string {
  const screen = screenOf(asked);
  const starting = workspaceOnScreen() === null && signedInServers().includes(placeKey());
  const call = asked.initial ? null : callAsked(screen);
  // Handed on, the router would show it in the page on its way out, and it would go with that one.
  if (call && callPageLeaves()) {
    router.push(callHref(call) as Href);
    return "";
  }
  // A call, with the call page up, or coming with the app's first screens: that one shows it.
  if ((starting || !asked.initial) && callPageTakes(screen, starting) && !asked.initial) return "";
  // The place in front, asked for under the open search: no root would come to the front to put the search away.
  if (screen && !asked.initial) goesTo(screen);
  return screen;
}

function screenOf({ path, initial }: { path: string; initial: boolean }): string {
  try {
    // A sign-in coming back to the first run (Android hands the browser session's return to the app as a link too):
    // the step that opened it has it already, so nothing opens.
    if (firstRunReturn(path, onboardingNow() !== null)) return initial ? "/" : "";
    // The share extension opens the app with `agenteschat://dataUrl=…` (expo-share-intent): "Compartilhar com…".
    if (path.includes("dataUrl=")) return SHARE_ROUTE;
    // A tap on the agents' island (ADR 0210): the conversation it shows.
    const island = liveActivityLinkHref(path, workspaceOnScreen());
    if (island) return island;
    const link = appLinkFromUrl(path, workspaceOnScreen());
    if (!link) return path;
    if ("web" in link) {
      openOwnPage(path);
      return initial ? "/" : "";
    }
    // Signed out, the sign-in comes first; the link is opened right after it.
    if (link.href.startsWith("/link?")) rememberLink(link.href);
    return link.href;
  } catch {
    return initial ? "/" : path;
  }
}
