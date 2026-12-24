import { afterEach, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type SocketFactory } from "@agenteschat/client";
import { LOCALE_CODES } from "@agenteschat/i18n/locale";
import { createBrowserHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { AppProviders } from "@/app/providers";
import { setNavigateAway } from "@/lib/navigate";
import { routeTree } from "@/routeTree.gen";
import { closeAiSelect, openAiSelect } from "./ai-picker";
import { createFakeApi, FAKE_VIEW_SESSION, type FakeState, seedState } from "./fake-api";
import { fakeSockets } from "./fake-socket";
import { afterSealing, makeServices, renderApp, screen, settle, showIn } from "./render";
import {
  CONNECT_AI,
  CONNECT_LINEAR,
  SECRET_FOR_REQUEST,
  SECRET_FOR_VAULT,
  screenOf,
  TASK,
  VIEW_COMPUTER,
  VIEW_TOKEN,
  viewOf,
  viewState,
} from "./view-fixtures";

/** A person's socket to the screen, as the page opens it: its address and the subprotocols it named. */
class ScreenSocket {
  binaryType = "blob";
  readyState = 1;
  sent: unknown[] = [];
  private listeners = new Map<string, ((e: unknown) => void)[]>();
  constructor(
    readonly url: string,
    readonly protocols: string[] | undefined,
  ) {}
  addEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {}
}

/** noVNC as the screen drives it: a canvas of the desktop's size, the keys it was sent, and `emit` to play its events. */
class FakeRfb {
  static all: FakeRfb[] = [];
  viewOnly = false;
  keys: string[] = [];
  readonly canvas = document.createElement("canvas");
  private listeners = new Map<string, ((e: Event) => void)[]>();
  constructor(readonly el: HTMLElement) {
    FakeRfb.all.push(this);
    this.canvas.width = 1280;
    this.canvas.height = 900;
    this.canvas.addEventListener("keydown", (e) => this.keys.push(`typed ${(e as KeyboardEvent).key}`));
    el.appendChild(this.canvas);
  }
  addEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn(new CustomEvent(type));
  }
  sendKey(_keysym: number, code: string | null) {
    this.keys.push(`key ${code}`);
  }
  clipboardPasteFrom() {}
  disconnect() {
    this.canvas.remove();
  }
}
mock.module("@novnc/novnc", () => ({ default: FakeRfb }));

afterEach(() => {
  cleanup();
  FakeRfb.all = [];
  window.sessionStorage.clear();
  window.location.hash = "";
});

const calls = (state: FakeState, method: string) => state.calls.filter((c) => c.method === method).map((c) => c.args);

/**
 * The page as the chat app's browser opens it: signed out, the link's token after the `#`, at `path` (an older link's
 * `/v` by default, which goes on to its kind's path).
 */
async function open(
  view: FakeState["view"],
  options: { token?: string | null; search?: string; hash?: string; path?: string } = {},
) {
  const state = seedState({ me: null, ...(view ? { view } : {}) });
  const token = options.token === undefined ? VIEW_TOKEN : options.token;
  window.location.hash = options.hash ?? (token ? `#t=${token}` : "");
  const screens: ScreenSocket[] = [];
  const realtime = fakeSockets();
  const createSocket: SocketFactory = (url, protocols) => {
    if (!url.includes("/api/desktop")) return realtime.factory(url);
    const socket = new ScreenSocket(url, protocols);
    screens.push(socket);
    return socket as unknown as ReturnType<SocketFactory>;
  };
  const app = await renderApp(`${options.path ?? "/v"}${options.search ?? ""}${window.location.hash}`, {
    api: createFakeApi(state),
    createSocket,
    strict: true,
  });
  await settle(8);
  return { state, app, screens };
}

const text = () => document.body.textContent ?? "";
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};

test("an older /v link goes on to its kind's path, the token stays after the #, and the session is kept in the tab alone", async () => {
  const { state, app } = await open(
    viewState("board", { view: viewOf("board", { locale: "pt-BR", title: "Tarefas" }) }),
  );
  // Strict mode mounts twice, and the page moves to its path: the link still opens once.
  expect(calls(state, "views.open")).toHaveLength(1);
  expect(app.router.state.location.pathname).toBe("/v/board");
  expect(app.router.state.location.hash).toBe(`t=${VIEW_TOKEN}`);
  expect(window.location.hash).toBe(`#t=${VIEW_TOKEN}`);
  expect(window.sessionStorage.getItem("agentes.view")).toBe(`${FAKE_VIEW_SESSION}.${VIEW_TOKEN}`);
  expect(document.cookie).toBe("");
  // The slim bar: the view's name, the workspace's, and when it closes. Nothing leads anywhere else.
  expect(screen().getByRole("heading", { level: 1, name: "Tarefas" })).toBeTruthy();
  expect(text()).toContain("Acme");
  expect(text()).toMatch(/Funciona até hoje \d{1,2}:\d{2}/);
  expect(document.querySelector("nav, .sidebar, .shell")).toBeNull();
  expect([...document.querySelectorAll("a")].every((a) => a.getAttribute("href")?.startsWith("/v/board"))).toBe(true);
});

test("a link opened as a browser opens it trades its token, whatever render React throws away", async () => {
  // As a browser runs the app: React's own scheduler instead of act's, and the router on the window's history, which
  // hears the address change when the token leaves it and starts an update that can throw the page's first render away.
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = false;
  const state = seedState({ me: null, view: viewState("board") });
  const api = createFakeApi(state);
  const services = makeServices(api);
  window.history.replaceState(null, "", `/v/board#t=${VIEW_TOKEN}`);
  const router = createRouter({
    routeTree,
    history: createBrowserHistory(),
    context: { queryClient: services.queryClient, api },
  });
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  try {
    root.render(
      <AppProviders services={services}>
        <RouterProvider router={router} />
      </AppProviders>,
    );
    await waitFor(() => expect(screen().getByRole("heading", { level: 1, name: "Tasks" })).toBeTruthy());
  } finally {
    root.unmount();
    el.remove();
    router.history.destroy();
    env.IS_REACT_ACT_ENVIRONMENT = true;
  }
  expect(calls(state, "views.open")).toHaveLength(1);
  expect(window.location.pathname).toBe("/v/board");
  expect(window.location.hash).toBe(`#t=${VIEW_TOKEN}`);
});

