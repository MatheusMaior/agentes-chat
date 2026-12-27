import { describe, expect, setSystemTime, test } from "bun:test";
import type { AppProgram } from "@agenteschat/adapters/runner-control";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { AppProvider, useHost } from "../src/app";
import type { LocalChoice, Tailnet } from "../src/control/local-server";
import { DesktopStore } from "../src/control/store";
import { createFakeHost, type FakeHost, type HereOptions, type Scenario } from "../src/host/fake";
import { type AppLocale, createDesktopI18n } from "../src/i18n";
import { FirstRun } from "../src/layer/first-run/FirstRun";
import { ToastProvider } from "../src/ui/Toast";
import { until } from "./until";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The first run as the app layer draws it (ADR 0265): drawn again from the start when its route names something else
 * (as AppLayer keys it), its route's mode, each time it is shown again, and a connect link's sheet alone.
 */
function LayerFirstRun() {
  const host = useHost() as FakeHost;
  const [state, setState] = useState(() => ({ ...host.layer }));
  useEffect(() => host.onLayer(setState), [host]);
  const route = state.route;
  if (route?.screen === "link") return <FirstRun key="link" shownAt={state.seq} linkOnly />;
  const mode = route?.screen === "firstRun" ? route.mode : undefined;
  return <FirstRun key={`firstRun ${mode ?? ""}`} mode={mode} shownAt={state.seq} />;
}

interface Options {
  here?: HereOptions;
  programs?: "missing" | "failed" | "manual";
  lang?: AppLocale;
  /** The fake servers' own answers (`fake.ts`), not "nothing answers" at once. */
  realChecks?: boolean;
  /** Changes the host before the first run opens. */
  host?: (host: FakeHost) => void;
}

/**
 * The first run on a fake host, with what it opened in the browser and in Tailscale, the sign-ins it started, and the
 * setups it asked for.
 */
async function firstRun(scenario: Scenario, check: (screen: Screen) => Promise<void>, options: Options = {}) {
  const host = createFakeHost("app", scenario, { here: options.here, programs: options.programs });
  const opened: string[] = [];
  host.openExternal = async (url) => {
    opened.push(url);
  };
  const tailscale: string[] = [];
  host.openTailscale = async (page) => {
    tailscale.push(page);
  };
  const signIns: string[] = [];
  host.firstRunSignIn = async (method) => {
    signIns.push(method);
  };
  const choices: LocalChoice[] = [];
  const install = host.installLocalServer;
  host.installLocalServer = (choice) => {
    choices.push(choice);
    return install(choice);
  };
  // Nothing found, and nothing else answers on this computer, at once (the fake host waits like a network would).
  host.discover = async () => [];
  if (!options.realChecks) host.checkServer = async (server) => ({ ok: false, server, problem: "unreachable" });
  options.host?.(host);
  const store = new DesktopStore(host, {});
  const stop = store.start();
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={createDesktopI18n(options.lang ?? "en", host.platform)}>
          <AppProvider host={host} store={store}>
            <ToastProvider>
              <LayerFirstRun />
            </ToastProvider>
          </AppProvider>
        </I18nextProvider>,
      ),
    );
    // Whether this build runs agentes.chat here arrives from the host first.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await check(screenOf(el, { opened, tailscale, signIns, choices, host }));
  } finally {
    await act(async () => root.unmount());
    el.remove();
    stop();
    for (const runner of host.runners.values()) runner.stop();
  }
}

type Screen = ReturnType<typeof screenOf>;

function screenOf(
  el: HTMLElement,
  seen: { opened: string[]; tailscale: string[]; signIns: string[]; choices: LocalChoice[]; host: FakeHost },
) {
  const buttons = () => [...el.querySelectorAll("button")];
  // The button named exactly so, else the first whose words hold the name (a row's title and its line).
  const button = (name: string) =>
    buttons().find((b) => b.textContent === name) ?? buttons().find((b) => b.textContent?.includes(name));
  return {
    el,
    ...seen,
    button,
    press: async (name: string) => {
      const target = button(name);
      expect({ name, found: !!target }).toEqual({ name, found: true });
      await act(async () => target?.click());
    },
    /** Which step of the first run shows (`data-step`). */
    step: () => el.querySelector("[data-step]")?.getAttribute("data-step"),
    title: () => el.querySelector("h1")?.textContent,
    lead: () => el.querySelector(".dk-first__lead")?.textContent,
    /** The breadcrumb above the title, shared by every step of a flow. */
    counter: () => el.querySelector(".dk-flow__step")?.textContent,
    /** The footer's buttons, in order. */
    foot: () => [...el.querySelectorAll(".dk-flow__foot button")].map((b) => b.textContent),
    /** Submits a form the way its footer's button does (`form=` points at it). */
    submit: (id: string) => {
      const submitted = new window.Event("submit", { bubbles: true, cancelable: true });
      return act(async () => void el.querySelector(`form#${id}`)?.dispatchEvent(submitted));
    },
  };
}

/** Types into a React field: the value through the field's own setter, then the event React listens to. */
function typeInto(field: Element | null, value: string) {
  const input = field as HTMLInputElement;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, value);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

const pressEscape = () =>
  act(async () => void window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })));

/** Starts at Welcome. Nothing is installed until the owner submits the local form or confirms access. */
async function ownerForm(screen: Screen, words = { row: "Run free on this Mac" }) {
  await screen.press(words.row);
  await until(() => screen.step() === "owner");
  await act(async () => typeInto(screen.el.querySelector('input[type="email"]'), "ana@example.com"));
}

async function toNetwork(screen: Screen) {
  await ownerForm(screen);
  await screen.press("Other devices");
  await screen.submit("dk-first-owner");
  await until(() => screen.step() === "net");
}

const stepOf = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll<HTMLElement>(".dk-first__steps > li")].find(
    (li) => li.querySelector("b")?.textContent === name,
  );

/** Run here up to the setup, on this computer's own Tailscale (connected), with an email. */
async function toSetup(screen: Screen) {
  await toNetwork(screen);
  await until(() => screen.button("Install and turn on access"));
  await screen.press("Install and turn on access");
  await until(() => screen.step() === "setup");
}

