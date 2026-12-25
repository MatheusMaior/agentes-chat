import { CLOUD_SERVER } from "@agenteschat/client/lib/server";
import type { IconName } from "@/ui";
import { rubberband } from "../chat/pull";
import { type WorkRow, workRows } from "../me/logic";
import type { ServerWorkspaces } from "../me/workspaces-logic";

/**
 * The menu under Conversas (ADR 0035, addendum of 2026-12-22): its numbers, the math of the finger that uncovers it
 * (worklets, run on the UI thread) and what it lists, tested without a phone. The home lies over the menu and slides off
 * to the right with the finger, point for point; what is in the menu follows it, each row a little behind the one above.
 */

/**
 * What stays of the home beside the open menu: the column its rows' pictures stand in (20 of margin, 50, 8 past them),
 * so you still see who is there. The way back is that strip.
 */
export const STRIP = 78;
/** The menu's widest: on a wide phone the strip grows, never the rows. */
const WIDEST = 340;
/** The menu's width on a screen this wide: how far the home goes. */
export const menuWidth = (screen: number) => Math.max(0, Math.min(WIDEST, screen - STRIP));

/**
 * The pull takes a move this far to the side, less up or down (`START_OFF`): a scroll stays the list's, and a row that
 * waits open on its swipe's keys takes the finger first (9, `ui/swipe`).
 */
export const START = { ios: 12, android: 16 } as const;
/**
 * The same pull on a shelf of the home that stands at its start (the favorites, the widgets): there Android's scroll view
 * takes a drag at the system's own 8, either way, so the pull does first.
 */
export const SHELF_START = { ios: 12, android: 8 } as const;
export const START_OFF = 8;
/** Android: not from the screen's left edge, where the system's back gesture lives (on a tab's root it leaves the app). */
export const ANDROID_EDGE = 32;
/**
 * Pulled this far, either way, letting go carries it through (one tap in the hand as it is crossed); back under `UNARM`
 * it no longer does, so a finger resting on the line never flickers it.
 */
export const ARM = 104;
export const UNARM = 80;
/** How far the speed it is let go at carries it (seconds of travel at that speed): a short flick goes through too. */
export const FLICK_S = 0.12;
/** What the home still gives past where it rests open. */
const GIVE = 120;

/**
 * How the home settles once let go, at the finger's own speed: to its side with a trace of give, back over the menu with
 * none (it must never show the menu again past its own edge). And the plate behind the workspace you are in, on its way
 * to the one picked.
 */
export const OPENS = { duration: 400, dampingRatio: 0.86 } as const;
export const CLOSES = { duration: 340, dampingRatio: 1, overshootClamping: true } as const;
export const PLATE = { duration: 320, dampingRatio: 0.82 } as const;
/**
 * A workspace picked: the menu closes this long after the tap at the earliest, once the plate has reached it, so you see
 * where you are going before you are there.
 */
export const PICK_MS = 210;

/** Where the home stands for a finger at `x`: under it, giving less and less past the menu's width, never past its own place. */
export function follow(x: number, width: number): number {
  "worklet";
  if (x <= 0) return 0;
  return x > width ? width + rubberband(x - width, GIVE) : x;
}

/** Whether letting go now carries it through, `moved` along its way; `was`: whether it did a moment ago. */
export function armedAt(moved: number, was: boolean): boolean {
  "worklet";
  return moved >= (was ? UNARM : ARM);
}

/** Let go `moved` along its way at `speed` (against it: negative): through, or back where it was. */
export function goesThrough(moved: number, speed: number, armed: boolean): boolean {
  "worklet";
  return armedAt(moved + speed * FLICK_S, armed);
}

/** How much of its way the home has gone, 0 to 1. */
export function progress(x: number, width: number): number {
  "worklet";
  return width > 0 ? Math.max(0, Math.min(1, x / width)) : 0;
}

/** How far to the left of its place a row of the menu stands: `lag`, its place in the column, the later the further. */
export function rowShift(p: number, lag: number): number {
  "worklet";
  return p === 1 ? 0 : (p - 1) * (20 + lag * 3);
}

/** How much of a row shows: nothing over the first points, whole before the home rests. */
export function rowShows(p: number): number {
  "worklet";
  return Math.max(0, Math.min(1, p * 1.25 - 0.15));
}

/** The first points of the way, over which the home's corners become the screen's own and its edge comes in. */
const LIFT = 20;
export function lift(x: number): number {
  "worklet";
  return Math.max(0, Math.min(1, x / LIFT));
}

/**
 * The workspace's name over Conversas: its size beside a large title's (28), and how much of it is left once the list
 * has scrolled `TITLE_FOLD` under the bar.
 */