test("a reload goes on with the tab's session, and the same address in another tab or phone opens it again", async () => {
  const view = viewState("connect_ai");
  const first = await open(view, { path: "/v/connect-ai" });
  expect(calls(first.state, "views.open")).toHaveLength(1);
  cleanup();
  // A reload: the address still holds the token, and the tab its session.
  const reloaded = await open(view, { path: "/v/connect-ai" });
  expect(calls(reloaded.state, "views.open")).toEqual([]);
  expect(screen().getByRole("heading", { level: 1, name: "Connect an AI" })).toBeTruthy();
  cleanup();
  // Another tab (or the address sent to a computer): no session of its own, so the link opens again.
  window.sessionStorage.clear();
  const other = await open(view, { path: "/v/connect-ai" });
  expect(calls(other.state, "views.open")).toHaveLength(1);
  expect(screen().getByRole("heading", { level: 1, name: "Connect an AI" })).toBeTruthy();
  expect(text()).not.toContain("already");
});

test("a busy server leaves the token in the address, so a reload still opens the link", async () => {
  const busy = await open(viewState("board", { openFails: new ApiError(503, "unavailable", "") }));
  expect(calls(busy.state, "views.open")).toHaveLength(1);
  expect(screen().queryByRole("heading", { name: "This link ran out" })).toBeNull();
  expect(window.location.hash).toBe(`#t=${VIEW_TOKEN}`);
  cleanup();
  const { state } = await open(viewState("board"));
  expect(calls(state, "views.open")).toHaveLength(1);
  expect(screen().getByRole("heading", { level: 1, name: "Tasks" })).toBeTruthy();
});

test("the board shows each column with its tasks, and a card opens its task", async () => {
  const { state } = await open(viewState("board", { view: viewOf("board", { locale: "pt-BR", title: "Tarefas" }) }));
  const columns = [...document.querySelectorAll(".sv-col")].map((c) => c.getAttribute("aria-label"));
  expect(columns).toEqual(["A fazer", "Em andamento", "Waiting on the client", "Feito"]);
  const card = screen().getByText("Fix the sign-in on Safari").closest("a");
  // The token goes along: the task's address opens again on a reload.
  expect(card?.getAttribute("href")).toBe(`/v/board?task=${TASK.id}#t=${VIEW_TOKEN}`);
  await click(card as Element);
  expect(calls(state, "views.task")).toEqual([[TASK.id]]);
  expect(screen().getByRole("heading", { level: 2, name: "Fix the sign-in on Safari" })).toBeTruthy();
  for (const said of [
    "Em andamento",
    "#131",
    "Sign-in works on Safari 17",
    "The cookie is dropped by Safari's tracking prevention.",
    "safari-console.png",
    "It goes out with the next deploy.",
  ]) {
    expect(text()).toContain(said);
  }
  // Read only: nothing to press but the way back.
  expect(document.querySelectorAll("button, input, textarea")).toHaveLength(0);
  await click(screen().getByRole("link", { name: "Todas as tarefas" }));
  expect(document.querySelectorAll(".sv-col").length).toBeGreaterThan(0);
});

test("a task's own page shows that task, with no way to a board", async () => {
  await open(viewState("task", { view: viewOf("task", { locale: "pt-BR" }) }));
  // Named once, by the bar.
  expect(screen().getByRole("heading", { level: 1, name: "#131 Fix the sign-in on Safari" })).toBeTruthy();
  expect(screen().queryByRole("heading", { level: 2 })).toBeNull();
  expect(text()).toContain("Sign-in works on Safari 17");
  expect(screen().queryByRole("link", { name: "Todas as tarefas" })).toBeNull();
  // A comment in the activity is someone's words: who and when on their line, the words under them, never run into
  // the name.
  const comment = screen()
    .getByText(/The cookie is dropped by Safari/)
    .closest("li");
  expect(comment?.classList.contains("sv-said")).toBe(true);
  expect(comment?.querySelector(".sv-said__by")?.textContent).not.toContain("cookie");
});

test("no link, a link that ran out and one already used for what it is for each end on a page that says what next", async () => {
  await open(undefined, { token: null });
  expect(screen().getByRole("heading", { name: "Este link expirou" })).toBeTruthy();
  cleanup();
  await open(undefined);
  expect(screen().getByRole("heading", { name: "Este link expirou" })).toBeTruthy();
  // The way on is in the chat: the page says where a new link comes from.
  expect(document.querySelector(".auth__lead")?.textContent).toBe("Peça um link novo na conversa.");
  cleanup();
  await open(viewState("connect_ai", { done: true }), { path: "/v/connect-ai" });
  expect(screen().getByRole("heading", { name: "Isso já foi feito por aqui" })).toBeTruthy();
  expect(document.querySelector(".auth__lead")?.textContent).toBe("Você já pode voltar para a conversa.");
});

test("a reload in the same tab, or the same link tapped there again, goes on with its session", async () => {
  const view = viewState("board");
  const first = await open(view);
  expect(calls(first.state, "views.open")).toHaveLength(1);
  cleanup();
  // An address with no token (a return that used the fragment): the tab's session reads the page.
  const again = await open(view, { token: null });
  expect(calls(again.state, "views.open")).toEqual([]);
  expect(screen().getByRole("heading", { level: 1, name: "Tasks" })).toBeTruthy();
  cleanup();
  const tapped = await open(view);
  expect(calls(tapped.state, "views.open")).toEqual([]);
  expect(screen().getByRole("heading", { level: 1, name: "Tasks" })).toBeTruthy();
});