describe("Sign in first", () => {
  test("Google, Apple or email in this window, the other ways under it, and the install as the last line", () =>
    firstRun("first", async ({ el, press, title, lead, signIns }) => {
      expect(title()).toBe("Welcome to agentes.chat");
      expect(lead()).toBeUndefined();
      expect([...el.querySelectorAll(".dk-welcome__signin button")].map((b) => b.textContent)).toEqual([
        "Continue with Google",
        "Continue with Apple",
        "Continue with email",
      ]);
      // Each provider by its own mark, e-mail by the kit's icon.
      expect(el.querySelectorAll(".dk-welcome__signin svg.dk-welcome__mark")).toHaveLength(2);
      expect(el.querySelector(".dk-welcome__or")?.textContent).toBe("Other ways to use it");
      expect([...el.querySelectorAll(".ac-optrow__title")].map((r) => r.textContent)).toEqual([
        "Run free on this Mac",
        "Sign in to a server",
      ]);
      // The rows alone (no line under each), and installing one is the server screen's.
      expect(el.querySelector(".ac-optrow small, .ac-optrow__desc")).toBeNull();
      expect(el.querySelector(".dk-welcome__card > .dk-first__foot")).toBeNull();
      // Nothing found: nothing on top. No server open under it: no Back either.
      expect(el.querySelector(".dk-welcome__found")).toBeNull();
      expect(el.querySelector(".dk-welcome__card .dk-flow__foot")).toBeNull();
      // The team's sky behind the card, and the team drawn on it (the cloud's scene, no place picked yet).
      expect(el.querySelector(".dk-first__sky canvas")).not.toBeNull();
      expect(el.querySelector(".dk-welcome__card .dk-first__art .ac-place")?.getAttribute("data-place")).toBe("cloud");
      await press("Continue with Google");
      await press("Continue with Apple");
      await press("Continue with email");
      expect(signIns).toEqual(["google", "apple", "email"]);
    }));

  test("a build without the server: only a server by its address under the sign-in", () =>
    firstRun(
      "first",
      async ({ el }) => {
        await until(() => el.querySelector(".ac-optrow__title"));
        expect([...el.querySelectorAll(".ac-optrow__title")].map((r) => r.textContent)).toEqual([
          "Sign in to a server",
        ]);
      },
      {
        host: (host) => {
          const read = host.localServer;
          host.localServer = async () => ({ ...(await read()), bundled: false });
        },
      },
    ));

  test("a server found on the Tailscale network on top, by its address, and Sign in opens it", () =>
    firstRun(
      "first",
      async ({ el, press, host }) => {
        await until(() => el.querySelector(".dk-welcome__found"));
        const found = el.querySelector(".dk-welcome__found") as HTMLElement;
        expect(found.querySelector("b")?.textContent).toBe("agentes.chat is on your network");
        expect(found.querySelector("small")?.textContent).toBe("agentes.tail1234.ts.net");
        // Tailscale's own mark, bare in the rows' icon column: never a tile (ADR 0265 §6).
        expect(found.querySelector(".dk-first__glyph svg.dk-tailscale")).not.toBeNull();
        expect(found.querySelector(".dk-logo")).toBeNull();
        // On top: before the title.
        expect(found.closest(".dk-welcome__top")?.nextElementSibling?.tagName).toBe("H1");
        await press("Sign in");
        await until(() => host.list.current === "https://agentes.tail1234.ts.net");
      },
      {
        realChecks: true,
        host: (host) => {
          host.discover = async () => [{ server: "https://agentes.tail1234.ts.net", where: "tailnet" }];
        },
      },
    ));

  test("Add a workspace: its own title and the same sign-in, a new workspace the line under it", () => {
    const chosen: (string | undefined)[] = [];
    return firstRun(
      "first",
      async ({ press, title, button }) => {
        await until(() => button("Create one"));
        expect(title()).toBe("Add a workspace");
        expect(button("Continue with Google")).toBeTruthy();
        await press("Create one");
        expect(chosen).toEqual(["/onboarding"]);
      },
      { host: adding(false, chosen) },
    );
  });

  test("Add a workspace, signed in to agentes.chat here already: making one is the button", () => {
    const chosen: (string | undefined)[] = [];
    return firstRun(
      "first",
      async ({ press, button }) => {
        await until(() => button("Create a workspace on agentes.chat"));
        expect(button("Continue with Google")).toBeUndefined();
        expect(button("Create one")).toBeUndefined();
        await press("Create a workspace on agentes.chat");
        expect(chosen).toEqual(["/onboarding"]);
      },
      { host: adding(true, chosen) },
    );
  });
});

describe("Add a workspace: the way back", () => {
  test("Back at the card's foot returns to the workspace open under it, as Esc does", () => {
    const hides: number[] = [];
    return firstRun(
      "first",
      async ({ el, press, button }) => {
        await until(() => button("Back"));
        expect(el.querySelector(".dk-welcome__card > .dk-flow__foot:last-child")?.textContent).toBe("Back");
        await press("Back");
        await until(() => hides.length === 1);
        await pressEscape();
        await until(() => hides.length === 2);
      },
      { host: adding(false, [], hides) },
    );
  });

  test("a step further in, Back goes back a step and the first screen keeps its Back", () => {
    const hides: number[] = [];
    return firstRun(
      "first",
      async ({ press, step, button }) => {
        await until(() => button("Back"));
        await press("Sign in to a server");
        expect(step()).toBe("company");
        await press("Back");
        expect(step()).toBe("add");
        expect(hides).toEqual([]);
        expect(button("Back")).toBeTruthy();
      },
      { host: adding(false, [], hides) },
    );
  });
});

/**
 * The first run opened by the site's "Add workspace" over agentes.chat open in the window, with agentes.chat signed in
 * here or not. `hides`: each time the layer stepped aside.
 */
function adding(cloud: boolean, chosen: (string | undefined)[], hides: number[] = []) {
  return (host: FakeHost) => {
    host.layer.route = { screen: "firstRun", mode: "add" };
    host.list.current = "https://app.agentes.chat";
    host.workspaces = async () => [{ server: "https://app.agentes.chat", signedIn: cloud, orgs: [] }];
    host.chooseServer = async (_server, page) => {
      chosen.push(page);
    };
    host.hideLayer = async () => {
      hides.push(1);
    };
  };
}

describe("A server by its address", () => {
  test("its address in the frame, Sign in in the footer, what's wrong under the field, and Back", () =>
    firstRun("first", async ({ el, press, title, step, foot, submit, counter }) => {
      await press("Sign in to a server");
      expect(step()).toBe("company");
      // Where the person is, over the title, as over Run here's steps.
      expect(counter()).toBe("On a server");
      expect(title()).toBe("Sign in to a workspace that already exists");
      expect(el.querySelector(".dk-first__card .dk-first__art .ac-place")?.getAttribute("data-place")).toBe("box");
      expect(foot()).toEqual(["Back", "Sign in"]);
      await act(async () => typeInto(el.querySelector(".dk-first__address input"), "not an address"));
      await submit("dk-first-connect");
      await until(() => el.querySelector(".ac-field__error"));
      expect(el.querySelector(".ac-field__error")?.textContent).toBe(
        "Check the address, something like agentes.example.com.",
      );
      await press("Back");
      expect(title()).toBe("Welcome to agentes.chat");
    }));

  test("installing for the team: two steps with the command, the words to send, and its address after", async () => {
    const copied: string[] = [];
    const clipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });
    try {
      await firstRun("first", async ({ el, press, title, step, button }) => {
        await press("Sign in to a server");
        await press("See how to install");
        expect(step()).toBe("install");
        expect(title()).toBe("Install on a server or VPS");
        expect([...el.querySelectorAll(".dk-first__numbered > li > b")].map((b) => b.textContent)).toEqual([
          "On the server, open the Terminal (or connect over SSH) and paste this",
          "At the end a link shows up. Open it here and that's it.",
        ]);
        expect(el.querySelector(".dk-first__numbered code")?.textContent).toBe(
          "curl -fsSL https://agentes.chat/install | sh",
        );
        await press("Copy the instructions");
        await until(() => button("Instructions copied"));
        expect(copied[0]).toContain("curl -fsSL https://agentes.chat/install | sh");
        // Back retraces the way: the server's address, then the welcome.
        await press("Back");
        expect(title()).toBe("Sign in to a workspace that already exists");
        await press("Back");
        expect(step()).toBe("welcome");
      });
    } finally {
      if (clipboard) Object.defineProperty(window.navigator, "clipboard", clipboard);
      else delete (window.navigator as { clipboard?: unknown }).clipboard;
    }
  });

  test("a connect link alone: the server as the sheet's title, nothing before Continue, Cancel opens the first run", () =>
    firstRun(
      "link",
      async ({ el, press, host, step }) => {
        // The server is checked first: its "Checking the server…" line takes the question's place until then.
        await until(() => el.querySelector(".dk-linksheet__question"));
        expect(el.querySelector("h1 .dk-linksheet__host")?.textContent).toBe("agentes.tail1234.ts.net");
        expect(el.querySelector(".dk-linksheet__question")?.textContent).toBe("Open the workspace you installed?");
        // The question first, then what it means: the owner made now.
        expect([...el.querySelectorAll(".dk-linksheet__body p")].map((p) => p.textContent)).toEqual([
          "You create its owner account now.",
        ]);
        expect([...el.querySelectorAll(".dk-sh__acts button")].map((b) => b.textContent)).toEqual([
          "Cancel",
          "Continue",
        ]);
        expect(host.list.current).toBeNull();
        await press("Cancel");
        // No server open: the whole first run takes the window.
        await until(() => step() === "welcome");
        expect(host.layer.route).toEqual({ screen: "firstRun" });
      },
      {
        realChecks: true,
        host: (host) => {
          host.layer.route = { screen: "link" };
        },
      },
    ));
});

