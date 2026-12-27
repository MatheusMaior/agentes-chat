import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { readInstance } from "@agenteschat/client/lib/server";
import { Icon, type IconName } from "@agenteschat/ui";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { AppProvider } from "../src/app";
import { ControlError } from "../src/control/client";
import { siteApi } from "../src/control/devices";
import { ESSENTIALS_NOTIFIED_PREF } from "../src/control/essentials";
import { raisePick } from "../src/control/notify";
import { MAC_ASKED_PREF } from "../src/control/permissions";
import { DesktopStore, pairedHomes } from "../src/control/store";
import {
  AUTO_UPDATE_PREF,
  DROPPED_WAIT_MS,
  installRefused,
  TRY_EVERY_MS,
  UPDATE_TRY_PREF,
  type UpdateMoment,
  type UpdateTry,
} from "../src/control/version";
import { FAKE_SERVER } from "../src/dev/fake-runner";
import { readPref, writePref } from "../src/hooks";
import { createFakeHost, type FakeHost } from "../src/host/fake";
import { createDesktopI18n } from "../src/i18n";
import { ToastProvider } from "../src/ui/Toast";
import { Popover } from "../src/windows/Popover";
import { noRelease } from "./release";
import { until } from "./until";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

noRelease();

// Intersections come by hand (happy-dom reports none), to the observer watching inside a given root.
const realObserver = globalThis.IntersectionObserver;
const observers: { root: unknown; callback: IntersectionObserverCallback }[] = [];
beforeAll(() => {
  globalThis.IntersectionObserver = class {
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      observers.push({ root: options?.root, callback });
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
});
afterAll(() => {
  globalThis.IntersectionObserver = realObserver;
});

/**
 * The menu, by default with agentes.chat on this Mac, a folder request and two jobs (taller than the menu gets),
 * once `ready` says it shows what the test looks at.
 */
async function withMenu(
  check: (el: HTMLElement, store: DesktopStore) => unknown,
  host: FakeHost = createFakeHost("popover", "here"),
  ready: (el: HTMLElement) => unknown = (el) => el.querySelector(".dk-req"),
) {
  const store = new DesktopStore(host, {});
  const stop = store.start();
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  try {
    await act(async () => {
      root.render(
        <I18nextProvider i18n={createDesktopI18n("en", host.platform)}>
          <AppProvider host={host} store={store}>
            <ToastProvider>
              <Popover />
            </ToastProvider>
          </AppProvider>
        </I18nextProvider>,
      );
    });
    await until(() => ready(el));
    await check(el, store);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    stop();
    for (const runner of host.runners.values()) runner.stop();
  }
}

/** Each banner on the menu: its title, what its ⓘ holds (null without one) and its buttons. */
const banners = (el: HTMLElement) =>
  [...el.querySelectorAll(".dk-banner")].map((banner) => ({
    title: banner.querySelector(".dk-banner__text b")?.textContent,
    line: banner.querySelector(".dk-banner__text span[hidden]")?.textContent ?? null,
    actions: [...banner.querySelectorAll(".dk-banner__acts button")].map((b) => b.textContent),
  }));
/** The first banner's icon, by its shapes, to compare with an icon drawn by name. */
const bannerIcon = (el: HTMLElement) => el.querySelector(".dk-banner .dk-banner__lead svg")?.innerHTML;
/** The buttons of the banner titled `title`. */
const bannerButtons = (el: HTMLElement, title: string) =>
  [...el.querySelectorAll(".dk-banner")]
    .find((banner) => banner.querySelector(".dk-banner__text b")?.textContent === title)
    ?.querySelectorAll<HTMLButtonElement>(".dk-banner__acts button") ?? [];
const iconMarkup = (name: IconName) => {
  const box = document.createElement("div");
  box.innerHTML = renderToStaticMarkup(<Icon name={name} size={16} />);
  return box.querySelector("svg")?.innerHTML;
};

test("the menu bar menu: what goes on here scrolls, and Pause, Open, This Mac settings and Quit stay below it", () =>
  withMenu((el) => {
    const body = el.querySelector(".dk-pop__body");
    const foot = el.querySelector(".dk-pop__foot");
    expect(body?.querySelector(".dk-req")).toBeTruthy();
    expect(body?.querySelector(".dk-now__row")).toBeTruthy();
    expect(body?.querySelector("button.dk-mi")).toBeNull();
    const actions = [...(foot?.querySelectorAll("button.dk-mi") ?? [])].map((b) => b.textContent ?? "");
    expect(actions).toEqual(["Pause the agents", "Open agentes.chat⌘O", "This Mac settings⌘,", "Quit agentes.chat⌘Q"]);
  }));

test("a new OS permission an agent's work waits on opens the app layer's ask, and stays on the menu until it ends", async () => {
  const host = createFakeHost("popover", "here");
  const asks = () => host.routes.filter((r) => r.screen === "permissionAsk").length;
  await withMenu(async (el) => {
    const runner = [...host.runners.values()][0];
    await act(async () =>
      runner?.setPermissions([
        { permission: "screen", trigger: "screencapture -x a.png", since: "2026-11-26T18:00:00.000Z" },
      ]),
    );
    await until(() => asks() === 1);
    expect(banners(el)).toContainEqual({
      title: "Waiting for Screen Recording",
      line: "Agents need it to take screenshots of this Mac.",
      actions: ["Allow"],
    });
    // Asked again from the menu after the sheet was closed (the folder request above it has an Allow of its own).
    const allow = [...bannerButtons(el, "Waiting for Screen Recording")].find((b) => b.textContent === "Allow");
    await act(async () => (allow as HTMLElement).click());
    expect(asks()).toBe(2);
    await act(async () => runner?.setPermissions([]));
    await until(() => !banners(el).some((b) => b.title === "Waiting for Screen Recording"));
  }, host);
});

test("a folder request the computer can't answer says why, and stays to be answered again", () =>
  withMenu(async (el, store) => {
    const real = store.request.bind(store);
    store.request = (async (homeId: string, req: { type: string }) => {
      if (req.type === "access.answer") throw new ControlError("invalid_path", "/Users/voce/roteiros doesn't exist");
      return real(homeId, req as never);
    }) as typeof store.request;
    const allow = [...el.querySelectorAll(".dk-req button")].find((b) => b.textContent === "Allow") as HTMLElement;
    await act(async () => allow.click());
    await until(() => document.querySelector(".dk-toast")?.textContent);
    expect(document.querySelector(".dk-toast")?.textContent).toContain(
      "Couldn't answer this request: /Users/voce/roteiros doesn't exist",
    );
    expect((allow as HTMLButtonElement).disabled).toBe(false);
  }));

test("on a short screen the card's cap is lower, so the window and the actions at its bottom stay on it", async () => {
  const screen = window.screen as { availHeight: number };
  const height = screen.availHeight;
  screen.availHeight = 640;
  try {
    await withMenu((el) => {
      // 640 less the window's margins around the card (6 above, 34 below).
      const shell = el.querySelector<HTMLElement>(".dk-pop-shell");
      expect(shell?.style.getPropertyValue("--pop-room")).toBe("600px");
    });
  } finally {
    screen.availHeight = height;
  }
});

test("the middle fades out at the bottom while its end is out of sight, by the latest crossing", () =>
  withMenu(async (el) => {
    const body = el.querySelector(".dk-pop__body");
    const watcher = observers.findLast((o) => o.root === body);
    expect(watcher).toBeDefined();
    const cross = (...seen: boolean[]) =>
      act(async () => watcher?.callback(seen.map((isIntersecting) => ({ isIntersecting })) as never, {} as never));
    await cross(true, false);
    expect(body?.hasAttribute("data-more")).toBe(true);
    await cross(false, true);
    expect(body?.hasAttribute("data-more")).toBe(false);
  }));

describe("the menu's banners say only what matters there", () => {
  /** A newer version of the app, from the release the menu checks. */
  async function withUpdate(run: () => Promise<void>) {
    const before = globalThis.fetch;
    globalThis.fetch = (async () =>
      Response.json({
        version: "9.9.9",
        url: "https://app.agentes.chat/api/desktop/download/9.9.9/agentes_9.9.9_universal.dmg",
      })) as unknown as typeof fetch;
    try {
      await run();
    } finally {
      globalThis.fetch = before;
    }
  }
  const update = { title: "Version 9.9.9 is available", line: null, actions: ["See what's new"] };

  describe("the app updates itself while nobody uses the computer", () => {
    const away: UpdateMoment = { idleSecs: 3600, cuts: false, unopened: false, busy: false, serverHere: false };
    const noAgents = () => createFakeHost("popover", "cloud");
    /**
     * The menu with an update out: what it did with it, given how each look at the moment finds things. `last`: what it
     * ends on, if it does anything.
     */
    async function tries(
      last: string | undefined,
      looks: Partial<UpdateMoment>[],
      prepare: () => unknown = () => {},
      host = noAgents(),
    ) {
      const did: string[] = [];
      let look = 0;
      host.updateMoment = async () => {
        did.push("look");
        return { ...away, ...looks[Math.min(look++, looks.length - 1)] };
      };
      host.fetchUpdate = async () => did.push("fetch") > 0;
      host.finishUpdate = async (install) => void did.push(install ? "install" : "drop");
      writePref(UPDATE_TRY_PREF, null);
      prepare();
      // Not in the night's window, which asks less.
      setSystemTime(new Date(2026, 10, 12, 12, 0));
      try {
        await withUpdate(() =>
          withMenu(
            async () => {
              await until(() => did.at(-1) === last);
              // Whatever would follow, had it gone on.
              await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
            },
            host,
            (el) => banners(el).length > 0,
          ),
        );
        const tried = readPref<UpdateTry | null>(UPDATE_TRY_PREF, null);
        return { did, wait: tried ? tried.next - Date.now() : null, version: tried?.version, tried };
      } finally {
        setSystemTime();
        writePref(UPDATE_TRY_PREF, null);
        writePref(AUTO_UPDATE_PREF, null);
      }
    }

    test("downloaded, looked at again and installed; the same version not again for six hours", async () => {
      const { did, wait, version, tried } = await tries("install", [{}]);
      expect(did).toEqual(["look", "fetch", "look", "install"]);
      expect(version).toBe("9.9.9");
      expect(wait).toBeGreaterThan(TRY_EVERY_MS - 60_000);
      // Still the old version when this is read: the install was refused, and the menu says how to do it by hand.
      expect(installRefused(tried, "9.9.9")).toBe(true);
      await withUpdate(() => {
        writePref(UPDATE_TRY_PREF, tried);
        return withMenu(
          (el) =>
            expect(banners(el)).toContainEqual({
              ...update,
              line: "Couldn't update on its own. Download and install it by hand.",
            }),
          noAgents(),
          (el) => banners(el).length > 0,
        );
      });
      writePref(UPDATE_TRY_PREF, null);
    });
    test("someone back when it is downloaded: dropped, and tried again an hour later", async () => {
      const { did, wait, tried } = await tries("drop", [{}, { idleSecs: 2 }]);
      expect(installRefused(tried, "9.9.9")).toBe(false);
      expect(did).toEqual(["look", "fetch", "look", "drop"]);
      expect(wait).toBeLessThanOrEqual(DROPPED_WAIT_MS);
      expect(wait).toBeGreaterThan(DROPPED_WAIT_MS - 60_000);
    });
    test("someone there: nothing is downloaded, and nothing counts as a try", async () => {
      expect(await tries("look", [{ idleSecs: 2 }])).toMatchObject({ did: ["look"], wait: null, tried: null });
    });
    test("switched off, or tried a moment ago: not even a look", async () => {
      expect((await tries(undefined, [{}], () => writePref(AUTO_UPDATE_PREF, false))).did).toEqual([]);
      const next = new Date(2026, 10, 12, 13, 0).getTime();
      expect((await tries(undefined, [{}], () => writePref(UPDATE_TRY_PREF, { version: "9.9.9", next }))).did).toEqual(
        [],
      );
    });
    test("an agent's job, or whatever else its runner says closing would cut: nothing is downloaded until it ends", async () => {
      const agents = () => createFakeHost("popover", "here", { macReady: true });
      expect((await tries("look", [{}], undefined, agents())).did).toEqual(["look"]);
      for (const [live, did] of [
        [true, ["look"]],
        [false, ["look", "fetch", "look", "install"]],
      ] as const) {
        const host = agents();
        const end = () => {
          for (const runner of host.runners.values()) runner.endJobs(live);
        };
        expect((await tries(did.at(-1), [{}], end, host)).did).toEqual([...did]);
      }
    });
    test("a runner that stopped while something went on there: nothing is left to cut", async () => {
      const host = createFakeHost("popover", "here", { macReady: true });
      const tell: Parameters<FakeHost["onRunnerState"]>[0][] = [];
      const listen = host.onRunnerState;
      host.onRunnerState = (cb) => {
        tell.push(cb);
        return listen(cb);
      };
      const stops = () => {
        for (const runner of host.runners.values()) runner.endJobs(true);
        const look = host.updateMoment;
        host.updateMoment = async () => {
          for (const homeId of host.runners.keys())
            for (const cb of tell) cb({ homeId, running: false, removed: false });
          return look();
        };
      };
      expect((await tries("install", [{}], stops, host)).did).toEqual(["look", "fetch", "look", "install"]);
    });
  });

  test("a new version: its title and See what's new, with or without agents working here", () =>
    withUpdate(async () => {
      await withMenu(
        (el) => expect(banners(el)).toContainEqual(update),
        createFakeHost("popover", "here"),
        (el) => el.querySelector(".dk-req") && banners(el).length > 0,
      );
      await withMenu(
        (el) => expect(banners(el)).toEqual([update]),
        createFakeHost("popover", "cloud"),
        (el) => banners(el).length > 0,
      );
    }));

  test("a saved server whose app API this app no longer speaks, or doesn't yet: the welcome window's words", async () => {
    const tooNew = createFakeHost("popover", "cloud");
    tooNew.checkServer = async (server) =>
      readInstance(server, { name: "agentes.chat", version: "9.0.0", api: 3, minApi: 2, url: server });
    await withMenu(
      (el) =>
        expect(banners(el)).toEqual([
          {
            title: "Update this app to use agentes.chat",
            line: "The server needs a newer version of the app.",
            actions: ["Check for updates"],
          },
        ]),
      tooNew,
      (el) => banners(el).length > 0,
    );
    const tooOld = createFakeHost("popover", "cloud");
    tooOld.checkServer = async (server) =>
      readInstance(server, { name: "agentes.chat", version: "0.0.1", api: 0, minApi: 0, url: server });
    await withMenu(
      (el) =>
        expect(banners(el)).toEqual([
          {
            title: "agentes.chat needs an update",
            line: "Ask whoever runs the server to update it.",
            actions: ["Use another server"],
          },
        ]),
      tooOld,
      (el) => banners(el).length > 0,
    );
  });

  test("agentes.chat not starting here: its row says so with Start it at its end; the logs, details and help in its ···", () =>
    withMenu(
      async (el) => {
        const state = el.querySelector(".dk-trayhere__text small");
        expect(state?.textContent).toBe("Not starting");
        expect(state?.getAttribute("data-tone")).toBe("warn");
        // The head counts it with the folder request: never All set over a server that won't start.
        expect(el.querySelector(".dk-trayhead small")?.textContent).toBe("2 things need you");
        // No banner says it again, and no sentence under the row.
        expect(banners(el).some((b) => b.title === "agentes.chat isn't starting on this Mac")).toBe(false);
        expect(el.querySelector(".dk-trayhere p")).toBeNull();
        const row = () => [...el.querySelectorAll(".dk-trayhere__row button")].map((b) => b.textContent);
        expect(row()).toContain("Start it");
        await act(async () => (el.querySelector(".dk-trayhere__morebtn") as HTMLElement).click());
        expect([...el.querySelectorAll(".dk-trayhere__more > button")].map((b) => b.textContent)).toEqual([
          "Show the logs",
          "Copy details",
          "Help",
          "Settings",
        ]);
      },
      createFakeHost("popover", "here", { macReady: true, here: { phase: "failing" } }),
      (el) => el.querySelector(".dk-req") && el.querySelector(".dk-trayhere__text small"),
    ));

  test("a processor too old for the server here: why in its row, and no Start it", () =>
    withMenu(
      async (el) => {
        expect(el.querySelector(".dk-trayhere__text small")?.textContent).toStartWith(
          "This Mac's processor is too old",
        );
        const row = [...el.querySelectorAll(".dk-trayhere__row button")].map((b) => b.textContent);
        expect(row).not.toContain("Start it");
      },
      createFakeHost("popover", "here", { macReady: true, here: { phase: "failing", oldProcessor: true } }),
      (el) => el.querySelector(".dk-trayhere__text small"),
    ));

  test("one filled button: the first thing that needs the person; every other button is bordered", () =>
    withMenu(
      async (el) => {
        const filled = () => [...el.querySelectorAll(".dk-pop .ac-btn--primary")];
        // A folder request first: its Allow, while Start it on the server here's row stays bordered.
        expect(filled().map((b) => b.textContent)).toEqual(["Allow"]);
        expect(filled()[0]?.closest(".dk-req")).toBeTruthy();
        const deny = [...el.querySelectorAll(".dk-req button")].find((b) => b.textContent === "Not now");
        await act(async () => (deny as HTMLElement).click());
        await until(() => !el.querySelector(".dk-req"));
        // Answered: the server here's Start it is the one left.
        await until(() => filled().length > 0);
        expect(filled().map((b) => b.textContent)).toEqual(["Start it"]);
        expect(filled()[0]?.closest(".dk-trayhere__row")).toBeTruthy();
      },
      // This Mac's permissions allowed: nothing else in line before the server here.
      createFakeHost("popover", "here", { here: { phase: "failing" }, macReady: true }),
      (el) => el.querySelector(".dk-req") && el.querySelector(".dk-trayhere__text small"),
    ));

  test("no internet: what already started keeps going", async () => {
    const host = createFakeHost("popover", "here");
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    try {
      await withMenu(async (el) => {
        await act(async () => {
          for (const runner of host.runners.values()) runner.setOnline(false);
        });
        await until(() => banners(el).some((b) => b.title === "No internet"));
        expect(banners(el).find((b) => b.title === "No internet")?.line).toBe(
          "What already started keeps running here and sends the result when the connection is back.",
        );
      }, host);
    } finally {
      delete (navigator as { onLine?: boolean }).onLine;
    }
  });

  test("paused: no agent starts anything new here", () =>
    withMenu(async (el, store) => {
      await act(async () => {
        await store.requestAll({ type: "pause", until: null });
      });
      await until(() => banners(el).some((b) => b.title === "Paused until you resume"));
      expect(banners(el).find((b) => b.title === "Paused until you resume")?.line).toBe(
        "No agent, from any workspace, starts anything new on this Mac.",
      );
    }));

  test("paused: Resume now, pressed, waits for its answer: it shows it and takes no second press", () =>
    withMenu(async (el, store) => {
      await act(async () => {
        await store.requestAll({ type: "pause", until: null });
      });
      await until(() => banners(el).some((b) => b.title === "Paused until you resume"));
      const sent: string[] = [];
      let answer = () => {};
      const real = store.requestAll.bind(store);
      store.requestAll = ((request: { type: string }) => {
        sent.push(request.type);
        return new Promise((resolve) => {
          answer = () => resolve(real(request as never));
        });
      }) as typeof store.requestAll;
      const resume = () =>
        [...el.querySelectorAll<HTMLButtonElement>(".dk-banner__acts button")].find(
          (b) => b.textContent === "Resume now",
        );
      await act(async () => resume()?.click());
      await act(async () => resume()?.click());
      expect(sent).toEqual(["resume"]);
      expect(resume()?.getAttribute("aria-busy")).toBe("true");
      expect(resume()?.disabled).toBe(true);
      await act(async () => answer());
      await until(() => !banners(el).some((b) => b.title === "Paused until you resume"));
    }));

  test("Quit: what happens to the work running here, and to everyone when agentes.chat runs here", async () => {
    const quit = async (el: HTMLElement) => {
      const button = [...el.querySelectorAll("button.dk-mi")].find((b) => b.textContent?.includes("Quit agentes.chat"));
      await act(async () => (button as HTMLButtonElement | undefined)?.click());
      return el.querySelector(".dk-confirm p")?.textContent;
    };
    await withMenu(
      async (el) =>
        expect(await quit(el)).toBe(
          "Agents can't use this Mac while the app is closed. What is already running finishes and sends the result when you open it again.",
        ),
      createFakeHost("popover", "selfhost"),
    );
    await withMenu(async (el) =>
      expect(await quit(el)).toBe(
        "agentes.chat stops on this Mac for everyone, your phone and your team too, until you open the app again.",
      ),
    );
  });
});

describe("Quit from the menu while agents work here", () => {
  /** The fake host with the menu's choices sent by hand, and what the system's dialog was asked. */
  const menuHost = (answer: (words: { title: string; body: string }) => Promise<boolean>) => {
    const host = createFakeHost("popover", "here");
    const menu: ((action: string) => void)[] = [];
    host.onMenuAction = (cb) => {
      menu.push(cb as (action: string) => void);
      return () => {};
    };
    host.askQuit = answer;
    return { host, choose: (action: string) => act(async () => menu.at(-1)?.(action)) };
  };

  test("the system's own dialog asks, never the popover that hides when another window takes focus", async () => {
    const asked: { title: string; body: string }[] = [];
    const { host, choose } = menuHost(async (words) => {
      asked.push(words);
      return false;
    });
    await withMenu(async (el) => {
      await choose("quit");
      expect(asked).toEqual([
        {
          title: "Quit agentes.chat?",
          body: "agentes.chat stops on this Mac for everyone, your phone and your team too, until you open the app again.",
          quit: "Quit",
          cancel: "Cancel",
        } as never,
      ]);
      expect(el.querySelector(".dk-confirm")).toBeNull();
    }, host);
  });

  test("when the system can't ask, the popover does", async () => {
    const { host, choose } = menuHost(async () => {
      throw new Error("no dialog");
    });
    await withMenu(async (el) => {
      await choose("quit");
      await until(() => el.querySelector(".dk-confirm"));
      expect(el.querySelector(".dk-confirm h2")?.textContent).toBe("Quit agentes.chat?");
    }, host);
  });
});

describe("the server here's Stop (ADR 0158)", () => {
  test("in its ··· menu, with how long; an hour says when it's back", () =>
    withMenu(async (el) => {
      // Running: its name alone, its state in a word only when it isn't up (never a pill).
      const state = () => el.querySelector(".dk-trayhere__text small");
      expect(state()).toBeNull();
      expect([...el.querySelectorAll(".dk-trayhere__row button")].some((b) => b.textContent === "Stop")).toBe(false);
      await act(async () => (el.querySelector(".dk-trayhere__row .dk-trayhere__morebtn") as HTMLElement).click());
      const menu = () => [...el.querySelectorAll(".dk-trayhere__more > button")].map((b) => b.textContent);
      expect(menu()).toEqual(["Restart agentes.chat", "Stop", "Settings"]);
      const stop = [...el.querySelectorAll(".dk-trayhere__more > button")].find((b) => b.textContent === "Stop");
      await act(async () => (stop as HTMLElement).click());
      const rows = [...el.querySelectorAll(".dk-trayhere__stop button")].map((b) => b.textContent);
      expect(rows).toEqual(["Stop for 1 hour", "Stop until I start it", "Don't start it with the app"]);
      expect(el.querySelector(".dk-trayhere__stop .dk-sub__hint")).toBeNull();
      await act(async () => (el.querySelector(".dk-trayhere__stop button") as HTMLElement).click());
      await until(() => state()?.textContent?.startsWith("Stopped · back at"));
      expect(state()?.getAttribute("data-tone")).toBe("warn");
      const start = [...el.querySelectorAll(".dk-trayhere__row button")].find((b) => b.textContent === "Start it");
      expect(start).toBeTruthy();
    }));
});

describe("several workspaces on this Mac", () => {
  const menuRows = (el: HTMLElement, sel: string) => [...el.querySelectorAll(sel)].map((b) => b.textContent);
  const press = async (el: HTMLElement, text: string) => {
    const button = [...el.querySelectorAll<HTMLButtonElement>("button.dk-mi")].find((b) => b.textContent === text);
    await act(async () => button?.click());
  };

  test("under the server here's card: the other servers' workspaces using this Mac too", () => {
    const host = createFakeHost("popover", "here");
    for (const runner of host.runners.values()) runner.server = FAKE_SERVER;
    return withMenu(
      (el) => expect(el.querySelector(".dk-here__also")?.textContent).toBe("Also works for Acme"),
      host,
      (el) => el.querySelector(".dk-here__also"),
    );
  });

  test("Pause the agents: its three choices at once, for every workspace", () =>
    withMenu(
      async (el, store) => {
        await press(el, "Pause the agents");
        expect(menuRows(el, ".dk-pop__foot .dk-sub > button.dk-mi")).toEqual([
          "For 1 hour",
          "Until tomorrow at 9 AM",
          "Until I resume",
        ]);
        expect(el.querySelector(".dk-pop__foot .dk-sub .dk-sub")).toBeNull();
        await press(el, "Until I resume");
        await until(() => banners(el).some((b) => b.title === "Paused until you resume"));
        const paused = store
          .getSnapshot()
          .homes.filter((h) => h.status?.paused?.paused)
          .map((h) => h.status?.org?.name);
        expect(paused).toEqual(["Acme", "Horizonte"]);
      },
      createFakeHost("popover", "selfhost"),
      (el) => el.querySelectorAll(".dk-now__row").length === 3,
    ));
});

test("the site's This computer: the Mac pairs with commands on, then the app layer prepares it", async () => {
  const host = createFakeHost("popover", "selfhost");
  await withMenu(
    async (_el, store) => {
      let userCode = "";
      await act(async () => {
        const reply = await host.askThisMac({
          kind: "connect",
          orgId: "o-norte",
          origin: FAKE_SERVER,
          agentsHere: true,
        });
        userCode = (reply.data as { userCode: string }).userCode;
      });
      await act(async () => {
        await siteApi(host, FAKE_SERVER).machines.confirmDevice("o-norte", userCode, {});
      });
      const norte = () => pairedHomes(store.getSnapshot()).find((h) => h.status?.org?.id === "o-norte");
      await until(() => norte()?.access?.tools.commands === true);
      // Prepare this Mac, as a sheet on the main window's app layer (ADR 0265).
      await until(() => host.layer.route?.screen === "prepare");
      expect(host.layer.route).toEqual({ screen: "prepare", org: "Estúdio Norte", server: FAKE_SERVER });
      expect(await host.autostart()).toBe(true);
    },
    host,
    (el) => el.querySelector(".dk-pop__foot"),
  );
});

describe("this computer's essentials (ADR 0265 §7)", () => {
  const screenOff = (host: FakeHost) => host.notified.filter((n) => n.title === "Screen Recording is off").length;

  test("one that falls by itself: the tray turns to attention, one notification however often it is read, the count for the site", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const host = createFakeHost("popover", "here", { macReady: true });
    await withMenu(async () => {
      // Everything on: the site hears nothing needs the person, and that the server runs here.
      await until(() => host.publishedHealth !== null);
      expect(host.publishedHealth).toEqual({ needs: 0, server: true });
      expect(host.tray).not.toBe("attention");
      expect(screenOff(host)).toBe(0);

      // macOS takes Screen Recording back (an update): read again as the app comes to the front.
      host.mac.screen = false;
      await act(async () => host.sayHealth());
      await until(() => host.publishedHealth?.needs === 1);
      await until(() => host.tray === "attention");
      await until(() => screenOff(host) === 1);
      expect(host.notified.find((n) => n.title === "Screen Recording is off")?.body).toBe(
        "macOS turned it off. Agents can't take screenshots until you allow it again.",
      );

      // Read again and again while it stays off: told once.
      await act(async () => host.sayHealth());
      await act(async () => host.sayHealth());
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(screenOff(host)).toBe(1);

      // Back on: the usual icon, nothing needs the person. Taken back again later: told again.
      host.mac.screen = true;
      await act(async () => host.sayHealth());
      await until(() => host.publishedHealth?.needs === 0);
      await until(() => host.tray !== "attention");
      host.mac.screen = false;
      await act(async () => host.sayHealth());
      await until(() => screenOff(host) === 2);
    }, host);
  });

  test("one off since before (never seen on) is counted and shown, never a notification; one that fell while the app was closed is told at once", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const first = createFakeHost("popover", "here");
    await withMenu(async () => {
      // Notifications, Screen Recording and Full Disk Access not allowed yet: one thing, their one Allow.
      await until(() => first.publishedHealth?.needs === 1);
      await until(() => first.tray === "attention");
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(first.notified.filter((n) => n.title.endsWith(" is off"))).toEqual([]);
    }, first);

    // Seen on at the last opening, off at this one: macOS took it back while the app was closed.
    writePref(ESSENTIALS_NOTIFIED_PREF, { on: ["notifications", "screen", "disk"] });
    const next = createFakeHost("popover", "here", { macReady: true });
    next.mac.disk = false;
    await withMenu(async () => {
      await until(() => next.notified.some((n) => n.title === "Full Disk Access is off"));
      expect(next.notified.filter((n) => n.title === "Full Disk Access is off")).toHaveLength(1);
      expect(screenOff(next)).toBe(0);
      expect(next.publishedHealth).toEqual({ needs: 1, server: true });
    }, next);
  });

  test("Local Network is asked only when the site needs it: the system's prompt once, then System Settings", async () => {
    writePref(MAC_ASKED_PREF, null);
    const host = createFakeHost("popover", "selfhost", { macReady: true });
    await withMenu(
      async () => {
        expect(host.mac.networkAsks).toBe(0);
        await act(() => host.askThisMac({ kind: "localNetwork" }));
        expect(host.mac.networkAsks).toBe(1);
        expect(host.mac.panes).toEqual([]);
        await act(() => host.askThisMac({ kind: "localNetwork" }));
        expect(host.mac.networkAsks).toBe(1);
        expect(host.mac.panes).toEqual(["network"]);
      },
      host,
      (el) => el.querySelector(".dk-pop__foot"),
    );
    writePref(MAC_ASKED_PREF, null);
  });

  test("a computer nothing uses yet: no essentials to keep, the usual icon", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const host = createFakeHost("popover", "cloud");
    await withMenu(
      async () => {
        await until(() => host.publishedHealth !== null);
        expect(host.publishedHealth).toEqual({ needs: 0, server: false });
        expect(host.tray).not.toBe("attention");
      },
      host,
      (el) => el.querySelector(".dk-pop__foot"),
    );
  });
});

