/**
 * Renders a real screen, or a part of one, as a person gets it: the app's own components, words, hooks and rules on the
 * web tests' made-up workspace, with the phone itself stood in for (`native.tsx`). Import this file first and the
 * component after it, with `await import`, so it loads on the stand-ins:
 *
 *   import { on, press, seedState, show } from "../render";
 *   const { EditorsSection } = await import("../../src/features/agents/EditorsSection");
 *
 *   await show(<EditorsSection agent={ada} />, { state });
 *   await press("Who can edit");
 *
 * A file that imports it needs modules of its own (`bun test --isolate`, or one file at a time), as CI runs them.
 * iOS, in English, 390 wide. Nothing is laid out: where things stand, colors and gestures aren't here to test.
 */
import { afterEach, beforeAll } from "bun:test";
import type { ApiClient } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";
import { type ReactNode, useEffect, useState } from "react";
import * as testing from "../../../packages/ui/node_modules/@testing-library/react";
import { createFakeApi, createFakeHttpApi, type FakeState, ORG_ID, seedState } from "../../web/test/fake-api";
import {
  back,
  finger,
  holdsUnder,
  phone,
  pullDown,
  resetPhone,
  ScreenBar,
  Stacked,
  SystemAlerts,
  session,
  spokenActions,
} from "./native";

export {
  ADA_ID,
  ATLAS_ID,
  ENG_ID,
  type FakeState,
  GENERAL_ID,
  meAsAdmin,
  meWithRole,
  ORG_ID,
  seedState,
} from "../../web/test/fake-api";
export { phone, Stacked, session };

setupDom();

const { act, cleanup, configure, fireEvent, render, within } = testing;
const { ApiProvider } = await import("@agenteschat/client");
const { busyRetryDelay, retryBusy } = await import("@agenteschat/client/lib/busy-retry");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { I18nextProvider } = await import("react-i18next");
const { setupI18n } = await import("../src/providers/i18n");
const { SessionProvider, useSession } = await import("../src/providers/session");
const { OrgProvider, useOrgGate } = await import("../src/providers/org");
const { router } = await import("../src/ui/navigation");
const { authClient } = await import("../src/lib/auth");
const { WorkspaceRowData } = await import("../src/features/chat/row-data");
const { RowEnvProvider } = await import("../src/features/chat/row-env");
const { PickerHost } = await import("../src/features/shared/PickerSheet");
const { ToastHost } = await import("../src/ui/Toast");
const { ThemeProvider } = await import("../src/ui/theme");
const i18n = setupI18n();
/** What a failed search says: what it looked for, and what is there instead of the page's whole markup. */
configure({
  defaultIgnore: "script, style, [hidden], [hidden] *",
  getElementError: (message) =>
    new Error(`${message?.split("\n")[0]}\nOn screen: ${words()}\nTo press: ${controls().join(" | ")}`),
});

beforeAll(() => {
  globalThis.fetch = Object.assign(
    async (input: unknown) => {
      throw new Error(`no network in a test: ${input instanceof Request ? input.url : String(input)}`);
    },
    { preconnect: () => {} },
  );
});
afterEach(() => {
  cleanup();
  session.cookies = {};
  // The app takes the same push twice in a moment as one double tap: the last test's is not this one's.
  router.push("/");
  resetPhone();
});

/** The agent as the server gives it to the person signed in (what they may do with it included). */
export async function agentFor(state: FakeState, id: string) {
  const agent = (await createFakeHttpApi(state).agents.list(ORG_ID)).find((a) => a.id === id);
  if (!agent) throw new Error(`no agent ${id} in the workspace`);
  return agent;
}

/** Something outside the screen says something, and the screen draws it. */
export async function tell(what: () => void) {
  await act(async () => what());
  await settle();
}

/** Lets answers arrive and the screen draw them. */
export async function settle(times = 4) {
  for (let i = 0; i < times; i++) await act(() => new Promise((r) => setTimeout(r, 0)));
}

/** Leaves the screen drawn: everything on it goes. */
export const leave = () => cleanup();

/** Waits for `check` to pass: for what takes real time (sealing a secret). */
export const until = (check: () => void) => testing.waitFor(check, { timeout: 10_000 });