describe("Preparing the agents' programs", () => {
  const here = { hold: "database", pace: 1 } as const;
  const toPrograms = async (screen: Screen, device = "Mac") => {
    await ownerForm(screen, { row: `Run free on this ${device}` });
    await screen.submit("dk-first-owner");
    await until(() => screen.step() === "programs");
    expect(screen.choices).toHaveLength(0);
  };

  test("only the missing programs, optional and checked initially, with the same access choice afterwards", async () => {
    const calls: AppProgram[][] = [];
    await firstRun(
      "first",
      async (screen) => {
        await toNetwork(screen);
        await until(() => screen.button("Install and turn on access"));
        expect(calls).toEqual([]);
        await screen.press("Install and turn on access");
        await until(() => screen.step() === "programs");
        expect(screen.choices).toHaveLength(0);
        expect(screen.title()).toBe("What should we install for your agents?");
        expect(screen.el.textContent).toContain("ripgrep");
        expect(screen.el.querySelector("#prepare-claude")).toBeNull();
        expect(screen.el.querySelector("#prepare-cursor")).toBeNull();
        expect(screen.el.querySelector("#prepare-desktop")).toBeNull();
        expect(screen.el.querySelector("#prepare-tools")?.getAttribute("aria-checked")).toBe("true");
        await act(async () => screen.el.querySelector<HTMLElement>("#prepare-tools")?.click());
        await screen.press("Install and continue");
        await until(() => screen.step() === "setup");
        expect(calls).toEqual([[], ["codex"]]);
        expect(screen.choices).toEqual([
          expect.objectContaining({ email: "ana@example.com", place: "everywhere", way: { kind: "tailscale" } }),
        ]);
      },
      {
        here,
        host: (host) => {
          host.appPrograms = async (install) => {
            calls.push(install);
            return install.length
              ? [{ id: "codex", state: "ready" }]
              : [
                  { id: "claude", state: "ready" },
                  { id: "codex", state: "download" },
                  { id: "tools", state: "brew", missing: ["rg"] },
                  { id: "cursor", state: "download" },
                ];
          };
        },
      },
    );
  });

  test("Linux groups the screen and the missing commands under one prompt and retries only the failed download", async () => {
    const calls: AppProgram[][] = [];
    await firstRun(
      "linux",
      async (screen) => {
        await toPrograms(screen, "computer");
        expect(screen.el.textContent).toContain("TigerVNC (Xvnc) + XFCE");
        expect(screen.el.textContent).toContain("APT");
        await screen.press("Install and continue");
        await until(() => screen.button("Try again"));
        expect(screen.el.querySelector('[role="alert"]')?.textContent).toContain("still unavailable");
        expect(screen.el.querySelectorAll('[aria-label="Found"]')).toHaveLength(4);
        expect(screen.choices).toHaveLength(0);
        expect(calls).toEqual([["tools", "desktop"], ["browser"], ["claude"], ["codex"]]);
        await screen.press("Try again");
        await until(() => screen.step() === "setup");
        expect(calls.slice(4)).toEqual([["codex"]]);
        expect(screen.choices).toHaveLength(1);
      },
      {
        here,
        programs: "missing",
        host: (host) => {
          const prepare = host.appPrograms;
          host.appPrograms = async (install) => {
            if (install.length) calls.push(install);
            // A process that finished but did not find Codex afterwards.
            if (install[0] === "codex" && calls.length === 4) return [{ id: "codex", state: "download" }];
            return prepare(install);
          };
        },
      },
    );
  });

  test("manual programs keep one detail under the name and put help beside it", () =>
    firstRun(
      "linux",
      async (screen) => {
        await toPrograms(screen, "computer");
        const rows = screen.el.querySelectorAll(".dk-first__rows > *");
        expect(rows).toHaveLength(5);
        for (const row of rows) {
          expect(row.firstElementChild?.classList.contains("ac-brand--sm")).toBe(true);
          expect(row.querySelector(".dk-first__rowtext")?.children.length).toBeLessThanOrEqual(2);
        }
        expect(rows[0]?.querySelector("small")?.textContent).toContain("ripgrep");
        expect(rows[0]?.lastElementChild?.textContent).toBe("Copy install command");
        expect(rows[4]?.querySelector("small")?.textContent).toContain("TigerVNC");
        expect(rows[4]?.lastElementChild?.textContent).toBe("Install this through your system.");
      },
      {
        here,
        programs: "manual",
        host: (host) => {
          const read = host.appPrograms;
          host.appPrograms = async (install) =>
            (await read(install)).map((row) =>
              row.id === "tools" ? { ...row, aptCommand: "sudo apt install git" } : row,
            );
        },
      },
    ));

  test("the download status and any error take the place of the program detail", async () => {
    let finish!: () => void;
    const download = new Promise<void>((done) => {
      finish = done;
    });
    await firstRun(
      "first",
      async (screen) => {
        await toPrograms(screen);
        const text = () => screen.el.querySelector(".dk-first__rowtext");
        expect(text()?.querySelector("small")?.textContent).toBe("Google Chrome");
        await screen.press("Install and continue");
        expect(text()?.children).toHaveLength(2);
        expect(text()?.querySelector("small")?.textContent).toBe("Installing…");
        await act(async () => finish());
        await until(() => screen.button("Try again"));
        expect(text()?.children).toHaveLength(2);
        expect(text()?.querySelector('[role="alert"]')?.textContent).toContain("still unavailable");
      },
      {
        here,
        host: (host) => {
          host.appPrograms = async (install) => {
            if (install.length) await download;
            return [{ id: "browser", state: "download" }];
          };
        },
      },
    );
  });

  test("Back and Do it later install nothing, even without a package manager", () =>
    firstRun(
      "first",
      async (screen) => {
        await toPrograms(screen);
        expect(screen.el.querySelector("#prepare-tools")).toBeNull();
        expect(screen.button("Homebrew")?.closest(".dk-first__rowtext")).toBeNull();
        await screen.press("Homebrew");
        expect(screen.opened).toEqual(["https://brew.sh/"]);
        await screen.press("Check again");
        expect(screen.step()).toBe("programs");
        await pressEscape();
        await until(() => screen.step() === "owner");
        expect(screen.el.querySelector<HTMLInputElement>('input[type="email"]')?.value).toBe("ana@example.com");
        await screen.submit("dk-first-owner");
        await until(() => screen.step() === "programs");
        await screen.press("Do it later");
        await until(() => screen.step() === "setup");
        expect(screen.choices[0]?.place).toBe("here");
        expect((await screen.host.appPrograms([])).some((p) => p.state === "ready")).toBe(false);
      },
      { here, programs: "manual" },
    ));

  test("Back keeps the address, and a local retry skips programs and never enables sharing", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, step, press, choices } = screen;
        await toNetwork(screen);
        await act(async () => el.querySelector<HTMLElement>("#way-address")?.click());
        await act(async () => typeInto(el.querySelector("#way-address-url"), "https://agentes.example.com/"));
        await press("Install and turn on access");
        await until(() => step() === "programs");
        await press("Back");
        await until(() => step() === "net");
        expect(el.querySelector<HTMLInputElement>("#way-address-url")?.value).toBe("https://agentes.example.com");
        expect(choices).toHaveLength(0);
        await press("Install only on this Mac");
        await until(() => step() === "programs");
        await press("Do it later");
        await until(() => screen.button("Try again"));
        await press("Try again");
        await until(() => choices.length === 2);
        expect(choices.map(({ place, way }) => [place, way])).toEqual([
          ["here", undefined],
          ["here", undefined],
        ]);
      },
      { programs: "missing", here: { fail: "start", pace: 1 } },
    ));

  test("a failed check is visible, can be repeated and doesn't block the setup", () =>
    firstRun(
      "first",
      async (screen) => {
        const read = screen.host.appPrograms;
        screen.host.appPrograms = async () => {
          throw new Error("missing runner");
        };
        await toPrograms(screen);
        expect(screen.el.textContent).toContain("We couldn't check the programs on this Mac.");
        screen.host.appPrograms = read;
        await screen.press("Try again");
        await until(() => screen.step() === "setup");
        expect(screen.choices).toHaveLength(1);
      },
      { here },
    ));

  test("leaving while a download runs does not start any of the queued installs or submit twice", async () => {
    let finish!: () => void;
    const waiting = new Promise<void>((done) => {
      finish = done;
    });
    const calls: AppProgram[][] = [];
    await firstRun(
      "first",
      async (screen) => {
        await toPrograms(screen);
        await screen.press("Install and continue");
        await screen.press("Continue without waiting");
        await until(() => screen.step() === "setup");
        await act(async () => finish());
        expect(calls).toEqual([["tools"]]);
        expect(screen.choices).toHaveLength(1);
      },
      {
        here,
        programs: "missing",
        host: (host) => {
          const prepare = host.appPrograms;
          host.appPrograms = async (install) => {
            if (!install.length) return prepare([]);
            calls.push(install);
            await waiting;
            return [{ id: "tools", state: "ready" }];
          };
        },
      },
    );
  });

  test("a failed host sync stops at the computer step and offers a retry", () =>
    firstRun(
      "first",
      async (screen) => {
        await toSetup(screen);
        await until(() => screen.button("Try again"));
        expect(screen.title()).toBe("Setup didn't finish");
        const failed = stepOf(screen.el, "Connecting this Mac to your agents");
        expect(failed?.dataset.state).toBe("failed");
        expect(failed?.textContent).toContain("This Mac couldn't connect to agentes.chat.");
      },
      { here: { fail: "computer", pace: 1 } },
    ));
});