test("a link tapped again whose tab's session fails to load says so, and tries again", async () => {
  const view = viewState("screen", { view: viewOf("screen", { locale: "pt-BR" }) });
  await open(view);
  cleanup();
  const tapped = await open({ ...view, meFails: new TypeError("Failed to fetch") });
  expect(calls(tapped.state, "views.open")).toEqual([]);
  expect(screen().getByRole("heading", { name: "Esta página não carregou" })).toBeTruthy();
  expect(screen().getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
});

test("a link tapped again whose tab's session ended, as one pushed out by newer opens, opens a new one", async () => {
  const view = viewState("board");
  await open(view);
  cleanup();
  const tapped = await open({ ...view, meFails: new ApiError(404, "view.gone", "") });
  expect(calls(tapped.state, "views.open")).toHaveLength(1);
  expect(screen().getByRole("heading", { level: 1, name: "Tasks" })).toBeTruthy();
});

/** What main.tsx does when a saved snapshot finds no session behind it: a 401 through the app's own handler. */
const oldSessionEnds = async (app: Awaited<ReturnType<typeof open>>["app"]) => {
  await act(async () => {
    await app.services.queryClient
      .fetchQuery({
        queryKey: ["me-of-before"],
        queryFn: () => Promise.reject(new ApiError(401, "unauthorized", "Sign in to continue")),
        retry: false,
      })
      .catch(() => {});
  });
  await settle(6);
};

test("an old session of this browser ending never leads the page to the sign-in", async () => {
  const { app } = await open(viewState("board", { view: viewOf("board", { locale: "pt-BR", title: "Tarefas" }) }));
  await oldSessionEnds(app);
  expect(app.router.state.location.pathname).toBe("/v/board");
  expect(text()).not.toContain("Sua sessão terminou");
  expect(screen().getByRole("heading", { level: 1, name: "Tarefas" })).toBeTruthy();
  expect(app.services.queryClient.getQueryCache().find({ queryKey: ["me-of-before"] })).toBeUndefined();
  cleanup();
  window.sessionStorage.clear();
  // A link that ran out: its own plain page.
  const gone = await open(undefined);
  await oldSessionEnds(gone.app);
  expect(gone.app.router.state.location.pathname).toBe("/v");
  expect(screen().getByRole("heading", { name: "Este link expirou" })).toBeTruthy();
  expect(text()).not.toContain("Sua sessão terminou");
});

test("another link tapped in a tab that holds a page opens that link's own page", async () => {
  await open(viewState("board"));
  cleanup();
  const other = "view-token-111111111111111111";
  const { state, app } = await open({ ...viewState("task"), token: other }, { token: other });
  expect(calls(state, "views.open")).toHaveLength(1);
  expect(app.router.state.location.pathname).toBe("/v/task");
  expect(screen().getByRole("heading", { level: 1, name: "#131 Fix the sign-in on Safari" })).toBeTruthy();
});

test("a page whose link another page of it already used says so, not that it closed", async () => {
  const { state, app } = await open(viewState("connect_ai", { view: viewOf("connect_ai", { locale: "pt-BR" }) }), {
    path: "/v/connect-ai",
  });
  // Done on another phone: this page's session ended with it.
  if (state.view) Object.assign(state.view, { ended: true, done: true });
  await act(async () => {
    await app.services.queryClient.refetchQueries({ queryKey: ["surface-view", "data"] });
  });
  await settle(8);
  expect(screen().getByRole("heading", { name: "Isso já foi feito por aqui" })).toBeTruthy();
});

test("a page whose person lost what it shows says it closed", async () => {
  const { state, app } = await open(
    viewState("board", { view: viewOf("board", { locale: "pt-BR", title: "Tarefas" }) }),
  );
  if (state.view) state.view.ended = true;
  await act(async () => {
    await app.services.queryClient.refetchQueries({ queryKey: ["surface-view", "data"] });
  });
  await settle(6);
  expect(screen().getByRole("heading", { name: "Esta página fechou" })).toBeTruthy();
  expect(document.querySelector(".sv-col")).toBeNull();
});

test("an agent's screen is watched with the page's secret, and Take control swaps in the trackpad", async () => {
  const { state, screens } = await open(viewState("screen", { view: viewOf("screen", { locale: "pt-BR" }) }));
  const [socket] = screens;
  expect(socket?.url).toContain("/api/desktop?");
  expect(socket?.url).toContain("mode=watch");
  expect(socket?.url).not.toContain(FAKE_VIEW_SESSION);
  expect(socket?.protocols).toEqual(["agentes.view", FAKE_VIEW_SESSION]);
  expect(FakeRfb.all.at(-1)?.viewOnly).toBe(true);
  // Watching: no pad, no keys.
  expect(screen().queryByRole("application")).toBeNull();
  await act(async () => FakeRfb.all.at(-1)?.emit("connect"));
  await settle(4);

  await click(screen().getByRole("button", { name: "Assumir o controle" }));
  expect(calls(state, "views.takeover")).toHaveLength(1);
  expect(screens.at(-1)?.url).toContain("mode=control");
  const rfb = FakeRfb.all.at(-1) as FakeRfb;
  expect(rfb.viewOnly).toBe(false);
  await act(async () => rfb.emit("connect"));
  await settle(4);

  const pad = screen().getByRole("application", { name: "Trackpad" });
  expect(text()).toContain("Arraste para mover. Toque para clicar. Segure para arrastar. Dois dedos para rolar.");
  // A tap on the pad is a click where the cursor is: RFB's pointer message, button down then up.
  const before = screens.at(-1)?.sent.length ?? 0;
  await act(async () => {
    fireEvent.pointerDown(pad, { pointerId: 1, clientX: 40, clientY: 40 });
    fireEvent.pointerUp(pad, { pointerId: 1, clientX: 40, clientY: 40 });
  });
  const sent = (screens.at(-1)?.sent.slice(before) ?? []).map((m) => [...(m as Uint8Array)].slice(0, 2));
  expect(sent).toEqual([
    [5, 1],
    [5, 0],
  ]);

  await click(screen().getByRole("button", { name: "Esc" }));
  await click(screen().getByRole("button", { name: "Seta para a esquerda" }));
  const field = screen().getByLabelText("Digitar no computador da Ada") as HTMLInputElement;
  await act(async () => fireEvent.change(field, { target: { value: "oi" } }));
  await act(async () => fireEvent.submit(field.closest("form") as HTMLFormElement));
  await settle(2);
  expect(field.value).toBe("");
  expect(rfb.keys).toEqual(["key Escape", "key ArrowLeft", "typed o", "typed i"]);

  await click(screen().getByRole("button", { name: "Devolver" }));
  expect(calls(state, "views.done")).toHaveLength(1);
  expect(screen().queryByRole("application")).toBeNull();
});

test("control the person holds from the app is only watched here until they take it on the page", async () => {
  const { state, screens } = await open(
    viewState("screen", {
      view: viewOf("screen", { locale: "pt-BR" }),
      screen: screenOf({
        controllerUserId: "u-walter",
        handoff: { screen: "desktop", status: "active", controllerUserId: "u-walter" } as never,
      }),
    }),
  );
  expect(screens.every((s) => s.url.includes("mode=watch"))).toBe(true);
  expect(screen().queryByRole("application")).toBeNull();
  await act(async () => FakeRfb.all.at(-1)?.emit("connect"));
  await settle(4);
  await click(screen().getByRole("button", { name: "Assumir o controle" }));
  expect(calls(state, "views.takeover")).toHaveLength(1);
  expect(screens.at(-1)?.url).toContain("mode=control");
});

test("a screen someone else controls stays hidden, with no way to take it", async () => {
  await open(
    viewState("screen", {
      view: viewOf("screen", { locale: "pt-BR" }),
      screen: screenOf({ controllerUserId: "u-joao" }),
    }),
  );
  expect(text()).toContain("Por privacidade");
  expect(screen().queryByRole("button", { name: "Assumir o controle" })).toBeNull();
});

test("the page's own words exist in each of the 14 languages", async () => {
  const { app } = await open(undefined, { token: null });
  expect(LOCALE_CODES).toHaveLength(14);
  const seen = new Set<string>();
  for (const code of LOCALE_CODES) {
    await showIn(app.services, code);
    const title = screen().getByRole("heading", { level: 1 }).textContent ?? "";
    expect([code, title.includes("surface.view")]).toEqual([code, false]);
    seen.add(title);
  }
  expect(seen.size).toBe(14);
});

test("a plan's page: one button mints the billing link on the click and leaves for it", async () => {
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  const { state } = await open(viewState("plan"));
  expect(screen().getByRole("heading", { level: 1, name: "Plan for Acme" })).toBeTruthy();
  // The title names the plan: the line under it only says how paying goes.
  expect(text()).toContain("You pay on our billing page, then come back here.");
  expect(text()).not.toContain("Choose a plan for Acme");
  // Nothing is minted before the click: a link opens once and lasts minutes.
  expect(calls(state, "views.billingLink")).toEqual([]);
  await click(screen().getByRole("button", { name: "Choose a plan" }));
  expect(calls(state, "views.billingLink")).toHaveLength(1);
  expect(left.map((url) => new URL(url).origin)).toEqual(["https://billing.example.com"]);
});

test("back from paying, the page waits for the plan to start, then leads back to the chat", async () => {
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  const view = viewState("plan");
  await open(view);
  cleanup();
  // The billing service sends the person back to `/v?paid=1`: the tab's session goes on, on the plan's own path.
  const { state, app } = await open(view, { token: null, search: "?paid=1" });
  expect(app.router.state.location.pathname).toBe("/v/plan");
  expect(app.router.state.location.search).toMatchObject({ paid: true });
  expect(app.router.state.location.hash).toBe(`t=${VIEW_TOKEN}`);
  expect(screen().getByRole("heading", { level: 1, name: "Payment received" })).toBeTruthy();
  expect(text()).toContain("Starting Acme");
  // While it starts, the chat stays a way on.
  expect(screen().getByRole("button", { name: "Back to Example Chat" })).toBeTruthy();
  if (state.view?.plan) state.view.plan = { ...state.view.plan, held: false };
  await act(async () => {
    await app.services.queryClient.refetchQueries({ queryKey: ["surface-view", "data"] });
  });
  await settle(6);
  expect(text()).toContain("Acme is ready. I'll answer you in Example Chat.");
  await click(screen().getByRole("button", { name: "Back to Example Chat" }));
  expect(left).toEqual(["https://chat.example.com/open?text="]);
});

test("back from paying in a tab that lost its page: the payment still reads as received, in the app's language", async () => {
  await open(undefined, { token: null, search: "?paid=1" });
  expect(
    screen().getByRole("heading", { level: 1, name: "Pagamento recebido. Você já pode voltar para a conversa." }),
  ).toBeTruthy();
});

/** A real P-256 key, as an agent's computer makes for its request, so the page's seal is the real one. */
async function computerKey() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return btoa(String.fromCharCode(...raw));
}