describe("the head, the essentials' banner and the menu (ADR 0265 §7)", () => {
  const head = (el: HTMLElement) => el.querySelector(".dk-trayhead small");
  const press = async (el: HTMLElement, selector: string, text: string) => {
    const button = [...el.querySelectorAll<HTMLButtonElement>(selector)].find((b) => b.textContent?.includes(text));
    expect(button).toBeDefined();
    await act(async () => button?.click());
  };

  test("this Mac's name, and how many things need the person only when it's more than the one note below", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const host = createFakeHost("popover", "here", { macReady: true });
    await withMenu(async (el) => {
      expect(el.querySelector(".dk-trayhead .ac-computer")).toBeTruthy();
      expect(el.querySelector(".dk-trayhead b")?.textContent).toBeTruthy();
      // The folder request waiting: its own card says it, the head adds nothing.
      expect(head(el)).toBeNull();
      await press(el, ".dk-req button", "Allow");
      await until(() => !el.querySelector(".dk-req"));
      expect(head(el)).toBeNull();
    }, host);
  });

  test("a warning under the head counts there too: the server here not starting, or a server too old, with a request", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    await withMenu(
      async (el) => {
        await until(() => head(el)?.textContent === "2 things need you");
        expect(head(el)?.getAttribute("data-tone")).toBe("warn");
        // One left: its own row says it, the head adds nothing.
        await press(el, ".dk-req button", "Allow");
        await until(() => head(el) === null);
      },
      createFakeHost("popover", "here", { macReady: true, here: { phase: "failing" } }),
    );
    const tooOld = createFakeHost("popover", "selfhost", { macReady: true });
    tooOld.checkServer = async (server) =>
      readInstance(server, { name: "agentes.chat", version: "0.0.1", api: 0, minApi: 0, url: server });
    // Its folder request, and the banner that says the server needs an update.
    await withMenu(
      (el) => until(() => head(el)?.textContent === "2 things need you"),
      tooOld,
      (el) => el.querySelector(".dk-req") && banners(el).length > 0,
    );
  });

  test("the first essential off is a banner with its one fix: Screen Recording opens its list in System Settings", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const host = createFakeHost("popover", "here", { macOn: ["notifications", "disk"] });
    await withMenu(
      async (el) => {
        expect(banners(el)[0]).toEqual({
          title: "Screen Recording is off",
          line: "Without it, agents can't see the screen.",
          actions: ["Turn on"],
        });
        // Screen Recording and the folder request.
        await until(() => head(el)?.textContent === "2 things need you");
        await press(el, ".dk-banner__acts button", "Turn on");
        expect(host.mac.panes).toEqual(["screen"]);
        // Allowed there: read again as the app comes back to the front, and the banner goes.
        host.mac.screen = true;
        await act(async () => host.sayHealth());
        await until(() => !banners(el).some((b) => b.title === "Screen Recording is off"));
        await until(() => head(el) === null);
      },
      host,
      (el) => banners(el).some((b) => b.title === "Screen Recording is off"),
    );
  });

  test("opening at login turned off: Turn on turns it on from the popover", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const host = createFakeHost("popover", "here", { macReady: true });
    await host.setAutostart(false);
    await withMenu(
      async (el) => {
        expect(banners(el)[0]).toEqual({
          title: "agentes.chat doesn't open at login",
          line: "After a restart, agents can't use this Mac until you open the app.",
          actions: ["Turn on"],
        });
        await press(el, ".dk-banner__acts button", "Turn on");
        expect(await host.autostart()).toBe(true);
        await until(() => !banners(el).some((b) => b.title === "agentes.chat doesn't open at login"));
      },
      host,
      (el) => banners(el).some((b) => b.title === "agentes.chat doesn't open at login"),
    );
  });

  test("reach kept from people (ADR 0265 §4): its own words each way, and Fix it opens the server's reach row", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const address = createFakeHost("popover", "here", {
      macReady: true,
      here: { reach: true, way: "address", health: "address" },
    });
    await withMenu(
      async (el) => {
        expect(banners(el)[0]).toEqual({
          title: "Your address doesn't lead here now",
          line: "Your phone and team can't reach agentes.chat until it does. Check that your tunnel is on.",
          actions: ["Fix it"],
        });
        // A link for the person's own address, as its row in Settings shows (the globe is Tailscale's).
        expect(bannerIcon(el)).toBe(iconMarkup("link"));
        await press(el, ".dk-banner__acts button", "Fix it");
        await until(() => address.layer.route?.screen === "settings");
        expect(address.layer.route).toEqual({ screen: "settings", section: "server", focus: "reach" });
      },
      address,
      (el) => banners(el).some((b) => b.title === "Your address doesn't lead here now"),
    );

    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const down = createFakeHost("popover", "here", { macReady: true, here: { reach: true, health: "down" } });
    await withMenu(
      (el) => {
        expect(banners(el)[0]).toEqual({
          title: "Tailscale isn't connected on this Mac",
          line: "Your phone and team can't reach agentes.chat.",
          actions: ["Fix it"],
        });
        expect(bannerIcon(el)).toBe(iconMarkup("globe"));
      },
      down,
      (el) => banners(el).some((b) => b.title === "Tailscale isn't connected on this Mac"),
    );
  });

  test("notifications: the system's prompt while never asked, else their page in System Settings", async () => {
    const title = "Notifications are off in macOS";
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    const asked = createFakeHost("popover", "here", { macOn: ["screen", "disk"] });
    await withMenu(
      async (el) => {
        await press(el, ".dk-banner__acts button", "Turn on");
        expect(asked.mac.notifyAsks).toBe(1);
        await until(() => !banners(el).some((b) => b.title === title));
        expect(asked.mac.panes).toEqual([]);
        expect(asked.routes.some((r) => r.screen === "settings")).toBe(false);
      },
      asked,
      (el) => banners(el).some((b) => b.title === title),
    );

    const denied = createFakeHost("popover", "here", { macOn: ["screen", "disk"] });
    denied.mac.notifications = "denied";
    await withMenu(
      async (el) => {
        expect(banners(el)[0]).toEqual({
          title,
          line: "You won't know when an agent needs you here.",
          actions: ["Turn on"],
        });
        await press(el, ".dk-banner__acts button", "Turn on");
        expect(denied.mac.panes).toEqual(["notifications"]);
        expect(denied.mac.notifyAsks).toBe(0);
        expect(denied.routes.some((r) => r.screen === "settings")).toBe(false);
        // Turned on in System Settings: the popover brought up again reads it at once and the banner goes.
        denied.mac.notifications = "granted";
        await act(() => denied.showWindow("popover"));
        await until(() => !banners(el).some((b) => b.title === title));
      },
      denied,
      (el) => banners(el).some((b) => b.title === title),
    );
  });

  test("installing updates by itself turned off: Turn on writes the switch and the banner goes", async () => {
    writePref(ESSENTIALS_NOTIFIED_PREF, null);
    writePref(AUTO_UPDATE_PREF, false);
    const host = createFakeHost("popover", "here", { macReady: true });
    try {
      await withMenu(
        async (el) => {
          await press(el, ".dk-banner__acts button", "Turn on");
          expect(readPref(AUTO_UPDATE_PREF, false)).toBe(true);
          await until(() => !banners(el).some((b) => b.title === "Updates don't install by themselves"));
        },
        host,
        (el) => banners(el).some((b) => b.title === "Updates don't install by themselves"),
      );
    } finally {
      writePref(AUTO_UPDATE_PREF, null);
    }
  });

  test("This Mac settings opens the main window's settings; Open agentes.chat opens the server open now", async () => {
    const host = createFakeHost("popover", "here", { macReady: true });
    await withMenu(async (el) => {
      await press(el, ".dk-tray__menu button.dk-mi", "This Mac settings");
      expect(host.layer.route).toEqual({ screen: "settings" });
      const opened: string[] = [];
      host.openExternal = async (url: string) => {
        opened.push(url);
      };
      await press(el, ".dk-tray__menu button.dk-mi", "Open agentes.chat");
      expect(opened).toEqual(["http://127.0.0.1:4310"]);
    }, host);
  });

  test("Now: one row per agent, what it does, its workspace and since when", () =>
    withMenu(
      (el) => {
        const rows = [...el.querySelectorAll(".dk-now__row")].map((row) => ({
          what: row.querySelector(".dk-now__what")?.textContent,
          where: row.querySelector("small")?.textContent,
        }));
        expect(rows).toEqual([
          { what: "Bento Writing the script", where: "Acme · now" },
          { what: "Dev Running the tests", where: "Acme · 2 min" },
        ]);
        expect(el.querySelector(".dk-tray__label")?.textContent).toBe("Now");
      },
      createFakeHost("popover", "here", { macReady: true }),
      (el) => el.querySelectorAll(".dk-now__row").length === 2,
    ));

  test("a computer nothing uses: the app's face, the server open now and what waits there, no Pause", () =>
    withMenu(
      (el) => {
        expect(el.querySelector(".dk-trayhead b")?.textContent).toBe("agentes.chat");
        expect(head(el)).toBeNull();
        const rows = [...el.querySelectorAll(".dk-tray__menu button.dk-mi")].map((b) => b.textContent);
        expect(rows).toEqual(["Open agentes.chat⌘O", "This Mac settings⌘,", "Quit agentes.chat⌘Q"]);
        expect(el.querySelector(".dk-now__row, .dk-tray__label")).toBeNull();
      },
      createFakeHost("popover", "cloud"),
      (el) => el.querySelector(".dk-tray__menu"),
    ));
});

