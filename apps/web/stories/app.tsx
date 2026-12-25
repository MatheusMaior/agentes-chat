import type { ApiClient, SocketFactory } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { shownWhole } from "@agenteschat/client/lib/message-length";
import { isAppLocale } from "@agenteschat/i18n/locale";
import { redrawSkies, SKY_FRAME_MS, seededRandom, trackInput } from "@agenteschat/ui";
import type { StoryContext, StoryObj } from "@storybook/react-vite";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { createPortal } from "react-dom";
import { AppProviders, type AppServices } from "@/app/providers";
import { createQueryClient } from "@/app/query-client";
import { DesktopWindowButtons } from "@/components/DesktopWindowButtons";
import { type LocaleCode, loadI18n, rememberLocale } from "@/i18n";
import { desktopWindowButtons } from "@/lib/desktop";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { createToastStore } from "@/lib/toast";
import { routeTree } from "@/routeTree.gen";
import { createFakeApi, type FakeState, fakeLiveOf, NOW, seedState } from "../test/fake-api";
import { createFakeAuth } from "../test/fake-auth";
import { FakeSocket, fakeSockets } from "../test/fake-socket";
import { fakeCallMedia } from "../test/fakes/calls";
import { withAgentScreen } from "./agent-screen";
import { type DesktopApp, openInDesktopApp } from "./desktop";
import { englishAnswers, inEnglish } from "./english";
import { forgetStorage } from "./fresh";

export { ADA_ID, ATLAS_ID, ENG_ID, GENERAL_ID, NOW, ORG_ID } from "../test/fake-api";

type ScreenOptions = {
  /** Overrides for `seedState`, or a function that changes the seeded state (its return value replaces it). */
  state?: Partial<FakeState> | ((state: FakeState) => FakeState | undefined);
  /** The app's language when the catalog's `locale` global is left at English. */
  locale?: LocaleCode;
  /**
   * Puts things on the fake server's parts that `seedState` has no field for (`fakeDashboardsOf.get(api)`,
   * `fakeMachinesOf.get(api)`, ...), before the app reads anything.
   */
  prepare?: (api: ApiClient) => unknown;
  /** Runs once the app has loaded its data. */
  play?: StoryObj["play"];
  /** The story pictures the root's crash or not-found screen: any other story that lands on one fails. */
  notice?: boolean;
  /** Writes the play leaves in flight (a row's loader while it invites), which the screen settles around. */
  writes?: number;
  /** Agents' desktops show a still picture, their browsers a still page (`agent-screen.ts`); else neither answers. */
  agentScreen?: boolean;
  /** The page inside the desktop app's main window (`desktop.ts`), on a Mac with `{}`. */
  desktop?: DesktopApp;
};

/**
 * Freezes the page's clock at the fake workspace's `NOW`, as the picture capture does, so "2 min ago" reads the same
 * for a person opening the story.
 */
function fixClock() {
  const fixed = NOW.getTime();
  if (Date.now() === fixed) return;
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args: unknown[]) {
      // @ts-expect-error: Date's overloads, forwarded as given.
      super(...(args.length ? args : [fixed]));
    }
    static override now() {
      return fixed;
    }
  }
  globalThis.Date = FixedDate as DateConstructor;
}

/**
 * The fake workspace is seeded in Portuguese: a story shows it in English, whatever the app's language. Before the
 * story's own changes, which may look a seeded name up, and after them, for what a fake's helper added.
 */
const seeded = (option: ScreenOptions["state"]) => {
  if (typeof option !== "function") return inEnglish(asShipped(seedState(option)));
  const state = inEnglish(asShipped(seedState()));
  return inEnglish(option(state) ?? state);
};

/**
 * The tests' Walter sees every agent's work (`showActivity`). A person's account starts without it: the pictures show
 * what a new account sees, and a story about the work turns it on.
 */
function asShipped(state: FakeState) {
  for (const org of state.me?.organizations ?? []) org.showActivity = false;
  return state;
}