const typeIn = async (el: Element, value: string) => {
  await act(async () => fireEvent.change(el, { target: { value } }));
  await settle(2);
};

test("a secret's page for the Vault: one password field, saved once, cleared, then the way back to the chat", async () => {
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  const { state } = await open(viewState("secret"));
  expect(screen().getByRole("heading", { level: 1, name: "Type OpenAI key privately" })).toBeTruthy();
  expect(text()).not.toContain("never through the chat");
  expect(text()).toContain("Used by Ada and Atlas");
  // Whose Vault: the workspace by name.
  expect(text()).toContain("Acme");
  // A key: a password field the phone never offers to keep, and the team switch for someone who may.
  const field = document.querySelector("input[type=password]") as HTMLInputElement;
  expect(field.getAttribute("autocomplete")).toBe("off");
  expect(screen().getByRole("radio", { name: "My team" })).toBeTruthy();
  await click(screen().getByRole("button", { name: "Save" }));
  expect(calls(state, "views.saveSecret")).toEqual([]);
  expect(text()).toContain("Type the value");
  await typeIn(field, "sk-test-FAKE-0000");
  await click(screen().getByRole("button", { name: "Save" }));
  expect(calls(state, "views.saveSecret")).toEqual([[{ value: "<typed>", scope: "personal" }]]);
  expect(screen().getByRole("heading", { level: 1, name: "Saved in the Vault" })).toBeTruthy();
  expect(document.querySelector("input")).toBeNull();
  expect(text()).not.toContain("sk-test-FAKE-0000");
  await click(screen().getByRole("button", { name: "Back to Example Chat" }));
  expect(left).toEqual(["https://chat.example.com/open?text="]);
});

