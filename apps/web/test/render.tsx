import type { ApiClient, SocketFactory } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { shownWhole } from "@agenteschat/client/lib/message-length";
import { domWindow } from "@agenteschat/ui/testing/dom";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { type ReactNode, StrictMode } from "react";
import { AppProviders, type AppServices } from "@/app/providers";
import { createQueryClient } from "@/app/query-client";
import type { RouterContext } from "@/app/router-context";
import { backToSignIn } from "@/app/unauthorized";
import type { AuthClient } from "@/auth/client";
import type { ConnectCallMedia } from "@/calls/media";
import { OrgProvider } from "@/components/org-context";
import { forgetComposerDrafts } from "@/hooks/useComposerDraft";
import { createI18n, type LocaleCode, setLocale } from "@/i18n";
import { queryVisible } from "@/lib/activity-dom";
import { forgetComposerFiles } from "@/lib/composer-files";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { createToastStore } from "@/lib/toast";
import { RealtimeProvider } from "@/realtime/context";
import { routeTree } from "@/routeTree.gen";
import { fakeLiveOf } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { fakeSockets } from "./fake-socket";
import { fakeCallMedia } from "./fakes/calls";

// Screen tests check end states: with reduced motion, streamed text shows whole at once and scrolls
// jump instead of gliding. The reveal pace itself is unit-tested in `chat-motion.test.ts`.
domWindow().happyDOM.settings.device.prefersReducedMotion = "reduce";

export function makeServices(
  api: ApiClient,
  auth: AuthClient = createFakeAuth().auth,
  createSocket: SocketFactory = fakeSockets().factory,
  onUnauthorized: () => void = () => {},
): AppServices {
  const toasts = createToastStore();
  const i18n = createI18n("pt-BR");
  const queryClient = createQueryClient({
    onUnauthorized,
    onMutationError: (m) => toasts.show(m, "error"),
    describeError: (error) => errorText(i18n.t, error, i18n.language),
  });
  // A query that retries by itself (an invitation that got no answer) does so at once.
  queryClient.setDefaultOptions({ queries: { retry: false, retryDelay: 0, refetchOnWindowFocus: false } });
  return { api, auth, queryClient, i18n, toasts, createSocket, connectCall: fakeCallMedia(api) };
}

/** Lets pending promises and React updates settle. */
export async function settle(times = 3) {
  for (let i = 0; i < times; i++) await act(() => new Promise((r) => setTimeout(r, 0)));
}

/**
 * Waits for what a secret's send led to. The value is sealed first (WebCrypto, off the JS thread), which on a loaded
 * machine outlasts any number of `settle` ticks.
 */
export const afterSealing = (check: () => void) => waitFor(check, { timeout: 10_000 });

export const screen = () => within(document.body);

/** A routine's row, by its name. */
export const routineRow = (name: string) =>
  screen().getByText(name, { selector: ".routine-row__name > span" }).closest("li") as HTMLElement;
/** Opens a row, and hands back the details. */
export async function openRoutine(name: string) {
  fireEvent.click(within(routineRow(name)).getByRole("button"));
  await settle(4);
  return screen().getByRole("dialog", { name });
}

/** Opens the ⋯ ("Mais opções") inside `scope` from the keyboard, as Radix menus open in a test, and returns the menu. */
export async function openMore(scope: HTMLElement) {
  const trigger = within(scope).getByRole("button", { name: "Mais opções" });
  trigger.focus();
  await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
  await settle(4);
  return within(screen().getByRole("menu"));
}

/** A menu entry's own name, without its description or the value at its end. */
const entryName = (item: HTMLElement) => {
  const label = item.querySelector(".ac-menu__label");
  return label?.querySelector(":scope > span:not(.ac-menu__desc)")?.textContent ?? label?.textContent ?? "";
};

/**
 * The entries of the ⋯ inside `scope`, by name, with what each says under it and at its end, and `faint` on one that
 * shows but can't be picked; then it closes.
 */
export async function moreItems(scope: HTMLElement) {
  const menu = await openMore(scope);
  const items = menu.getAllByRole("menuitem").map((i) => ({
    name: entryName(i),
    description: i.querySelector(".ac-menu__desc")?.textContent ?? null,
    hint: i.querySelector(".ac-menu__hint")?.textContent ?? null,
    ...(i.hasAttribute("data-disabled") ? { faint: true } : {}),
  }));
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  await settle(2);
  return items;
}