describe("Local setup", () => {
  test("owner, access and usage together, with one local action and the first error focused", () =>
    firstRun("first", async ({ el, press, step, title, lead, counter, foot, submit, choices }) => {
      await press("Run free on this Mac");
      await until(() => step() === "owner");
      expect(el.querySelector(".dk-first__card .dk-first__art .ac-place")?.getAttribute("data-place")).toBe("here");
      expect(counter()).toBe("Local setup");
      expect(title()).toBe("Install agentes.chat on this Mac");
      expect(lead()).toBe("You'll own the server. Your data stays in ~/.agentes.");
      const name = el.querySelector<HTMLInputElement>('input[autocomplete="name"]');
      const email = el.querySelector<HTMLInputElement>('input[type="email"]');
      expect(name?.value).toBe("Ana Souza");
      expect(document.activeElement).toBe(name);
      expect([...el.querySelectorAll(".dk-first__fields label")].map((l) => l.textContent)).toEqual([
        "Your name",
        "Your email",
      ]);
      expect(el.querySelector(".dk-first__check label")?.textContent).toBe("Send anonymous usage statistics");
      expect(el.querySelector("#here-usage")?.getAttribute("aria-checked")).toBe("true");
      expect(el.textContent).toContain("Quitting the app stops the server.");
      expect(el.textContent).toContain("access files with your permissions");
      expect(foot()).toEqual(["Back", "Install on this Mac"]);
      expect(el.querySelector(".dk-flow__foot .ac-btn--primary")?.getAttribute("form")).toBe("dk-first-owner");
      await act(async () => typeInto(name, "   "));
      await submit("dk-first-owner");
      expect(document.activeElement).toBe(name);
      expect(el.querySelectorAll(".ac-field__error")).toHaveLength(2);
      await act(async () => typeInto(name, "Ana"));
      await submit("dk-first-owner");
      expect(el.textContent).toContain("Write your email, like ana@example.com.");
      expect(document.activeElement).toBe(email);
      expect(choices).toEqual([]);
      expect(step()).toBe("owner");
    }));

  test("a connected Tailscale never opts a new installation in, and usage can be turned off independently", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, press, foot, choices, submit } = screen;
        await ownerForm(screen);
        expect(
          [...el.querySelectorAll('[role="radio"]')].map((r) => [r.textContent, r.getAttribute("aria-checked")]),
        ).toEqual([
          ["Only on this Mac", "true"],
          ["Other devices", "false"],
        ]);
        await press("Other devices");
        expect(foot()).toEqual(["Back", "Choose access"]);
        await press("Only on this Mac");
        await act(async () => (el.querySelector("#here-usage") as HTMLElement).click());
        await submit("dk-first-owner");
        expect(choices).toEqual([{ name: "Ana Souza", email: "ana@example.com", place: "here", usage: false }]);
      },
      { here: { hold: "database" } },
    ));

  test("a failed status read offers a retry without creating a second server", () =>
    firstRun("first", async ({ host, press, step, foot, choices }) => {
      const read = host.localServer;
      host.localServer = async () => {
        throw new Error("unavailable");
      };
      await press("Run free on this Mac");
      await until(() => step() === "read-error");
      expect(foot()).toEqual(["Back", "Try again"]);
      host.localServer = read;
      await press("Try again");
      await until(() => step() === "owner");
      expect(choices).toEqual([]);
    }));

  test("a failed Tailscale lookup explains how to recover and a successful check waits for confirmation", () =>
    firstRun("first", async (screen) => {
      const { host, el, press, choices, foot } = screen;
      const read = host.tailscale;
      host.tailscale = async () => {
        throw new Error("unavailable");
      };
      await toNetwork(screen);
      await until(() => el.querySelector('[role="alert"]'));
      expect(foot()).toEqual(["Back", "Install only on this Mac", "Check again"]);
      expect(el.querySelector('[role="alert"]')?.textContent).toContain("Couldn't reach Tailscale");
      await press("Check again");
      expect(el.querySelectorAll('[role="alert"]')).toHaveLength(1);
      host.tailscale = read;
      await press("Check again");
      await until(() => screen.button("Install and turn on access"));
      expect(el.querySelector('[role="alert"]')).toBeNull();
      expect(choices).toEqual([]);
    }));

  test("Tailscale off on a Mac: Open in the footer, a local fallback and Esc back to the same choices", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, press, step, counter, title, lead, foot, tailscale, choices } = screen;
        await toNetwork(screen);
        await until(() => screen.button("Open Tailscale"));
        expect(counter()).toBe("Local setup");
        expect(title()).toBe("How will other devices reach the server?");
        expect(lead()).toBe("Use a private network or your own HTTPS address.");
        expect(
          [...el.querySelectorAll(".dk-way__item")].map((row) => [
            row.querySelector("b")?.textContent,
            row.querySelector('[role="radio"]')?.getAttribute("aria-checked"),
          ]),
        ).toEqual([
          ["Through Tailscale", "true"],
          ["Through an address of mine", "false"],
        ]);
        expect(el.querySelector(".dk-way__now")?.textContent).toBe("Waiting for Tailscale…");
        expect(foot()).toEqual(["Back", "Install only on this Mac", "Open Tailscale"]);
        expect([...el.querySelectorAll(".ac-btn--primary")].map((b) => b.textContent)).toEqual(["Open Tailscale"]);
        expect(el.querySelector(".dk-way .ac-btn")).toBeNull();
        await press("Open Tailscale");
        expect(tailscale).toEqual(["app"]);
        await pressEscape();
        expect(step()).toBe("owner");
        expect((el.querySelector('input[type="email"]') as HTMLInputElement).value).toBe("ana@example.com");
        expect(foot()).toEqual(["Back", "Choose access"]);
        expect(choices).toEqual([]);
      },
      { here: { tailscale: "off" } },
    ));

  test("Tailscale turns on while it waits: explicit confirmation before installing", async () => {
    let state: Tailnet = { state: "missing" };
    await firstRun(
      "first",
      async (screen) => {
        const { el, press, step, tailscale, choices } = screen;
        await toNetwork(screen);
        await until(() => screen.button("Download Tailscale"));
        await press("Download Tailscale");
        expect(tailscale).toEqual(["download"]);
        await until(() => el.querySelector(".dk-way__now")?.textContent === "Waiting for Tailscale…");
        // Installed and signed in: only the footer changes.
        state = { state: "on", device: "ana-mac.tail1234.ts.net" };
        await until(() => screen.button("Install and turn on access"));
        expect(step()).toBe("net");
        expect(choices).toEqual([]);
        await press("Install and turn on access");
        expect(choices).toEqual([
          { name: "Ana Souza", email: "ana@example.com", place: "everywhere", way: { kind: "tailscale" }, usage: true },
        ]);
      },
      {
        here: { tailscale: "missing", hold: "account", pace: 10 },
        host: (host) => {
          host.tailscale = async () => state;
        },
      },
    );
  });

  test("an address of mine: the installer checks its form only, then the setup checks where it leads", async () => {
    await firstRun(
      "first",
      async (screen) => {
        const { el, press, step, choices } = screen;
        await toNetwork(screen);
        await act(async () => (el.querySelector("#way-address") as HTMLElement).click());
        expect(el.querySelector(".dk-way__tunnel")?.textContent).toBe("Point it at http://127.0.0.1:4310Copy");
        await act(async () => typeInto(el.querySelector("#way-address-url"), "https://agentes.example.com/chat"));
        await press("Install and turn on access");
        expect(step()).toBe("net");
        expect(el.querySelector(".ac-field__error")?.textContent).toContain("without a path");
        expect(document.activeElement).toBe(el.querySelector("#way-address-url"));
        expect(choices).toEqual([]);
        // Typing again clears it.
        await act(async () => typeInto(el.querySelector("#way-address-url"), "https://agentes.example.com/"));
        expect(el.querySelector(".ac-field__error")).toBeNull();
        await press("Install and turn on access");
        await until(() => step() === "setup");
        expect(choices).toEqual([
          {
            name: "Ana Souza",
            email: "ana@example.com",
            place: "everywhere",
            way: { kind: "address", url: "https://agentes.example.com" },
            usage: true,
          },
        ]);
        // It leads here: the phone's code, without Tailscale's step on the phone.
        await until(() => step() === "done");
        expect([...el.querySelectorAll(".dk-first__numbered > li > b")].map((b) => b.textContent)).toEqual([
          "Install the agentes.chat app",
          "Point the camera at the code",
        ]);
        await until(() => el.querySelector(".dk-first__addr b")?.textContent === "agentes.example.com");
      },
      { here: { tailscale: "off", pace: 10 } },
    );
  });

  test("an address that doesn't lead here: why, Try again, Change the address and Continue only on this Mac", async () => {
    const reaches: unknown[] = [];
    await firstRun(
      "first",
      async (screen) => {
        const { el, press, step, foot, host, button } = screen;
        await toNetwork(screen);
        await act(async () => (el.querySelector("#way-address") as HTMLElement).click());
        await act(async () => typeInto(el.querySelector("#way-address-url"), "https://agentes.example.com"));
        await press("Install and turn on access");
        await until(() => step() === "setup" && !!el.querySelector(".dk-first__ask .dk-honest"));
        const reach = stepOf(el, "Other devices") as HTMLElement;
        expect(reach.dataset.state).toBe("warn");
        expect(reach.querySelector(".dk-honest")?.textContent).toBe(
          "We couldn't open it. Check that your tunnel is on and points to http://127.0.0.1:4310.",
        );
        // A transient failure keeps retry first. Local access already works.
        expect(reach.querySelectorAll("button")).toHaveLength(0);
        expect(foot()).toEqual(["Continue only on this Mac", "Change the address", "Try again"]);
        expect(button("Try again")?.className).toContain("ac-btn--primary");
        expect(screen.title()).toBe("Running only on this Mac");
        // Try again: access alone, through the same address.
        await press("Try again");
        await until(() => reaches.length === 1 && !!button("Change the address"));
        expect(reaches).toEqual([{ kind: "address", url: "https://agentes.example.com" }]);
        // Back to the last step with the address in its field; set up already, so no Back.
        await press("Change the address");
        await until(() => step() === "net");
        expect((el.querySelector("#way-address-url") as HTMLInputElement).value).toBe("https://agentes.example.com");
        expect(foot()).toEqual(["Continue only on this Mac", "Turn on access"]);
        await act(async () => typeInto(el.querySelector("#way-address-url"), "https://chat.example.org"));
        await press("Turn on access");
        await until(() => reaches.length === 2 && !!button("Continue only on this Mac"));
        expect(reaches[1]).toEqual({ kind: "address", url: "https://chat.example.org" });
        expect(screen.choices).toHaveLength(1);
        await press("Continue only on this Mac");
        await until(() => host.layer.route === null);
      },
      {
        here: { tailscale: "off", addr: "unreachable", pace: 10 },
        host: (host) => {
          const reach = host.setLocalReach;
          host.setLocalReach = (on, way) => {
            reaches.push(way);
            return reach(on, way);
          };
        },
      },
    );
  });

  test("another server: correct the address first and retry access without reinstalling", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, press, step, foot, choices, host } = screen;
        await toNetwork(screen);
        await act(async () => (el.querySelector("#way-address") as HTMLElement).click());
        await act(async () => typeInto(el.querySelector("#way-address-url"), "https://other.example.com"));
        await press("Install and turn on access");
        await until(() => screen.button("Change the address"));
        expect(screen.title()).toBe("The address leads to another server");
        expect(foot()).toEqual(["Continue only on this Mac", "Try again", "Change the address"]);
        expect(el.querySelector(".ac-btn--primary")?.textContent).toBe("Change the address");
        expect(el.querySelector('[role="alert"]')?.textContent).toContain("tunnel or proxy");
        await press("Change the address");
        await until(() => step() === "net");
        const field = el.querySelector<HTMLInputElement>("#way-address-url");
        expect(field?.value).toBe("https://other.example.com");
        expect(document.activeElement).toBe(field);
        await act(async () => typeInto(field, "https://chat.example.com/"));
        host.checkAddress = async (url) => ({ ok: true, url });
        await press("Turn on access");
        await until(() => step() === "done");
        expect(choices).toHaveLength(1);
        expect((await host.localServer()).publicUrl).toBe("https://chat.example.com");
      },
      { here: { addr: "other", pace: 10 } },
    ));

  test("Install only on this Mac: agentes.chat only on this Mac, no access step", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, press, step, choices } = screen;
        await toNetwork(screen);
        await press("Install only on this Mac");
        await until(() => step() === "setup");
        expect(choices[0]?.place).toBe("here");
        expect(choices[0]?.way).toBeUndefined();
        expect(stepOf(el, "Turning on access from other devices")).toBeUndefined();
      },
      { here: { tailscale: "off", hold: "account", pace: 10 } },
    ));

  test("with Tailscale already connected, other devices still require a separate confirmation", () =>
    firstRun(
      "first",
      async (screen) => {
        await toNetwork(screen);
        await until(() => screen.button("Install and turn on access"));
        expect(screen.foot()).toEqual(["Back", "Install only on this Mac", "Install and turn on access"]);
        expect(screen.choices).toEqual([]);
        await screen.press("Install and turn on access");
        expect(screen.choices).toEqual([
          { name: "Ana Souza", email: "ana@example.com", place: "everywhere", way: { kind: "tailscale" }, usage: true },
        ]);
      },
      { here: { hold: "account", pace: 10 } },
    ));

  test("only on this Mac: the layer steps aside once it's set up", () =>
    firstRun(
      "first",
      async (screen) => {
        const { step, host, choices } = screen;
        await ownerForm(screen);
        await screen.submit("dk-first-owner");
        await until(() => step() === "setup");
        await until(() => host.layer.route === null);
        expect(choices[0]?.place).toBe("here");
      },
      { here: { pace: 10 } },
    ));
});