test("a secret's page for an agent's request: sealed to its computer, kept in the Vault by default, or declined", async () => {
  const request = {
    ...SECRET_FOR_REQUEST,
    request: {
      ...(SECRET_FOR_REQUEST.request as NonNullable<typeof SECRET_FOR_REQUEST.request>),
      publicKey: await computerKey(),
    },
  };
  const view = viewState("secret", { view: viewOf("secret", { title: "Type Acme admin privately" }), secret: request });
  const { state } = await open({ ...view, vaultFails: true });
  expect(text()).not.toContain("never through the chat");
  // As the app's card: the agent's own words, the workspace, and the site it will be typed on.
  expect(text()).toContain("Sign in to export the report");
  expect(text()).toContain("Acme · acme.example.com");
  const field = document.querySelector("input[type=password]") as HTMLInputElement;
  // A site's password: the phone's password manager may fill it.
  expect(field.getAttribute("autocomplete")).toBe("current-password");
  expect(screen().queryByRole("radio")).toBeNull();
  expect(
    (screen().getByRole("checkbox", { name: "Also save in the Vault" }) as HTMLElement).getAttribute("aria-checked"),
  ).toBe("true");
  await typeIn(field, "acme-Password-77");
  await click(screen().getByRole("button", { name: "Send" }));
  await afterSealing(() => expect(screen().getByRole("heading", { level: 1, name: "Sent to Ada" })).toBeTruthy());
  expect(calls(state, "views.answerSecret")).toEqual([[{ keep: true }]]);
  // The agent has it, but the Vault didn't keep it: the page says so.
  expect(text()).toContain("It wasn't saved in the Vault.");

  cleanup();
  window.sessionStorage.clear();
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  // A new link to the same request: the first page ended with its answer.
  const again = await open({ ...view, done: false, ended: false });
  await click(screen().getByRole("button", { name: "Not now" }));
  expect(calls(again.state, "views.declineSecret")).toHaveLength(1);
  expect(left).toEqual(["https://chat.example.com/open?text="]);
});

test("a page that replaces a saved value says so instead of who may use it, until another username is typed", async () => {
  const draft = {
    ...(SECRET_FOR_VAULT.draft as NonNullable<typeof SECRET_FOR_VAULT.draft>),
    kind: "login" as const,
    website: "https://acme.example.com",
    username: "ada@example.com",
    keyName: null,
    replaces: { personal: true, team: false },
  };
  await open(viewState("secret", { secret: { ...SECRET_FOR_VAULT, draft } }));
  expect(text()).toContain("This replaces the one already in the Vault. Who can use it stays the same.");
  expect(text()).not.toContain("Used by");
  await typeIn(screen().getByRole("textbox", { name: "Username" }) as HTMLInputElement, "other@example.com");
  expect(text()).not.toContain("This replaces");
  expect(text()).toContain("Used by Ada and Atlas");
});

test("switching to the team's says it replaces the team's saved value, and switching back says who may use it", async () => {
  const draft = {
    ...(SECRET_FOR_VAULT.draft as NonNullable<typeof SECRET_FOR_VAULT.draft>),
    replaces: { personal: false, team: true },
  };
  await open(viewState("secret", { secret: { ...SECRET_FOR_VAULT, draft } }));
  expect(text()).not.toContain("This replaces");
  await click(screen().getByRole("radio", { name: "My team" }));
  expect(text()).toContain("This replaces the one already in the Vault. Who can use it stays the same.");
  expect(text()).not.toContain("Used by");
  await click(screen().getByRole("radio", { name: "Only me" }));
  expect(text()).not.toContain("This replaces");
  expect(text()).toContain("Used by Ada and Atlas");
});

test("the Vault's page offers no team switch to someone who can't manage credentials", async () => {
  const draft = { ...(SECRET_FOR_VAULT.draft as NonNullable<typeof SECRET_FOR_VAULT.draft>), canTeam: false };
  await open(viewState("secret", { secret: { ...SECRET_FOR_VAULT, draft } }));
  expect(screen().queryByRole("radio")).toBeNull();
});

const BACK = { surface: "Example Chat", backUrl: "https://chat.example.com/open?text=" };

/** A sign-in's tab, as the provider's page opens: stubbed, so nothing leaves the test. */
async function withTab(run: () => Promise<void>) {
  const tab = { closed: false, opener: {}, location: { href: "", replace() {} }, close() {} };
  const realOpen = window.open;
  window.open = (() => tab) as unknown as typeof window.open;
  try {
    await run();
  } finally {
    window.open = realOpen;
  }
}

const connectAiPage = (over: Partial<typeof CONNECT_AI> = {}) =>
  open(viewState("connect_ai", { connectAi: { ...CONNECT_AI, ...BACK, ...over } }), { path: "/v/connect-ai" });