/** As the app's gate: a screen draws once its workspace is known, those before the sign-in at once, and stays. */
function InWorkspace({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { state } = useOrgGate();
  const { signedIn } = useSession();
  // After the session's own effects, which empty what an earlier session left in the cache.
  useEffect(() => {
    if (state || !signedIn) setOpen(true);
  }, [state, signedIn]);
  return open ? children : null;
}

/**
 * Draws `ui` for the person `state` has signed in (the seed's: an owner of "Acme"), on its fake server. `server` changes
 * what that one answers; `width` and `height`: the window's, `fontScale`: the system's text size; `seed: false` leaves
 * out the content it makes up (files, tasks, wiki pages); `retries`: a read that fails is tried again as in the app,
 * where without it it has failed for good.
 */
export async function show(
  ui: ReactNode,
  options: {
    state?: FakeState;
    server?: (api: ApiClient) => void;
    params?: Record<string, string>;
    width?: number;
    height?: number;
    fontScale?: number;
    seed?: boolean;
    retries?: boolean;
  } = {},
) {
  const { state = seedState(), server, params = {} } = options;
  const api = createFakeApi(state, { seed: options.seed ?? true });
  server?.(api);
  cleanup();
  // The app takes the same push twice in a moment as one double tap: the last test's is not this one's.
  router.push("/");
  resetPhone();
  phone.params = params;
  if (options.width) phone.width = options.width;
  if (options.height) phone.height = options.height;
  if (options.fontScale) phone.fontScale = options.fontScale;
  session.user = state.me?.user ?? null;
  if (state.me) state.me.user = { locale: "en", localeAuto: false, ...state.me.user };
  // Back in the app, only what asks for it is read again, as in the app's own (`createQueryClient`).
  const retry = options.retries ? retryBusy((count) => count < 1) : false;
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry, retryDelay: busyRetryDelay, refetchOnWindowFocus: false, networkMode: "always" },
    },
  });
  render(
    <ThemeProvider>
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <ApiProvider client={api}>
            <SessionProvider auth={authClient("test")} server="test">
              <OrgProvider>
                <WorkspaceRowData>
                  <RowEnvProvider>
                    <ToastHost>
                      <InWorkspace>
                        <ScreenBar />
                        {ui}
                      </InWorkspace>
                      <PickerHost />
                    </ToastHost>
                  </RowEnvProvider>
                </WorkspaceRowData>
              </OrgProvider>
            </SessionProvider>
          </ApiProvider>
        </QueryClientProvider>
      </I18nextProvider>
      <SystemAlerts />
    </ThemeProvider>,
  );
  await settle(8);
  return { state, api, org: ORG_ID };
}

/** What is on screen, by role, name or text (Testing Library's queries). */
export const on = (part: HTMLElement = document.body) => within(part);

const PRESSED = ["button", "radio", "checkbox", "switch", "menuitem", "tab", "link"];
/** A row is named by its label, then what it says ("Approvals, Only what is risky"): the label alone finds it. */
const named = (name: string | RegExp) => (said: string) =>
  typeof name === "string" ? said === name || said.startsWith(`${name}, `) : name.test(said);

/** What a finger reaches: the alert or the sheet on top when one is up, else the screen. */
const inFront = () =>
  (document.querySelector("[role=alertdialog]") ??
    [...document.querySelectorAll("[role=dialog]")].at(-1) ??
    document.body) as HTMLElement;

/** What can be pressed under this name; null when there is none, or it is off. Two of the same name fail. */
export function pressable(name: string | RegExp, part = inFront()): HTMLElement | null {
  const all = PRESSED.flatMap((role) => on(part).queryAllByRole(role, { name: named(name) }));
  // A row and the part of it that takes the finger can carry one name: the inner one is pressed.
  const found = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
  if (found.length > 1) throw new Error(`${found.length} controls are named ${name}`);
  return found[0] && !isOff(found[0]) ? found[0] : null;
}
/** What can be pressed under this name, there to be pressed: none fails. */
export function toPress(name: string | RegExp, part = inFront()): HTMLElement {
  const el = pressable(name, part);
  if (!el) throw new Error(`nothing to press is named ${name}. On screen: ${controls(part).join(" | ")}`);
  return el;
}
/** Off, or in a part no finger reaches: folded away, or `pointerEvents="none"` (what `Locked` holds). */
const isOff = (el: HTMLElement) =>
  el.getAttribute("aria-disabled") === "true" ||
  el.hasAttribute("disabled") ||
  el.closest("[data-untouchable], [hidden]") !== null;