describe("Setting everything up", () => {
  test("the steps in the frame, the title focused for screen readers, Cancel alone and no Back", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, counter, title, foot } = screen;
        await toSetup(screen);
        await until(() => stepOf(el, "Creating your account")?.dataset.state === "active");
        expect(counter()).toBe("Local setup");
        expect(title()).toBe("Getting everything ready");
        expect(document.activeElement).toBe(el.querySelector("h1"));
        expect(foot()).toEqual(["Cancel"]);
        expect(
          [...el.querySelectorAll<HTMLElement>(".dk-first__steps > li")].map((li) => [
            li.querySelector("b")?.textContent,
            li.dataset.state,
          ]),
        ).toEqual([
          ["Preparing your data", "done"],
          ["Starting the server", "done"],
          ["Creating your account", "active"],
        ]);
        // Before 10 s, no time.
        expect(el.querySelector(".dk-fr__steptime")).toBeNull();
        expect(el.querySelector(".dk-fr__stepline")).toBeNull();
      },
      { here: { hold: "account", pace: 10 } },
    ));

  test("past 30 s: its time, and the slow line with Copy details", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, foot } = screen;
        await toSetup(screen);
        await until(() => stepOf(el, "Starting the server")?.dataset.state === "active");
        setSystemTime(new Date(Date.now() + 31_000));
        try {
          await until(() => stepOf(el, "Starting the server")?.querySelector(".dk-fr__steptime"));
          const step = stepOf(el, "Starting the server") as HTMLElement;
          expect(step.querySelector(".dk-fr__steptime")?.textContent).toBe("0:31");
          expect(step.querySelector(".dk-fr__steptime")?.getAttribute("aria-hidden")).toBe("true");
          expect(step.querySelector(".dk-fr__stepline")?.textContent).toBe(
            "Taking a little longer than expected · Copy details",
          );
          expect(foot()).toEqual(["Cancel"]);
        } finally {
          setSystemTime();
        }
      },
      { here: { hold: "start", pace: 10 } },
    ));

  test("Cancel stops it, and the step it started from comes back as it was", async () => {
    let cancels = 0;
    let cancelNow: (() => Promise<void>) | null = null;
    await firstRun(
      "first",
      async (screen) => {
        const { el, step, button, press } = screen;
        await toSetup(screen);
        await until(() => stepOf(el, "Creating your account")?.dataset.state === "active");
        await press("Cancel");
        expect(cancels).toBe(1);
        // Busy while what it started stops, the same width.
        expect(button("Cancel")?.getAttribute("aria-busy")).toBe("true");
        await act(async () => cancelNow?.());
        await until(() => step() === "net");
        expect(el.querySelector('[role="radio"][aria-checked="true"]')?.id).toBe("way-tailscale");
        await pressEscape();
        expect(step()).toBe("owner");
        expect((el.querySelector('input[type="email"]') as HTMLInputElement).value).toBe("ana@example.com");
      },
      {
        here: { hold: "account", pace: 10 },
        host: (host) => {
          const cancel = host.cancelLocalSetup;
          host.cancelLocalSetup = async () => {
            cancels++;
            cancelNow = cancel;
          };
        },
      },
    );
  });

  test("a Cancel that didn't go through says so, and can be pressed again", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, step, button, press, host } = screen;
        await toSetup(screen);
        await until(() => stepOf(el, "Creating your account")?.dataset.state === "active");
        const cancel = host.cancelLocalSetup;
        host.cancelLocalSetup = async () => {
          throw new Error("not now");
        };
        await press("Cancel");
        await until(() => document.querySelector(".dk-toast")?.textContent === "Something went wrong. Try again.");
        expect(button("Cancel")?.getAttribute("aria-busy")).not.toBe("true");
        host.cancelLocalSetup = cancel;
        await press("Cancel");
        await until(() => step() === "net");
      },
      { here: { hold: "account", pace: 10 } },
    ));

  test("Esc is Cancel while it runs, and after a failure", async () => {
    await firstRun(
      "first",
      async (screen) => {
        await toSetup(screen);
        await until(() => stepOf(screen.el, "Creating your account")?.dataset.state === "active");
        await pressEscape();
        await until(() => screen.step() === "net");
      },
      { here: { hold: "account", pace: 10 } },
    );
    await firstRun(
      "first",
      async (screen) => {
        await toSetup(screen);
        await until(() => screen.button("Try again"));
        await pressEscape();
        await until(() => screen.step() === "net");
      },
      { here: { fail: "start", pace: 10 } },
    );
  });

  test("a failed step: what happened, then Cancel and Try again", async () => {
    let runs = 0;
    await firstRun(
      "first",
      async (screen) => {
        const { el, button, press, foot, step, title } = screen;
        await toSetup(screen);
        await until(() => button("Try again"));
        const failed = stepOf(el, "Starting the server") as HTMLElement;
        expect(failed.dataset.state).toBe("failed");
        expect(failed.querySelector(".dk-honest")?.textContent).toBe("agentes.chat didn't start on this Mac.");
        // The title says how it ended, never that it is still getting ready.
        expect(title()).toBe("Setup didn't finish");
        expect(foot()).toEqual(["Cancel", "Try again"]);
        expect(document.activeElement).toBe(button("Try again") ?? null);
        await press("Try again");
        await until(() => runs === 2 && button("Try again"));
        await press("Cancel");
        await until(() => step() === "net");
        expect(runs).toBe(2);
      },
      {
        here: { fail: "start", pace: 10 },
        host: (host) => {
          const install = host.installLocalServer;
          host.installLocalServer = (choice) => {
            runs++;
            return install(choice);
          };
        },
      },
    );
  });

  test("a failed step says where help is: Send a report shows the report over the window, GitHub its issues", async () => {
    await firstRun(
      "first",
      async (screen) => {
        const { el, button, press, opened } = screen;
        await toSetup(screen);
        await until(() => button("Try again"));
        const failed = stepOf(el, "Starting the server") as HTMLElement;
        expect(failed.querySelector(".dk-fr__stepline")?.textContent).toBe(
          "Need help? Send a report or ask on GitHub.",
        );
        await press("ask on GitHub");
        expect(opened).toEqual(["https://github.com/agentes-chat/agentes-chat/issues"]);
        await press("Send a report");
        await until(() => document.querySelector(".dk-report-scrim .dk-report"));
      },
      { here: { fail: "start", pace: 10 } },
    );
  });

  test("another app's database in the folder: nothing touched, Quit or a new database, which sets it up there", async () => {
    const quits: number[] = [];
    let folders = 0;
    await firstRun(
      "first",
      async (screen) => {
        const { el, button, press, foot, title, choices, host } = screen;
        await toSetup(screen);
        await until(() => button("Start with a new database"));
        const { dir } = await host.localServer();
        const failed = el.querySelector('.dk-first__steps > li[data-state="failed"]') as HTMLElement;
        expect(failed.querySelector(".dk-honest")?.textContent).toBe(
          `${dir} holds a database another app made. agentes.chat leaves it as it is.`,
        );
        expect(title()).toBe("Setup didn't finish");
        expect(foot()).toEqual(["Quit agentes.chat", "Start with a new database"]);
        await press("Quit agentes.chat");
        expect(quits).toHaveLength(1);
        await press("Start with a new database");
        // The setup runs again at once, in the app's own folder, with the same owner and access.
        await until(() => choices.length === 2 && !button("Start with a new database"));
        expect(folders).toBe(1);
        expect(choices[1]).toEqual(choices[0] as LocalChoice);
        const moved = (await host.localServer()).dir;
        expect(moved).not.toBe(dir);
        expect(moved).toEndWith("/chat.agentes.desktop/server");
      },
      {
        here: { fail: "foreign", pace: 10 },
        host: (host) => {
          host.quit = async () => {
            quits.push(1);
          };
          const next = host.newLocalFolder;
          host.newLocalFolder = () => {
            folders++;
            return next();
          };
        },
      },
    );
  });

  test("a processor too old for the server is said before anything is set up, with another server as the way on", () =>
    firstRun(
      "first",
      async (screen) => {
        await screen.press("Run free on this Mac");
        await until(() => screen.step() === "old-processor");
        expect(screen.title()).toBe("This Mac's processor is too old");
        expect(screen.lead()).toBe(
          "The local server can't run on it. If this is a virtual machine, set its processor type to host and restart it.",
        );
        expect(screen.foot()).toEqual(["Use another server"]);
        await screen.press("Use another server");
        expect(screen.step()).toBe("welcome");
        expect(screen.choices).toHaveLength(0);
      },
      { here: { oldProcessor: true } },
    ));

  test("a setup the runner refuses on this processor ends on the same words, never on Try again", () =>
    firstRun(
      "first",
      async (screen) => {
        await toSetup(screen);
        await until(() => screen.step() === "old-processor");
        expect(screen.title()).toBe("This Mac's processor is too old");
        expect(screen.foot()).toEqual(["Use another server"]);
      },
      { here: { fail: "oldProcessor", pace: 10 } },
    ));

  test("another app's data in the folder is used only once the person says so", async () => {
    let kept = 0;
    await firstRun(
      "first",
      async (screen) => {
        const { el, button, press, foot, choices, host } = screen;
        await toSetup(screen);
        await until(() => button("Use this data"));
        const { dir } = await host.localServer();
        const failed = el.querySelector('.dk-first__steps > li[data-state="failed"]') as HTMLElement;
        expect(failed.querySelector(".dk-honest")?.textContent).toBe(
          `${dir} has data from another app. Use it in agentes.chat, or start with a new database.`,
        );
        expect(foot()).toEqual(["Use this data", "Start with a new database"]);
        expect(kept).toBe(0);
        await press("Use this data");
        await until(() => choices.length === 2 && !button("Use this data"));
        expect(kept).toBe(1);
        expect(choices[1]).toEqual(choices[0] as LocalChoice);
        expect((await host.localServer()).dir).toBe(dir);
      },
      {
        here: { fail: "otherApp", pace: 10 },
        host: (host) => {
          const keep = host.keepLocalFolder;
          host.keepLocalFolder = () => {
            kept++;
            return keep();
          };
        },
      },
    );
  });

  test("the click left on Tailscale's page: that page a button away, no time limit, and Continue only on this Mac ends on this Mac", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, press, host, tailscale } = screen;
        await toSetup(screen);
        await until(() => el.querySelector(".dk-first__ask"));
        const reach = stepOf(el, "Waiting for Tailscale approval") as HTMLElement;
        expect(reach.dataset.state).toBe("active");
        expect(screen.title()).toBe("Enable HTTPS in Tailscale");
        expect(screen.foot()).toEqual(["Continue only on this Mac", "Cancel", "Open Tailscale's page"]);
        expect(reach.querySelector(".dk-first__ask")?.textContent).toStartWith(
          "On the Tailscale page that opened, click Enable.",
        );
        expect([...reach.querySelectorAll(".dk-first__ask b")].map((b) => b.textContent)).toEqual(["Enable"]);
        await press("Open Tailscale's page");
        expect(tailscale).toEqual(["https"]);
        // Waiting on the person is never slow.
        setSystemTime(new Date(Date.now() + 120_000));
        try {
          await act(() => new Promise((resolve) => setTimeout(resolve, 1100)));
          expect(reach.querySelector(".dk-fr__steptime, .dk-fr__stepline")).toBeNull();
        } finally {
          setSystemTime();
        }
        // The wait couldn't be ended: it says so and goes on, the button still there.
        const stop = host.stopLocalReach;
        host.stopLocalReach = async () => {
          throw new Error("not now");
        };
        await press("Continue only on this Mac");
        await until(() => document.querySelector(".dk-toast")?.textContent === "Something went wrong. Try again.");
        host.stopLocalReach = stop;
        await press("Continue only on this Mac");
        await until(() => host.layer.route === null);
      },
      { here: { approve: true, pace: 10 } },
    ));

  test("retry Tailscale after a warning, then finish locally during approval", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, press, host, foot, title } = screen;
        await toSetup(screen);
        await until(() => foot().includes("Try again"));
        const reach = stepOf(el, "Other devices") as HTMLElement;
        expect(reach.dataset.state).toBe("warn");
        expect(reach.querySelector(".dk-fr__problem")?.textContent).toContain(
          "HTTPS is off on your Tailscale network. Turn it on",
        );
        // Set up, with access still to see to.
        expect(title()).toBe("Running only on this Mac");
        expect(foot()).toEqual(["Continue only on this Mac", "Try again"]);
        await press("Try again");
        await until(() => foot().includes("Open Tailscale's page"));
        expect(foot()).toEqual(["Continue only on this Mac", "Open Tailscale's page"]);
        expect(el.querySelectorAll(".dk-first__steps > li")).toHaveLength(1);
        expect(screen.choices).toHaveLength(1);
        await press("Continue only on this Mac");
        await until(() => host.layer.route === null);
      },
      { here: { fail: "reach", pace: 10 } },
    ));

  test("in Portuguese, on this PC", async () => {
    await firstRun(
      "first",
      async (screen) => {
        const { el, title, counter } = screen;
        await ownerForm(screen, { row: "Rodar grátis neste Mac" });
        expect(counter()).toBe("Instalação local");
        await screen.submit("dk-first-owner");
        await until(() => stepOf(el, "Criando a sua conta")?.dataset.state === "active");
        expect(title()).toBe("Preparando tudo");
        expect(screen.foot()).toEqual(["Cancelar"]);
      },
      { here: { hold: "account", pace: 10 }, lang: "pt-BR" },
    );
    await firstRun(
      "windows",
      async (screen) => {
        await ownerForm(screen, { row: "Run free on this PC" });
        expect(screen.el.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain(
          "Only on this PC",
        );
        expect(screen.el.querySelector(".dk-first__art canvas.ac-computer")?.getAttribute("data-kind")).toBe("windows");
      },
      { here: { hold: "account", pace: 10 } },
    );
  });

  test("shown again mid-setup, the window keeps the setup", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, host, step } = screen;
        await toSetup(screen);
        await until(() => stepOf(el, "Creating your account")?.dataset.state === "active");
        await act(async () => host.showLayer({ screen: "firstRun" }));
        expect(step()).toBe("setup");
        expect(stepOf(el, "Creating your account")?.dataset.state).toBe("active");
      },
      { here: { hold: "account", pace: 10 } },
    ));
});