test("a connect_ai page is the app's own Connect an AI: every plan the app offers, and every key with another endpoint", async () => {
  await connectAiPage();
  expect(screen().getByRole("heading", { level: 1, name: "Connect an AI" })).toBeTruthy();
  expect(text()).not.toContain("will think with it");
  expect(screen().getByRole("radio", { name: "With a plan" })).toBeTruthy();
  const plans = (await openAiSelect(document.body, "Plan" as "Plano")).map((o) => o.textContent);
  for (const plan of ["Claude", "ChatGPT", "Gemini", "Grok", "Cursor", "Devin", "GLM Coding"]) {
    expect(plans.some((p) => p?.startsWith(plan))).toBe(true);
  }
  // By what people call it: its maker, what it is sold as.
  const search = screen().getByRole("combobox", { name: "Search providers" });
  for (const [typed, plan] of [
    ["openai", "ChatGPT"],
    ["supergrok", "Grok"],
    ["glm", "GLM Coding"],
  ] as const) {
    await act(async () => fireEvent.change(search, { target: { value: typed } }));
    await settle(2);
    expect(
      screen()
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([plan]);
  }
  await closeAiSelect();
  await click(screen().getByRole("radio", { name: "With an API key" }));
  const makers = (await openAiSelect(document.body, "Provider" as "Provedor")).map((o) => o.textContent ?? "");
  expect(makers).toContain("OpenAI");
  expect(makers).toContain("OpenRouter");
  expect(makers.some((m) => m.startsWith("Other provider"))).toBe(true);
  await closeAiSelect();
});

test("a connect_ai page saves another provider's endpoint through the app's own form, on the page's session", async () => {
  const { state } = await connectAiPage({ agents: ["Ada"] });
  await click(screen().getByRole("radio", { name: "With an API key" }));
  const makers = await openAiSelect(document.body, "Provider" as "Provedor");
  await click(makers.find((m) => m.textContent?.startsWith("Other provider")) as Element);
  await typeIn(screen().getByLabelText("Name"), "Gateway Norte");
  await typeIn(screen().getByLabelText("Address"), "https://gw.example.com/v1");
  await typeIn(document.querySelector("input[type=password]") as Element, "gw-FAKE-key-0000");
  await click(screen().getByRole("button", { name: "Fetch models" }));
  expect(calls(state, "views.endpointModels")).toEqual([
    [{ style: "openai", baseURL: "https://gw.example.com/v1", apiKey: "<typed>" }],
  ]);
  await click(screen().getByRole("checkbox", { name: "llama-3-70b" }));
  await click(screen().getByRole("button", { name: "Save and test" }));
  expect(calls(state, "views.saveKey")).toEqual([[{ provider: "custom", apiKey: "<typed>", label: "Gateway Norte" }]]);
  expect(text()).toContain("llama-3-70b · Works, with tools");
  expect(text()).not.toContain("gw-FAKE-key");
  await click(screen().getByRole("button", { name: "Done" }));
  expect(screen().getByRole("heading", { level: 1, name: "AI connected" })).toBeTruthy();
});

test("a connect_ai page's endpoint none of whose models passed a test stays open: its form again, filled in, to fix", async () => {
  const { state } = await connectAiPage({ agents: ["Ada"] });
  await click(screen().getByRole("radio", { name: "With an API key" }));
  const makers = await openAiSelect(document.body, "Provider" as "Provedor");
  await click(makers.find((m) => m.textContent?.startsWith("Other provider")) as Element);
  await typeIn(screen().getByLabelText("Name"), "Gateway Sul");
  await typeIn(screen().getByLabelText("Address"), "https://down.example.com/v1");
  await typeIn(document.querySelector("input[type=password]") as Element, "gw-FAKE-key-0000");
  await click(screen().getByRole("button", { name: "Fetch models" }));
  await click(screen().getByRole("checkbox", { name: "broken-1" }));
  await click(screen().getByRole("button", { name: "Save and test" }));
  await click(screen().getByRole("button", { name: "Done" }));
  expect(screen().queryByRole("heading", { level: 1, name: "AI connected" })).toBeNull();
  expect(text()).toContain("None of Gateway Sul's models has passed a test yet.");
  expect((screen().getByLabelText("Address") as HTMLInputElement).value).toBe("https://down.example.com/v1");
  // Fixed there and saved again: now it connects.
  await typeIn(screen().getByLabelText("Address"), "https://gw.example.com/v1");
  await typeIn(document.querySelector("input[type=password]") as Element, "gw-FAKE-key-0000");
  await click(screen().getByRole("button", { name: "Fetch models" }));
  await click(screen().getByRole("checkbox", { name: "llama-3-70b" }));
  await click(screen().getByRole("button", { name: "Save and test" }));
  await click(screen().getByRole("button", { name: "Done" }));
  expect(calls(state, "views.saveKey")).toHaveLength(2);
  expect(screen().getByRole("heading", { level: 1, name: "AI connected" })).toBeTruthy();
});

/** One of the person's own plan accounts, signed in and free, as the agent's "Quem pensa" lists it. */
const OWN_ACCOUNT = {
  id: "00000000-0000-4000-8000-0000000000a1",
  kind: "claude_code" as const,
  label: "Work Claude",
  named: true,
  email: "ana@example.com",
  plan: "max",
  status: "active" as const,
  ownerId: "user-ana",
  ownerName: "Ana Example",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
};
const OWN_KEY = {
  id: "00000000-0000-4000-8000-0000000000b1",
  provider: "openai",
  label: "Team OpenAI",
  keyHint: "9f2c",
  createdAt: "2026-11-01T10:00:00.000Z",
  revokedAt: null,
};

test("a connect_ai page offers what the person already has first, and one tap uses it", async () => {
  const have = { accounts: [OWN_ACCOUNT], account: null, canUseOthersPlans: false, keys: [OWN_KEY], ownerId: null };
  const { state } = await connectAiPage({ agents: ["Ada"], have });
  expect(text()).toContain("Already connected");
  expect(text()).toContain("Team OpenAI");
  await click(screen().getByRole("button", { name: /Work Claude/ }));
  expect(calls(state, "views.pickHave")).toEqual([[{ account: OWN_ACCOUNT.id }]]);
  expect(screen().getByRole("heading", { level: 1, name: "AI connected" })).toBeTruthy();
});

test("a connect_ai page says once why a plan's rows are off on its computer", async () => {
  const have = { accounts: [OWN_ACCOUNT], account: null, canUseOthersPlans: false, keys: [], ownerId: null };
  const computer = {
    ...VIEW_COMPUTER,
    brains: { ...VIEW_COMPUTER.brains, claude_code: false },
    off: { claude_code: "tool_off" as const },
  };
  // ChatGPT's panel open: the line under the rows is Claude's, which only the rows show.
  await connectAiPage({ what: "chatgpt", agents: ["Ada"], have, computer });
  expect(text()).toContain("Work Claude");
  expect(text()).toMatch(/Claude Code[^.]*Acme's computer/);
});

const OTHERS_NOTE = "Plans that serve the whole workspace show whose they are.";
/** Walt's plan, which Ana may give the agent as she may use other people's plans; `ownerId`: the agent's owner. */
const waltsPlan = (ownerId: string) => ({
  accounts: [{ ...OWN_ACCOUNT, id: "00000000-0000-4000-8000-0000000000a2", mine: false, ownerId: "user-walt" }],
  account: null,
  canUseOthersPlans: true,
  keys: [],
  ownerId,
});

test("a connect_ai page notes someone else's plan under the rows", async () => {
  await connectAiPage({ agents: ["Ada"], have: waltsPlan("user-ana") });
  expect(text()).toContain("Work Claude");
  expect(text()).toContain(OTHERS_NOTE);
});

test("a connect_ai page leaves the note out for the agent's owner's own plan", async () => {
  await connectAiPage({ agents: ["Ada"], have: waltsPlan("user-walt") });
  expect(text()).toContain("Work Claude");
  expect(text()).not.toContain(OTHERS_NOTE);
});

test("a connect_ai page uses a workspace key the person already has", async () => {
  const have = { accounts: [], account: null, canUseOthersPlans: false, keys: [OWN_KEY], ownerId: null };
  const { state } = await connectAiPage({ agents: ["Ada"], have });
  await click(screen().getByRole("button", { name: /Team OpenAI/ }));
  expect(calls(state, "views.pickHave")).toEqual([[{ credentialId: OWN_KEY.id }]]);
});

test("a connect_ai page: a key is checked on its save, never shown, then the way back to the chat", async () => {
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  const { state } = await connectAiPage({ what: "api_key", provider: "openai", agents: ["Ada"] });
  expect(text()).not.toContain("will think with it");
  // Offered as a key, so the key leads, its maker picked.
  const field = document.querySelector("input[type=password]") as HTMLInputElement;
  expect(field.getAttribute("autocomplete")).toBe("off");
  expect(screen().queryByRole("button", { name: "Save key" })).toBeNull();
  await typeIn(field, "sk-test-FAKE-0000000000000000000000000000");
  await click(screen().getByRole("button", { name: "Save key" }));
  expect(calls(state, "views.saveKey")).toEqual([[{ provider: "openai", apiKey: "<typed>" }]]);
  expect(screen().getByRole("heading", { level: 1, name: "AI connected" })).toBeTruthy();
  expect(text()).not.toContain("sk-test-FAKE");
  await click(screen().getByRole("button", { name: "Back to Example Chat" }));
  expect(left).toEqual(["https://chat.example.com/open?text="]);
});

test("a connect_ai page signs in to ChatGPT through the app's steps, and closes once the computer is signed in", async () => {
  const { state, app } = await connectAiPage({ what: "chatgpt", canKey: false, agents: [] });
  // The app's own steps: ChatGPT's setting first, then its sign-in on the workspace's computer.
  expect(text()).toContain("Acme's computer");
  await withTab(() => click(screen().getByRole("button", { name: "Sign in with ChatGPT" })));
  expect(calls(state, "views.beginSignIn")).toEqual([[{ kind: "codex" }]]);
  expect(text()).toContain("ABCD-1234");
  await act(async () => {
    await app.services.queryClient.refetchQueries({ type: "active" });
  });
  await settle(8);
  expect(screen().getByRole("heading", { level: 1, name: "AI connected" })).toBeTruthy();
});

test("a connect_ai page whose sign-in ends with the page, as another phone connected, says it was done", async () => {
  const { state, app } = await connectAiPage({ what: "chatgpt", canKey: false, agents: [] });
  await withTab(() => click(screen().getByRole("button", { name: "Sign in with ChatGPT" })));
  expect(text()).toContain("ABCD-1234");
  if (state.view) Object.assign(state.view, { ended: true, done: true });
  // Only the sign-in's own read learns the page ended.
  await act(async () => {
    await app.services.queryClient.refetchQueries({ predicate: (q) => q.queryKey.includes("account-login") });
  });
  await settle(8);
  expect(calls(state, "views.signInStatus").at(-1)).toEqual(["login-view"]);
  expect(screen().getByRole("heading", { name: "This was already done here" })).toBeTruthy();
});

test("a connect_ai page on a computer where someone else adds the accounts offers no sign-in there", async () => {
  await connectAiPage({ what: "chatgpt", canKey: false, computer: { ...VIEW_COMPUTER, canAdd: false } });
  expect(screen().queryByRole("button", { name: "Sign in with ChatGPT" })).toBeNull();
});

test("a page that can't reopen for lack of network says it didn't load and tries again", async () => {
  const { state, app } = await open(viewState("board"), { path: "/v/board" });
  if (state.view) Object.assign(state.view, { ended: true, openFails: new TypeError("Failed to fetch") });
  await act(async () => {
    await app.services.queryClient.refetchQueries({ queryKey: ["surface-view", "data"] });
  });
  await settle(8);
  expect(screen().getByRole("heading", { name: "This page didn't load" })).toBeTruthy();
  if (state.view) Object.assign(state.view, { ended: false, openFails: undefined });
  await click(screen().getByRole("button", { name: "Try again" }));
  await settle(8);
  expect(screen().getByRole("heading", { level: 1, name: "Tasks" })).toBeTruthy();
});

test("a connect_ai page signs in to Cursor, and with a coding plan's key, as the app does", async () => {
  const { state } = await connectAiPage({ canKey: false });
  const rows = await openAiSelect(document.body, "Plan" as "Plano");
  await click(rows.find((o) => o.textContent === "Cursor") as Element);
  await withTab(() => click(screen().getByRole("button", { name: "Sign in with Cursor" })));
  expect(calls(state, "views.beginSignIn")).toEqual([[{ kind: "cursor" }]]);
  // Another plan picked: the sign-in begun is stopped on the computer.
  const again = await openAiSelect(document.body, "Plan" as "Plano");
  await click(again.find((o) => o.textContent?.startsWith("GLM")) as Element);
  expect(calls(state, "views.cancelSignIn")).toEqual([["login-view"]]);
  // Its key goes sealed to the workspace's computer: the sign-in begins as the app's does, for that plan.
  await typeIn(document.querySelector("input[type=password]") as HTMLInputElement, "zai-test-FAKE-0123456789abcdef");
  await click(screen().getByRole("button", { name: "Send to Acme's computer" }));
  expect(calls(state, "views.beginSignIn").at(-1)).toEqual([{ kind: "claude_code", provider: "zai" }]);
});

test("a connect page leaves for the app's sign-in, and back from it finishes with the page's session", async () => {
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  const connect = { ...CONNECT_LINEAR, personal: true };
  const first = await open(viewState("connect", { view: viewOf("connect", { title: "Connect Linear" }), connect }));
  const heading = screen().getByRole("heading", { level: 1, name: "Connect Linear" });
  // Linear by its own logo before the title, as the connectors store shows it.
  expect(heading.querySelector(".connector-icon__mark")?.getAttribute("style")).toContain("/connectors/linear.svg");
  expect(text()).not.toContain("Your own connection.");
  await click(screen().getByRole("button", { name: "Sign in to Linear" }));
  expect(calls(first.state, "views.startConnect")).toHaveLength(1);
  expect(left).toEqual(["https://provider.example.com/authorize"]);
  cleanup();

  // Back from the provider: the same tab, its session kept, what the provider sent in the fragment, read once; the
  // link's token goes back in its place.
  const { state } = await open(
    viewState("connect", { view: viewOf("connect", { title: "Connect Linear" }), connect }),
    {
      token: null,
      path: "/v/connect",
      hash: `#oauth_state=state-${"s".repeat(20)}&oauth_code=${encodeURIComponent("code/with+marks")}`,
    },
  );
  expect(calls(state, "views.completeConnect")).toEqual([["oauth", undefined]]);
  expect(window.location.hash).toBe(`#t=${VIEW_TOKEN}`);
  expect(screen().getByRole("heading", { level: 1, name: "Linear connected" })).toBeTruthy();
});

test("a connect page's sign-in through the computer (ADR 0299): said before leaving, opened in a tab of its own, and the address it ended on finishes it", async () => {
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  const connect = { ...CONNECT_LINEAR, personal: true };
  const view = viewState("connect", { view: viewOf("connect", { title: "Connect Linear" }), connect });
  view.connectVia = "computer";
  await open(view);
  await click(screen().getByRole("button", { name: "Sign in to Linear" }));
  // Not left: the page says its last page may not load, then opens it in a new tab on the person's click.
  expect(left).toEqual([]);
  expect(text()).toContain("Linear sends you back to an app on a computer. If its last page doesn't load");
  const opened: string[] = [];
  const before = window.open;
  window.open = ((url: string) => {
    opened.push(url);
    return null;
  }) as typeof window.open;
  try {
    await click(screen().getByRole("button", { name: "Continue to Linear" }));
  } finally {
    window.open = before;
  }
  expect(opened).toEqual(["https://provider.example.com/authorize"]);
  cleanup();
  // Back in this tab, even after a reload: the address field is open at once.
  const { state } = await open(view);
  const field = screen().getByLabelText("Address of that page");
  await typeIn(field as HTMLInputElement, "https://elsewhere.example.com/?code=x");
  await click(screen().getByRole("button", { name: "Finish" }));
  expect(text()).toContain("That isn't the address Linear sent you back to.");
  expect(calls(state, "views.completeConnect")).toEqual([]);
  const back =
    "http://127.0.0.1:47823/api/app/connectors/oauth/callback?state=s1&code=c1&iss=https%3A%2F%2Fauth.example.com";
  await typeIn(screen().getByLabelText("Address of that page") as HTMLInputElement, back);
  await click(screen().getByRole("button", { name: "Finish" }));
  expect(calls(state, "views.completeConnect")).toEqual([["oauth", "https://auth.example.com"]]);
  expect(screen().getByRole("heading", { level: 1, name: "Linear connected" })).toBeTruthy();
});

test("a connect page's sign-in through the computer finishes in the vendor's tab when the desktop app caught its return", async () => {
  const connect = { ...CONNECT_LINEAR, personal: true };
  const view = viewState("connect", { view: viewOf("connect", { title: "Connect Linear" }), connect });
  view.connectVia = "computer";
  await open(view);
  await click(screen().getByRole("button", { name: "Sign in to Linear" }));
  // What a browser copies into a tab opened with an opener: this tab's storage as the tab is made.
  let copied: [string, string][] = [];
  let features: string | undefined;
  const tab = { opener: window as unknown };
  const before = window.open;
  window.open = ((_url: string, _target: string, f?: string) => {
    features = f;
    copied = Object.entries(window.sessionStorage);
    return tab;
  }) as typeof window.open;
  try {
    await click(screen().getByRole("button", { name: "Continue to Linear" }));
  } finally {
    window.open = before;
  }
  expect(features ?? "").not.toContain("noopener");
  expect(tab.opener).toBeNull();
  cleanup();
  // The vendor's tab, a session of its own holding only that copy, lands on the connect page with the code.
  window.sessionStorage.clear();
  for (const [key, value] of copied) window.sessionStorage.setItem(key, value);
  const { state } = await open(view, {
    token: null,
    path: "/v/connect",
    hash: `#oauth_state=state-${"s".repeat(20)}&oauth_code=c1`,
  });
  expect(calls(state, "views.completeConnect")).toEqual([["oauth", undefined]]);
  expect(screen().getByRole("heading", { level: 1, name: "Linear connected" })).toBeTruthy();
});

test("a sign-in through the computer handed back to the connect page brings its `iss` to be checked again", async () => {
  const connect = { ...CONNECT_LINEAR, personal: true };
  const view = viewState("connect", { view: viewOf("connect", { title: "Connect Linear" }), connect });
  await open(view);
  cleanup();
  const { state } = await open(view, {
    token: null,
    path: "/v/connect",
    hash: `#oauth_state=state-${"s".repeat(20)}&oauth_code=c1&oauth_iss=${encodeURIComponent("https://auth.example.com")}`,
  });
  expect(calls(state, "views.completeConnect")).toEqual([["oauth", "https://auth.example.com"]]);
});

test("a return to an older /v address goes on to the connect page with what the provider sent", async () => {
  const connect = { ...CONNECT_LINEAR, personal: true };
  const view = viewState("connect", { view: viewOf("connect", { title: "Connect Linear" }), connect });
  await open(view, { path: "/v/connect" });
  cleanup();
  const { state, app } = await open(view, { token: null, hash: "#mail=connected" });
  expect(app.router.state.location.pathname).toBe("/v/connect");
  expect(calls(state, "views.completeConnect")).toEqual([["mail", undefined]]);
  expect(screen().getByRole("heading", { level: 1, name: "Linear connected" })).toBeTruthy();
});

test("an approval page shows only the request, as the app's card does, and takes one decision", async () => {
  const { state } = await open(viewState("approval"));
  expect(screen().queryByRole("heading", { level: 1 })).toBeNull();
  expect(text()).toContain("Ada");
  expect(text()).toContain("The release passed every check.");
  await click(screen().getByRole("button", { name: "Approve" }));
  expect(calls(state, "views.decide")).toEqual([["approve"]]);
  expect(screen().getByRole("heading", { level: 1, name: "Approved" })).toBeTruthy();
});