/** Picks the entry named `name` in the ⋯ inside `scope`. */
export async function pickMore(scope: HTMLElement, name: string) {
  const menu = await openMore(scope);
  const item = menu.getAllByRole("menuitem").find((i) => entryName(i) === name);
  if (!item) throw new Error(`no "${name}" in the menu`);
  await act(async () => fireEvent.click(item));
  await settle(4);
}

/** A row of an agent's Apps tab (an app, a mailbox, a database, Approvals…), by its name; null when it isn't there. */
export const agentAppRow = (name: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(".ac-setrow--mark")].find(
    (row) => row.querySelector(".ac-setrow__title")?.textContent === name,
  ) ?? null;

const topDialog = () => screen().getAllByRole("dialog").at(-1) as HTMLElement;

/** Opens that row, and hands back its dialog. */
export async function openAgentApp(name: string) {
  const row = agentAppRow(name);
  if (!row) throw new Error(`no "${name}" on the Apps tab`);
  await act(async () => fireEvent.click(row));
  await settle(6);
  return topDialog();
}

/** Gives the agent an app it doesn't use yet, from "Adicionar app", and hands back the dialog it opens. */
export async function addAgentApp(name: string) {
  const trigger = screen().getByRole("button", { name: "Adicionar app" });
  trigger.focus();
  await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
  await settle(4);
  const item = within(screen().getByRole("menu"))
    .getAllByRole("menuitem")
    .find((i) => entryName(i) === name);
  if (!item) throw new Error(`no "${name}" to add`);
  await act(async () => fireEvent.click(item));
  await settle(6);
  return topDialog();
}

/**
 * A channel's settings, opened as a person does: the channel's name in its header opens the channel's menu, and
 * "Editar canal" ("Detalhes" for one who doesn't manage it) opens them. Returns the dialog.
 */
export async function openChannelSettings(scope: HTMLElement = screen().getByRole("main")) {
  const trigger = scope.querySelector<HTMLElement>(".channel__header .channel__name-menu");
  if (!trigger) throw new Error("no channel name in the header");
  trigger.focus();
  await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
  await settle(4);
  const item = within(screen().getByRole("menu"))
    .getAllByRole("menuitem")
    .find((i) => ["Editar canal", "Detalhes do canal"].includes(entryName(i)));
  if (!item) throw new Error("no Editar canal in the channel's menu");
  await act(async () => fireEvent.click(item));
  await settle(4);
  return screen().getByRole("dialog");
}

/** A conversation header's search field, opened from its icon when it is still closed. */
export function headerSearchBox(header = queryVisible(".channel__header")) {
  if (!header) throw new Error("no visible conversation header");
  const field = () => within(header).queryByRole("combobox", { name: "Buscar" }) as HTMLInputElement | null;
  if (!field()) fireEvent.click(within(header).getByRole("button", { name: "Buscar" }));
  return field() as HTMLInputElement;
}

/**
 * The app in another language, as a person's pick shows it, the page's `lang` too: CI's geometry capture keeps a
 * screen per language, so a test's worst case in German or Japanese is measured there.
 */