describe("Done, take it to your phone", () => {
  test("the code beside its three steps, the address with Copy, and Open agentes.chat the one way on", async () => {
    const copied: string[] = [];
    const clipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });
    try {
      await firstRun(
        "first",
        async (screen) => {
          const { el, press, step, title, foot, host, counter, button } = screen;
          await toSetup(screen);
          await until(() => step() === "done");
          expect(counter()).toBe("Local setup");
          expect(title()).toBe("Sign in on your phone");
          expect(screen.lead()).toContain("keep it private");
          await until(() => el.querySelector('.dk-first__qr svg[role="img"]'));
          expect(el.querySelector('.dk-first__qr svg[role="img"]')?.getAttribute("aria-label")).toBe(
            "QR code to sign in on your phone",
          );
          // Titles only: why Tailscale too is behind its ⓘ.
          expect([...el.querySelectorAll(".dk-first__numbered > li b")].map((b) => b.textContent)).toEqual([
            "Install the agentes.chat app",
            "Install Tailscale and sign in with the same account",
            "Point the camera at the code",
          ]);
          expect(el.querySelector(".dk-first__numbered small")).toBeNull();
          expect(el.querySelector(".dk-first__numbered .ac-hint")?.getAttribute("aria-label")).toBe(
            "About Install Tailscale and sign in with the same account",
          );
          expect(el.querySelector(".dk-first__addr")?.textContent).toBe("Server address · ana-mac.tail1234.ts.netCopy");
          expect(el.querySelector(".dk-first__addr b")?.textContent).toBe("ana-mac.tail1234.ts.net");
          await press("Copy");
          await until(() => button("Copied"));
          expect(copied).toEqual(["https://ana-mac.tail1234.ts.net"]);
          // One button: opening agentes.chat is also how the phone is left for later.
          expect(foot()).toEqual(["Open agentes.chat"]);
          await press("Open agentes.chat");
          await until(() => host.layer.route === null);
        },
        { here: { pace: 10 } },
      );
    } finally {
      if (clipboard) Object.defineProperty(window.navigator, "clipboard", clipboard);
      else delete (window.navigator as { clipboard?: unknown }).clipboard;
    }
  });

  test("an owner with no password is offered one, in the window where they are signed in", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, press, step, host } = screen;
        await toSetup(screen);
        await until(() => step() === "done");
        await until(() => el.textContent?.includes("A password lets you sign in on other computers."));
        await press("Add a password");
        await until(() => host.sitePaths.includes("/?open=password"));
      },
      {
        here: { pace: 10 },
        host: (host) => {
          const fetch = host.siteFetch;
          host.siteFetch = (server, method, path, body) =>
            path === "/api/app/me"
              ? Promise.resolve({ status: 200, body: JSON.stringify({ user: { hasPassword: false } }) })
              : fetch(server, method, path, body);
        },
      },
    ));

  test("a code that didn't load says so, and tries again", () =>
    firstRun(
      "first",
      async (screen) => {
        const { el, press, step } = screen;
        await toSetup(screen);
        await until(() => step() === "done");
        await until(() => el.querySelector(".dk-first__problem"));
        expect(el.querySelector(".dk-first__problem")?.textContent).toBe("The code didn't load.");
        expect(el.querySelector(".dk-first__qr, .dk-first__numbered")).toBeNull();
        expect(screen.foot()).toEqual(["Try again", "Open agentes.chat"]);
        expect(el.querySelector(".dk-first__addr")).toBeNull();
        await press("Try again");
        await until(() => el.querySelector('.dk-first__qr svg[role="img"]'));
      },
      {
        here: { pace: 10 },
        host: (host) => {
          const link = host.phoneLink;
          let asks = 0;
          host.phoneLink = () => (++asks === 1 ? Promise.reject("signed_out") : link());
        },
      },
    ));
});