test("a folder asked for from agentes.chat: its card says who asks and for whom, and the folder picked here is allowed for that agent", () => {
  const host = createFakeHost("popover", "here");
  return withMenu(async (el, store) => {
    const home = pairedHomes(store.getSnapshot())[0];
    const agent = home?.status?.agents[0];
    const runner = home ? host.runners.get(home.homeId) : undefined;
    await act(async () => runner?.askPick(true));
    const card = () => [...el.querySelectorAll(".dk-req")].find((c) => c.textContent?.includes("asks for a folder"));
    await until(card);
    expect(card()?.querySelector("b")?.textContent).toBe(`Bia Rocha asks for a folder for ${agent?.name}`);
    const choose = [...(card()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Choose folder");
    await act(async () => (choose as HTMLElement).click());
    await until(() => !card());
    const folders = pairedHomes(store.getSnapshot())[0]?.access?.folders ?? [];
    expect(folders.some((f) => agent && f.agents.includes(agent.id))).toBe(true);
    expect(document.querySelector(".dk-toast")?.textContent).toContain(`allowed for ${agent?.name}`);
  }, host);
});

test("a folder asked for from the apps keeps the popover up until it is answered, then it hides on focus loss again", () => {
  const host = createFakeHost("popover", "here");
  const t = createDesktopI18n("en", host.platform).t;
  return withMenu(async (el, store) => {
    const home = pairedHomes(store.getSnapshot())[0];
    if (!home) throw new Error("no home");
    raisePick(host, t, home, { byName: "Bia Rocha", at: new Date().toISOString() });
    expect(host.shown.at(-1)).toEqual({ name: "popover", keep: true });
    const runner = host.runners.get(home.homeId);
    await act(async () => runner?.askPick());
    const card = () => [...el.querySelectorAll(".dk-req")].find((c) => c.textContent?.includes("asks for a folder"));
    await until(card);
    const button = (name: string) =>
      [...(card()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === name) as HTMLElement;
    // The picker closed without a folder: one picker, and the popover no longer kept.
    let picks = 0;
    host.pickFolder = async () => {
      picks++;
      return null;
    };
    await act(async () => button("Choose folder").click());
    await until(() => host.shown.at(-1)?.keep === false);
    expect(picks).toBe(1);
    expect(card()).toBeTruthy();
    // Not now: the card goes, the popover is no longer kept either.
    host.shown.length = 0;
    await act(async () => button("Not now").click());
    await until(() => !card());
    expect(host.shown).toEqual([{ name: "popover", keep: false }]);
  }, host);
});

test("an agent's folder request raised from the apps: answered, the popover is no longer kept up", async () => {
  const host = createFakeHost("popover", "here");
  const t = createDesktopI18n("en", host.platform).t;
  await withMenu(async (el, store) => {
    const home = pairedHomes(store.getSnapshot())[0];
    const request = home?.requests[0];
    if (!home || !request) throw new Error("no request");
    raisePick(host, t, home, { requestId: request.requestId, byName: "Bia Rocha", at: new Date().toISOString() });
    expect(host.shown.at(-1)).toEqual({ name: "popover", keep: true });
    const allow = [...el.querySelectorAll(".dk-req button")].find((b) => b.textContent === "Allow") as HTMLElement;
    await act(async () => allow.click());
    await until(() => host.shown.at(-1)?.keep === false);
  }, host);
});
