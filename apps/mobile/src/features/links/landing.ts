/**
 * Where a screen lands when it leaves for another one, and the screens opened in place: pure, so the navigation
 * helpers (`@/ui/navigation`) and the tests share them. No imports, so anything may use it without a cycle.
 */

/** The tabs' roots: Conversas, Drive, Agentes, Caixa and Buscar. */
export const TAB_ROOTS = ["/", "/drive", "/agents", "/activity", "/search"] as const;

/** The signed-out side's start: like the tabs, it sits at the bottom of its stack. */
export const SIGN_IN = "/sign-in";

/**
 * `href`'s path: its query and hash left out, the app's scheme (`agenteschat://drive`) and its route groups (`/(main)`),
 * which name no place of their own.
 */
const pathOf = (href: string | { pathname?: string }) =>
  ((typeof href === "string" ? href : (href.pathname ?? "")).split(/[?#]/)[0] ?? "")
    .replace(/^[a-z][a-z\d+.-]*:\/{2,3}/i, "/")
    .replace(/\/\([^/]*\)/g, "") || "/";

/**
 * Whether `href` is a place already at the bottom of a stack (a tab's root, the sign-in): a screen leaving for it goes
 * back down to it instead of putting a second copy on top (expo-router makes a new route on `replace`, and the tabs
 * then sat twice in the stack).
 */
export function landsOnRoot(href: string | { pathname?: string }): boolean {
  const path = pathOf(href);
  return path === SIGN_IN || (TAB_ROOTS as readonly string[]).includes(path);
}

/** Whether `href` names one of the places at the tabs' foot: its own list is what the person expects to see. */
export function namesPlace(href: string | { pathname?: string }): boolean {
  const path = pathOf(href);
  return path !== "/search" && (TAB_ROOTS as readonly string[]).includes(path);
}

/** A pushed screen shown in place, without its slide (the start screen restored at launch, ADR 0108): its param. */
export const STILL_PARAM = "still";

/** `href` opened in place (`STILL_PARAM`), its other params kept. */
export const stillHref = (href: string) => `${href}${href.includes("?") ? "&" : "?"}${STILL_PARAM}=1`;

/** Whether a route's params say it was opened in place. */
export const isStill = (params: unknown): boolean =>
  typeof params === "object" && params !== null && (params as Record<string, unknown>)[STILL_PARAM] === "1";

/** A route of a stack, as its navigator holds it. */
export interface StackRoute {
  key: string;
  name: string;
  params?: object;
}

/** What a stack's navigator says of it (`navigation.getState()`), as much of it as is read here. */
export interface StackNow<R> {
  index?: number;
  routes: readonly R[];
}

/**
 * The screens of a stack that are up, the one in front last. expo-router keeps others after it, made ready for a tap on
 * an iPhone's preview: they are on no screen, and nothing goes back through them.
 */
export const routesUp = <R>(stack: StackNow<R> | undefined): readonly R[] =>
  stack ? stack.routes.slice(0, (stack.index ?? stack.routes.length - 1) + 1) : [];

/**
 * Whether the screen `key` of a stack stands right over its tabs. A stack that doesn't hold it yet (what a screen being
 * pushed reads as it is first drawn) is about to: what is on top now will be under it.
 */
export function overTabs(stack: StackNow<Pick<StackRoute, "key" | "name">> | undefined, key: string): boolean {
  const routes = routesUp(stack);
  const at = routes.findIndex((r) => r.key === key);
  return (at < 0 ? routes.at(-1) : routes[at - 1])?.name === "(tabs)";
}

type Routes = (StackRoute | Omit<StackRoute, "key">)[];

/**
 * The stack with the screen `under` put right beneath the one `key`, so Back goes there; null when it is there already
 * (`is`, of what stands beneath now). The new route has no key: the navigator gives it one.
 */
export function withScreenUnder(
  routes: readonly StackRoute[],
  key: string,
  under: Omit<StackRoute, "key">,
  is: (params: Record<string, unknown> | undefined) => boolean,
): Routes | null {
  const at = routes.findIndex((r) => r.key === key);
  if (at < 0) return null;
  const below = routes[at - 1];
  if (below?.name === under.name && is(below.params as Record<string, unknown> | undefined)) return null;
  return [...routes.slice(0, at), under, ...routes.slice(at)];
}

/**
 * A thread's screen opened from anywhere but its conversation (the Threads list, a notification, a link, another
 * conversation): the stack with its conversation right under it (`withScreenUnder`), at the thread's root (`m`), so Back
 * goes there as from a thread opened in it.
 */
export function withConversationUnder(
  routes: readonly StackRoute[],
  key: string,
  channelId: string,
  threadId: string,
): Routes | null {
  const here = routes.find((r) => r.key === key);
  if (!here) return null;
  return withScreenUnder(
    routes,
    key,
    { name: here.name, params: { channelId, m: threadId } },
    (below) => below?.channelId === channelId && !below.thread,
  );
}