describe("Run here as it already is", () => {
  test("no account left: it opens on the owner step, says so, and the name and email make the new owner", () =>
    firstRun(
      "here",
      async (screen) => {
        const { el, step, lead, submit, choices } = screen;
        await until(() => step() === "owner");
        expect(lead()).toBe("You'll own the server. Your data stays in ~/.agentes.");
        expect(screen.foot()).toEqual(["Back", "Create owner account"]);
        const [name, email] = [...el.querySelectorAll(".dk-first__fields input")];
        await act(async () => typeInto(name ?? null, "Carla Dias"));
        await act(async () => typeInto(email ?? null, "carla@example.com"));
        await submit("dk-first-owner");
        await until(() => choices.length > 0);
        expect(choices[0]).toMatchObject({ name: "Carla Dias", email: "carla@example.com" });
      },
      { here: { owner: false, hold: "account", pace: 10 } },
    ));

  test("erased from its settings: the owner step says where the old data went", () =>
    firstRun("here", async ({ host, step, lead }) => {
      await act(async () => {
        await host.eraseLocalServer();
      });
      await until(() => step() === "owner");
      expect(lead()).toBe("Erased. Its old data is in ~/agentes.chat erased 2026-11-14.");
    }));

  test("having run here before: no owner step, and where it is used says where its data still is", () =>
    firstRun(
      "here",
      async ({ press, step, lead, counter }) => {
        await press("Run free on this Mac");
        await until(() => step() === "where");
        expect(lead()).toBe("It ran here before, and its data is still in ~/.agentes.");
        // Only this Mac, as it was: one step, so no count.
        expect(counter()).toBe("Local setup");
      },
      { here: { run: false } },
    ));

  test("an existing server keeps its access, address and usage without asking for the owner again", () =>
    firstRun(
      "here",
      async ({ press, el, step, submit, choices, foot }) => {
        await press("Run free on this Mac");
        await until(() => step() === "where");
        expect(el.querySelector(".dk-first__fields, #here-usage")).toBeNull();
        expect(document.activeElement).toBe(el.querySelector('[role="radio"][aria-checked="true"]'));
        expect(foot()).toEqual(["Back", "Choose access"]);
        await submit("dk-first-owner");
        await until(() => step() === "net");
        const url = (el.querySelector("#way-address-url") as HTMLInputElement).value;
        expect(url).toBe("https://agentes.example.com");
        expect(foot()).toEqual(["Back", "Start only on this Mac", "Start and turn on access"]);
        await press("Start and turn on access");
        expect(choices).toEqual([{ place: "everywhere", usage: false, way: { kind: "address", url } }]);
      },
      { here: { run: false, reach: true, way: "address", usage: false, hold: "start", pace: 10 } },
    ));

  test("a failed address change never claims the previous sharing was turned off", () =>
    firstRun(
      "here",
      async ({ press, submit, step, foot, title }) => {
        await press("Run free on this Mac");
        await until(() => step() === "where");
        await submit("dk-first-owner");
        await until(() => step() === "net");
        await press("Start and turn on access");
        await until(() => foot().includes("Try again"));
        expect(title()).toBe("agentes.chat already runs on this Mac");
        expect(foot()).toEqual(["Open agentes.chat", "Change the address", "Try again"]);
        await press("Change the address");
        await until(() => step() === "net");
        expect(foot()).toEqual(["Open agentes.chat", "Turn on access"]);
      },
      { here: { run: false, reach: true, way: "address", addr: "unreachable", pace: 10 } },
    ));

  test("a terminal install stays under terminal control, even after a status refresh", () =>
    firstRun(
      "first",
      async ({ el, press, foot, step, choices, host }) => {
        await press("Run free on this Mac");
        await until(() => step() === "stopped");
        expect(foot()).toEqual(["Back", "Check again"]);
        expect(el.textContent).toContain("agentes-server");
        const read = host.localServer;
        host.localServer = async () => ({ ...(await read()), serving: true });
        await press("Check again");
        await until(() => step() === "already");
        expect(foot()).toEqual(["Back", "Use local server"]);
        await press("Use local server");
        await until(() => host.layer.route === null);
        expect(host.list.current).toBe("http://127.0.0.1:4310");
        expect(choices).toEqual([]);
      },
      { realChecks: true, here: { installed: "terminal", serving: false } },
    ));

  test("a Docker install is checked again before use and a failed check stays on the card", () =>
    firstRun(
      "first",
      async ({ el, host, press, step, choices, lead }) => {
        const check = host.checkServer;
        host.checkServer = async () => ({ ...(await check("http://127.0.0.1:4310")), server: "http://127.0.0.1:3000" });
        await press("Run free on this Mac");
        await until(() => step() === "already");
        expect(lead()).toContain("Docker");
        host.checkServer = async () => {
          throw new Error("unavailable");
        };
        await press("Use local server");
        await until(() => el.querySelector('[role="alert"]'));
        expect(step()).toBe("already");
        expect(choices).toEqual([]);
      },
      { realChecks: true },
    ));

  test("running here already: one sentence, never its address, and Open agentes.chat", () =>
    firstRun("here", async ({ press, title, lead, button }) => {
      await press("Run free on this Mac");
      await until(() => title() === "agentes.chat already runs on this Mac");
      expect(lead()).toBe("This app runs it. Open it to sign in.");
      expect(button("Open agentes.chat")).toBeTruthy();
    }));
});