async function startApp(path: string, options: ScreenOptions, globals: StoryContext["globals"]) {
  fixClock();
  // As the app's start does: a ring drawn on what a play clicked or typed into would be one no mouse or finger sees.
  trackInput();
  // The previous story held it (`holdStill`); Storybook changes stories without reloading the page.
  delete (performance as { now?: unknown }).now;
  // Seeded again for each story, after the catalog's own start drew a varying count: the skies place their pixel
  // agents with it, so they stand in the same places on every opening.
  Math.random = seededRandom(path);
  const locale: LocaleCode =
    isAppLocale(globals.locale) && globals.locale !== "en" ? globals.locale : (options.locale ?? "en");
  const theme = globals.theme === "dark" ? "dark" : "light";
  // What a browser keeps between visits is the app's start here: each story starts like a fresh browser, or one
  // story's saved view (a sidebar section folded, a list picked over cards) is the next one's picture. Again here, for
  // a story opened after another without a page load (the catalog's preview forgets it on each load).
  forgetStorage();
  shownWhole.clear();
  // The app follows the person's picks (this browser's and the server's) over the catalog's toolbar: they are the
  // toolbar's here. The fake server's Walter picked Portuguese otherwise.
  storage.set(STORAGE_KEYS.theme, theme);
  rememberLocale(locale, false);
  document.documentElement.lang = locale;
  const state = seeded(options.state);
  if (state.me) state.me.user = { ...state.me.user, locale, localeAuto: false };

  const api = createFakeApi(state);
  englishAnswers(api);
  await options.prepare?.(api);
  const i18n = await loadI18n(locale);
  openInDesktopApp(options.desktop, i18n, state);
  // Whether it is agentes.chat Cloud is asked in more than one read: a story's answers agree.
  state.authConfig = {
    cloud: state.instance?.cloud ?? state.edition !== "selfhost",
    ...state.authConfig,
  };
  const toasts = createToastStore();
  const queryClient = createQueryClient({
    onUnauthorized: () => {},
    onMutationError: (m) => toasts.show(m, "error"),
    describeError: (error) => errorText(i18n.t, error, i18n.language),
  });
  // setDefaultOptions replaces the defaults whole: the app's own (how long a read stays fresh) are kept.
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: false } });
  // The fake server is always reachable: every socket opens at once (a live file's goes to the fake live server).
  const sockets = fakeSockets({ live: fakeLiveOf.get(api)?.server });
  const opened: SocketFactory = (url) => {
    const socket = sockets.factory(url);
    if (socket instanceof FakeSocket) queueMicrotask(() => socket.open());
    return socket;
  };
  const services: AppServices = {
    api,
    auth: createFakeAuth().auth,
    queryClient,
    i18n,
    toasts,
    createSocket: options.agentScreen ? withAgentScreen(opened) : opened,
    connectCall: fakeCallMedia(api),
  };
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient, api },
  });
  return { services, router, sockets };
}

type App = Awaited<ReturnType<typeof startApp>>;

/** Query a control by the accessible name the running story gives it, including a locale picked in the catalog. */
export function storyI18n(context: { loaded: Record<string, unknown> }) {
  return (context.loaded.app as App).services.i18n;
}

/** The server sends this tab an event for me or the workspace (a call ringing me), as its socket would. */
export function serverSays(context: { loaded: Record<string, unknown> }, scope: "user" | "org", event: unknown) {
  const { sockets } = context.loaded.app as App;
  for (const socket of sockets.sockets)
    if (socket.url.includes("/api/ws")) socket.push({ type: "event", scope, event });
}

/** The server tells a conversation something as it happens (an agent's step), as its socket would. */
export function channelHears(context: { loaded: Record<string, unknown> }, channelId: string, event: object) {
  const { sockets } = context.loaded.app as App;
  for (const socket of sockets.sockets)
    if (socket.url.includes("/api/ws")) socket.push({ type: "event", channelId, event: { channelId, ...event } });
}

/** Goes to another page of the app, as the sidebar would where it is open (a phone's is closed). */
export async function goTo(context: { loaded: Record<string, unknown> }, path: string) {
  await (context.loaded.app as App).router.navigate({ to: path });
}

const frame = () => new Promise((ok) => requestAnimationFrame(ok));
// Taken before any story runs: a story may stop `performance.now` to hold its skies still.
const clock = performance.now.bind(performance);
/**
 * One second in: the instant every picture is held at. The workspace sky's stars twinkle from the clock, so a page held
 * at any other instant shows them in another phase. Never ahead of the page's frames: a sky that wakes compares their
 * times with this clock, and one ahead of them draws late (blank after a resize).
 */
const STILL_AT = 1000;

/** A picture on screen still downloading (an `<img loading="lazy">` out of the window, or of a list's, never starts). */
const imageLoading = () =>
  [...document.images].some((img) => {
    if (img.complete) return false;
    if (img.loading !== "lazy") return true;
    const box = img.getBoundingClientRect();
    let top = 0;
    let bottom = window.innerHeight;
    for (let el = img.parentElement; el && el !== document.body; el = el.parentElement)
      if (getComputedStyle(el).overflowY !== "visible") {
        const clip = el.getBoundingClientRect();
        top = Math.max(top, clip.top);
        bottom = Math.min(bottom, clip.bottom);
      }
    return box.bottom > top && box.top < bottom;
  });