export const TITLE = { size: 0.9, folded: 0.76 } as const;
const TITLE_FOLD = 40;
export function titleScale(y: number): number {
  "worklet";
  const p = Math.max(0, Math.min(1, y / TITLE_FOLD));
  return 1 + (TITLE.folded - 1) * p;
}

/** Each place the menu opens, a screen pushed over the tabs, with the words and the icon it has in Você. */
export const PLACES: Record<WorkRow, { label: string; icon: IconName; href: string }> = {
  issues: { label: "mobile.me.issues", icon: "checkc", href: "/issues" },
  threads: { label: "mobile.threads.title", icon: "reply", href: "/conversations/threads" },
  calendar: { label: "calendar.title", icon: "calendar", href: "/calendar" },
  dashboards: { label: "mobile.me.dashboards", icon: "chart", href: "/dashboards" },
  store: { label: "appStore.title", icon: "apps", href: "/connectors/store" },
  members: { label: "members.title", icon: "members", href: "/me/members" },
  team: { label: "team.title", icon: "members", href: "/team" },
  skills: { label: "skills.title", icon: "sparkle", href: "/settings/skills" },
  code: { label: "shell.code", icon: "code", href: "/coding" },
  wiki: { label: "wiki.title", icon: "file", href: "/wiki" },
  memory: { label: "mobile.memory.title", icon: "brain", href: "/memory" },
  archived: { label: "channel.archivedTitle", icon: "archive", href: "/archived-channels" },
};

/** What the menu lists in sight, the most opened first: what the bar at the foot of the tabs doesn't have. */
const IN_SIGHT: readonly WorkRow[] = ["issues", "threads", "calendar", "dashboards", "store", "members"];

/**
 * The menu's places, those in sight and the rest under "More": Você's work rows, whole, so everything is one pull and a
 * tap away. A personal workspace has its people in Settings and its team here (ADR 0159). `gone`: the ones there is
 * nothing in for this person now (no archived channel, no code session).
 */
export function menuPlaces({ personal, gone }: { personal: boolean; gone: ReadonlySet<WorkRow> }): {
  first: WorkRow[];
  more: WorkRow[];
} {
  const shown = (place: WorkRow) => !gone.has(place);
  const first = IN_SIGHT.map((place) => (place === "members" && personal ? "team" : place)).filter(shown);
  return { first, more: workRows(personal).filter((place) => shown(place) && !first.includes(place)) };
}

/** Workspaces in the menu before the rest go under "See all", which would otherwise push the places out of sight. */
const WORKSPACES = 6;

/** A workspace in the menu, on the place it opens in. */
export interface MenuWorkspace {
  key: string;
  group: ServerWorkspaces;
  org: ServerWorkspaces["orgs"][number];
  here: boolean;
}

/**
 * The workspaces as the menu lists them: one list, each server's in its own order, so a row never changes place under a
 * thumb that knows it. Past `WORKSPACES` the last ones give way to "See all" (`rest`, how many, with `unread` in them),
 * never the one open. A server that didn't answer and has nothing known to list is still one of yours (`silent`), and
 * so is another account of yours with no workspace yet (`bare`), which nothing else would lead to.
 */
export function menuWorkspaces(
  groups: readonly ServerWorkspaces[],
  openOrgId: string,
): { rows: MenuWorkspace[]; rest: number; unread: number; bare: ServerWorkspaces[]; silent: ServerWorkspaces[] } {
  const silent = groups.filter((group) => group.failed);
  const bare = groups.filter((group) => group.none);
  const all = groups.flatMap((group) =>
    group.orgs.map((org) => ({
      key: `${group.place} ${org.id}`,
      group,
      org,
      here: group.current && org.id === openOrgId,
    })),
  );
  if (all.length <= WORKSPACES) return { rows: all, rest: 0, unread: 0, bare, silent };
  const rows = all.slice(0, WORKSPACES - 1);
  const open = all.find((w) => w.here);
  if (open && !rows.includes(open)) rows[rows.length - 1] = open;
  const hidden = all.filter((w) => !rows.includes(w));
  return { rows, rest: hidden.length, unread: hidden.reduce((sum, w) => sum + w.org.unread, 0), bare, silent };
}

/**
 * Where a workspace lives, under its name, once the phone has more than one place to tell apart: the server ("Cloud",
 * or its host), and whose account it is where the phone has several there (ADR 0183). Null with one place.
 */
export function placeName(group: ServerWorkspaces, places: number, cloud: string): string | null {
  if (places < 2) return null;
  const server = group.server === CLOUD_SERVER ? cloud : group.host;
  return group.several && group.email ? `${server} · ${group.email}` : server;
}