/**
 * Presses what has this name (or this element), as a finger does; one that is missing or off fails. `hold`: the finger
 * stays down for this long (ms), a long press. `rests`: it stays down this long on a phone too busy to hear it, which
 * gets its landing and its lift at once. `slides`, `across`: it lifts this far down, or aside, from where it landed
 * (points). The part's own long presses hear it land and leave; one that takes the finger is `rest`'s.
 */
export async function press(
  target: string | RegExp | HTMLElement,
  { hold = 0, rests = 0, slides = 0, across = 0 } = {},
) {
  const lift = { clientX: across, clientY: slides };
  const el = typeof target === "string" || target instanceof RegExp ? toPress(target) : target;
  if (isOff(el)) throw new Error(`${target} is off. On screen: ${controls().join(" | ")}`);
  const heard = holdsUnder(el);
  const at = { x: 0, y: 0, absoluteX: 0, absoluteY: 0 };
  await act(async () => {
    for (const one of heard) one.onBegin?.(at);
    fireEvent.touchStart(el);
    fireEvent.mouseDown(el);
  });
  if (hold) await act(() => new Promise((r) => setTimeout(r, hold)));
  finger.time += hold || rests;
  await act(async () => {
    if (hold) fireEvent.contextMenu(el);
    fireEvent.mouseUp(el, lift);
    if (!hold) fireEvent.click(el, lift);
    for (const one of heard) one.onFinalize?.({ ...at, canceled: hold < (one.minDuration ?? 500) });
  });
  await settle();
}

/** Goes back as the edge's swipe does: a form with something not saved asks first (`phone.back` counts who left). */
export async function swipeBack() {
  await act(async () => back());
  await settle();
}

/** Pulls the list on screen down, to read it again. */
export async function pull() {
  await act(async () => pullDown());
  await settle();
}

/** Every control on screen by its name, from top to bottom, "(off)" after one that can't be pressed. */
export const controls = (part = inFront()) =>
  PRESSED.flatMap((role) => on(part).queryAllByRole(role))
    .sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1))
    .map((el) => `${el.getAttribute("aria-label") ?? el.textContent}${isOff(el) ? " (off)" : ""}`);

/** The actions on the row with this name: on the part the finger presses, or on the whole row of that name around it. */
function spokenOn(name: string) {
  const part = pressable(name);
  const said = part?.getAttribute("aria-label");
  for (let el: HTMLElement | null = part; el; el = el.parentElement) {
    const spoken = el === part || el.getAttribute("aria-label") === said ? spokenActions.get(el) : undefined;
    if (spoken?.labels.length) return spoken;
  }
}
/** What a screen reader offers on the row with this name: a row's "…" and its ×. */
export const actionsOf = (name: string) => spokenOn(name)?.labels ?? [];
export async function pressAction(name: string, action: string) {
  await act(async () => spokenOn(name)?.run(action));
  await settle();
}

/** The text field with this name. */
export function field(name: string | RegExp) {
  const all = on(inFront()).getAllByLabelText<HTMLInputElement>(name, { selector: "input, textarea" });
  const [only, ...more] = all.filter((el) => !el.closest("[hidden]"));
  if (!only || more.length) throw new Error(`${only ? "several fields are" : "no field on screen is"} named ${name}`);
  return only;
}

/** Types `text` in the field with this name, over what it held; one that takes no typing fails. */
export async function type(name: string | RegExp, text: string) {
  const el = field(name);
  if (isOff(el)) throw new Error(`the field named ${name} is off`);
  await act(async () => void fireEvent.change(el, { target: { value: text } }));
  await settle(1);
}

/** The keyboard's own Done or Next on the field with this name. */
export async function submit(name: string | RegExp) {
  const el = field(name);
  await act(async () => {
    el.focus();
    fireEvent.keyDown(el, { key: "Enter" });
  });
  await settle();
}

/** The words on screen, in reading order. */
export function words() {
  const page = document.body.cloneNode(true) as HTMLElement;
  for (const el of page.querySelectorAll("[hidden]")) el.remove();
  return page.textContent ?? "";
}

/** What the screen asked the server to do through `method` ("agents.update"), as sent. */
export const asked = (state: FakeState, method: string) =>
  state.calls.filter((c) => c.method === method).map((c) => c.args);