export async function showIn(services: { i18n: AppServices["i18n"] }, lang: LocaleCode) {
  await act(async () => setLocale(lang, services.i18n));
  await settle(4);
  // Only words changed, which the capture doesn't watch for: it saves the screen in this language now.
  (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
}

/** A talk line's words ("Ada ⇄ Atlas"), its arrows icon read as "⇄". */
export function talkWords(line: Element | null | undefined) {
  const text = line?.querySelector(".ac-eventpill__text")?.cloneNode(true) as HTMLElement | undefined;
  for (const arrows of text?.querySelectorAll(".talk-line__arrows") ?? []) arrows.replaceWith(" ⇄ ");
  return text?.textContent;
}

/** A talk line's state as its arrows carry it: their tone, and the words their label ends with. Null once done. */
export function talkState(line: Element | null | undefined) {
  const arrows = line?.querySelector(".talk-line__arrows");
  const tone = arrows?.getAttribute("class")?.match(/talk-line__arrows--(\w+)/)?.[1];
  if (!arrows || !tone) return null;
  const label = arrows.getAttribute("aria-label") ?? "";
  return { tone, words: label.slice(label.lastIndexOf(", ") + 2) };
}

/**
 * Elements matching `selector` are on screen once observed, as a browser's IntersectionObserver says (happy-dom's
 * never answers): what streams only while on screen, like the browser card in the conversation, streams. Returns
 * the undo.
 */
export const onScreen = (selector: string) => observedAs(selector, true);

/**
 * Elements matching `selector` are out of view once observed: a request waiting for you (`[data-ask-id]`) is then
 * one the activity bar speaks for. Returns the undo.
 */
export const offScreen = (selector: string) => observedAs(selector, false);

function observedAs(selector: string, isIntersecting: boolean) {
  const native = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    answer: IntersectionObserverCallback;
    constructor(answer: IntersectionObserverCallback) {
      this.answer = answer;
    }
    observe(target: Element) {
      if (target.matches(selector))
        this.answer([{ isIntersecting, target } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = native;
  };
}

/**
 * A dialog that closes stays on screen until `endExit`, as a browser keeps it through its exit animation (Radix waits
 * for one): what it shows while it closes can be checked. The next app rendered starts without it.
 */
export function exitsLast() {
  const sheet = document.createElement("style");
  sheet.dataset.exitsLast = "";
  sheet.textContent = '.ac-dialog[data-state="closed"] { animation-name: dialog-out; }';
  document.head.append(sheet);
}

/** Ends the exit of a dialog that `exitsLast` keeps on screen. */
export const endExit = (dialog: Element) =>
  act(async () => void fireEvent.animationEnd(dialog, { animationName: "dialog-out" }));

const forgetExits = () => {
  for (const sheet of document.querySelectorAll("style[data-exits-last]")) sheet.remove();
};

/**
 * Renders one page inside the app providers and a minimal router (for
 * `<Link>`), optionally inside an organization (sidebar context + realtime).
 */
export async function renderPage(
  node: ReactNode,
  options: {
    api: ApiClient;
    auth?: AuthClient;
    org?: boolean;
    createSocket?: SocketFactory;
    path?: string;
  },
) {
  forgetExits();
  // A live file's socket reaches the fake API's live server (ADR 0196); the rest are the test's to drive.
  const sockets = fakeSockets({ live: fakeLiveOf.get(options.api)?.server });
  const createSocket = options.createSocket ?? sockets.factory;
  const services = makeServices(options.api, options.auth, createSocket);
  const me = await options.api.account.me();
  const content =
    options.org && me?.organizations[0] ? (
      <OrgProvider org={me.organizations[0]} me={me}>
        <RealtimeProvider orgId={me.organizations[0].id} createSocket={createSocket}>
          {node}
        </RealtimeProvider>
      </OrgProvider>
    ) : (
      node
    );
  const root = createRootRouteWithContext<RouterContext>()({ component: Outlet });
  const page = createRoute({ getParentRoute: () => root, path: "$", component: () => content });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [options.path ?? "/page"] }),
    context: { queryClient: services.queryClient, api: options.api },
  });
  const result = render(
    <AppProviders services={services}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  await settle();
  return { ...result, services, router, sockets };
}

/**
 * Renders the real app routes (route guards, redirects) at `path`. `strict`: inside StrictMode, as development runs
 * the app (every effect twice on mounting).
 */
export async function renderApp(
  path: string,
  options: {
    api: ApiClient;
    auth?: AuthClient;
    createSocket?: SocketFactory;
    strict?: boolean;
    /** A reload of the same browser: keep what this browser wrote down (unsent composer text). */
    reload?: boolean;
    /** Calls' media, when the test brings its own. */
    connectCall?: ConnectCallMedia;
  },
) {
  // Unsent composer text lives in localStorage, a flow's way back in sessionStorage: an app starts like a fresh
  // browser unless the test reloads one.
  if (!options.reload) {
    forgetComposerDrafts();
    sessionStore.remove(STORAGE_KEYS.flowReturn);
  }
  // Messages shown whole live as long as the app does: a reload, or the next test, starts with none.
  shownWhole.clear();
  // Files in the composers live in memory: a reload starts with the ones each draft kept.
  forgetComposerFiles();
  // Each app starts in its own language (pt-BR), whatever page language a test before it showed (`showIn`).
  document.documentElement.lang = "";
  forgetExits();
  const sockets = fakeSockets({ live: fakeLiveOf.get(options.api)?.server });
  // An ended session is answered as the app answers it (`main.tsx`).
  const services: AppServices = makeServices(options.api, options.auth, options.createSocket ?? sockets.factory, () =>
    backToSignIn({ router, ...services }),
  );
  if (options.connectCall) services.connectCall = options.connectCall;
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient: services.queryClient, api: options.api },
  });
  const app = (
    <AppProviders services={services}>
      <RouterProvider router={router} />
    </AppProviders>
  );
  const result = render(options.strict ? <StrictMode>{app}</StrictMode> : app);
  await settle(6);
  return { ...result, services, router, sockets };
}