/**
 * Waits until the router has arrived at the path and no read, write, picture or font has been in flight for `quietMs`: a
 * page's code split off or a dialog loaded on demand leaves a gap between one read and the next.
 */
async function settled({ router, services }: App, writes = 0, quietMs = 300, timeoutMs = 15_000) {
  const until = clock() + timeoutMs;
  let quietSince = clock();
  // A smooth scroll to a section is a move too: it lands after the reads.
  const moved = () => {
    quietSince = clock();
  };
  document.addEventListener("scroll", moved, true);
  try {
    while (clock() < until) {
      const { status, isLoading, location, resolvedLocation } = router.state;
      const idle =
        status === "idle" &&
        !isLoading &&
        resolvedLocation?.href === location.href &&
        services.queryClient.isFetching() === 0 &&
        services.queryClient.isMutating() <= writes &&
        !imageLoading() &&
        // A canvas asks for its font only when it draws, and draws again once it has it.
        document.fonts.status === "loaded";
      if (!idle) quietSince = clock();
      else if (clock() - quietSince >= quietMs) return;
      await frame();
    }
  } finally {
    document.removeEventListener("scroll", moved, true);
  }
  const { status, location, resolvedLocation } = router.state;
  throw new Error(
    `The app did not settle at ${location.href}: router ${status}, at ${resolvedLocation?.href ?? "nothing yet"}, ${services.queryClient.isFetching()} reads in flight`,
  );
}

/** The title of the root's crash, can't-reach or not-found screen (`ErrorScreen.tsx`) when it is on the page. */
function rootNotice({ services: { i18n } }: App) {
  const shown = document.querySelector(".auth__notice h1")?.textContent;
  const titles = [
    i18n.t("empty.crashTitle"),
    i18n.t("empty.unreachableTitle"),
    i18n.t("empty.offlineTitle"),
    i18n.t("empty.notFoundTitle"),
  ];
  return shown && titles.includes(shown) ? shown : null;
}

/** Settles, then fails a story that landed on the root's crash or not-found screen without naming it, or the reverse. */
async function arrived(app: App, notice = false, writes = 0) {
  await settled(app, writes);
  const shown = rootNotice(app);
  if (shown && !notice) throw new Error(`The page shows "${shown}" in place of its screen`);
  if (!shown && notice) throw new Error("The root's crash or not-found screen is not on the page");
}

/**
 * Holds the page still for its picture: what a dialog's opening animates has finished, and `performance.now` stands at
 * one instant with the skies drawn again. The workspace's sky draws its clouds and stars at that clock on every redraw,
 * and the capture's resize for a page taller than the window is one, so two pictures in a row came out different.
 */
async function holdStill() {
  const ending = document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity);
  await Promise.all(ending.map((a) => a.finished.catch(() => undefined)));
  // A fast machine ends a play before then: the page's frames reach the instant first, a sky's frame past it after.
  while (clock() < STILL_AT + SKY_FRAME_MS) await frame();
  performance.now = () => STILL_AT;
  redrawSkies();
  await frame();
  await frame();
}

/**
 * A story of the real web app at `path` (`/org/<ORG_ID>/c/<ENG_ID>`), signed in as Walter in the fake workspace the
 * tests use, with a fresh fake server per story. The title and the rest of the meta stay in the story file.
 */
export function screen(path: string, options: ScreenOptions = {}): StoryObj {
  return {
    parameters: { layout: "fullscreen" },
    loaders: [async ({ globals }) => ({ app: await startApp(path, options, globals) })],
    render: (_args, { loaded }) => {
      const { services, router } = loaded.app as App;
      return (
        // A screen is pictured as the window shows it: the capture never trims a page that carries this mark. Held to
        // the window, so that nothing makes the catalog's page taller than it: the capture grows the window for a
        // taller page, and the skies redraw on that resize.
        <div data-whole-window="" style={{ position: "fixed", inset: 0, overflow: "hidden" }}>
          <AppProviders services={services}>
            <RouterProvider router={router} />
            {/* On Windows the window's buttons, beside the app's root as `mountWindowButtons` puts them: over its
                dialogs, which open in the page's body too. */}
            {desktopWindowButtons() && createPortal(<DesktopWindowButtons />, document.body)}
          </AppProviders>
        </div>
      );
    },
    play: async (context) => {
      const app = context.loaded.app as App;
      await arrived(app, options.notice);
      await options.play?.(context);
      // What the play opened may load its data late: it is pictured loaded.
      await arrived(app, options.notice, options.writes);
      await holdStill();
    },
  };
}
