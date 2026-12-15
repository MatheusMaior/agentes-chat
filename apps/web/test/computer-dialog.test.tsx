import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type {
  Agent,
  AgentBrowserSettings,
  AgentHolds,
  BrowserHandoff,
  ComputerSetup,
  DesktopStatus,
  Machine,
  SocketFactory,
} from "@agenteschat/client";
import { ApiError, keys } from "@agenteschat/client";
import { SHARED_SEAT } from "@agenteschat/client/lib/seat";
import { SeatContext } from "@agenteschat/client/lib/seat-context";
import { nightTones, type SkyOptions } from "@agenteschat/ui";
import * as sky from "@agenteschat/ui/sky/engine";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ComputerDialog } from "@/components/computer/ComputerDialog";
import type { OpenComputerOptions } from "@/components/computer/open";
import { useChannelRealtime } from "@/realtime/context";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, fakeBrowserOf, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { fakeSockets } from "./fake-socket";
import { renderApp, renderPage, screen, settle } from "./render";

/** Screen sockets that never connect: the states here are the dialog's, not the stream's. */
class QuietSocket {
  binaryType = "blob";
  closed = false;
  constructor(readonly url: string) {}
  addEventListener() {}
  close() {
    this.closed = true;
  }
}
class FakeRfb {
  viewOnly = false;
  qualityLevel = 3;
  compressionLevel = 2;
  scaleViewport = false;
  resizeSession = false;
  focusOnClick = false;
  background = "";
  constructor(
    readonly el: HTMLElement,
    readonly ws: QuietSocket,
  ) {}
  addEventListener() {}
  clipboardPasteFrom() {}
  sendKey() {}
  focus() {}
  disconnect() {
    this.ws.close();
  }
}
mock.module("@novnc/novnc", () => ({ default: FakeRfb }));

function socketsFor() {
  const screens: QuietSocket[] = [];
  const realtime = fakeSockets();
  const factory: SocketFactory = (url) => {
    if (!url.includes("/api/desktop")) return realtime.factory(url);
    const s = new QuietSocket(url);
    screens.push(s);
    return s as unknown as ReturnType<SocketFactory>;
  };
  return { factory, screens, realtime };
}

const SPECS = { cpus: 4, memoryGb: 8, diskGb: 100 };
const RUNNING: Partial<DesktopStatus> = { available: true, reason: null, running: true, canControl: true };

interface Options {
  /** The agent is the built-in right hand: its computer is the workspace's own. */
  rightHand?: boolean;
  /** The workspace gets its own computer (the Cloud), this far. */
  setup?: Partial<ComputerSetup>;
  /** Ada's computer; null: none. */
  machine?: Partial<Machine> | null;
  desktop?: Partial<DesktopStatus>;
  /** Ada may use her browser. */
  browser?: boolean;
  /** What her computer says of her browser (with `browser`: ready). */
  settings?: AgentBrowserSettings;
  handoff?: BrowserHandoff;
  forbidden?: boolean;
  /** What Ada keeps running there (ADR 0176). */
  holds?: AgentHolds;
  /** How the dialog opens (ADR 0058 §19): straight into full screen, or grown out of a card. */
  start?: OpenComputerOptions;
  /** Atlas works on the same computer, its screen up too. */
  atlas?: boolean;
}

/** Walter (an owner of Acme) opens Ada's computer. */
async function backend(o: Options = {}) {
  const state = seedState();
  if (o.browser) {
    state.scopes[ADA_ID] = [...(state.scopes[ADA_ID] ?? []), { connectionId: null, scope: "browser:use" }];
  }
  const api = createFakeApi(state);
  const fake = fakeBrowserOf.get(api);
  const machines = fakeMachinesOf.get(api);
  if (!fake || !machines) throw new Error("no fakes");
  if (o.setup) machines.setSetup(o.setup);
  let machine: Machine | null = null;
  if (o.machine !== null) {
    machine = machines.pair({ name: "Servidor de casa", os: "linux", mode: "system", ...o.machine });
    await api.sandbox.setTarget(ORG_ID, ADA_ID, machine.id);
    if (o.atlas) {
      await api.sandbox.setTarget(ORG_ID, ATLAS_ID, machine.id);
      fake.desktops.set(ATLAS_ID, RUNNING);
    }
  }
  fake.desktops.set(ADA_ID, o.desktop ?? RUNNING);
  if (o.handoff) fake.handoffs.set(o.handoff.id, o.handoff);
  if (o.forbidden) fake.forbidden.add(ADA_ID);
  if (o.holds) fake.holds.set(ADA_ID, o.holds);
  if (o.browser)
    fake.settings.set(ADA_ID, { allowedDomains: null, available: true, reason: null, detail: null, machine: null });
  if (o.settings) fake.settings.set(ADA_ID, o.settings);
  return { state, api, fake, machines, machine, sockets: socketsFor() };
}

/**
 * Ada as the server sends her to me, the way the app hands her to the dialog: with what I may do with her (whether I
 * manage her, `canManage`, ADR 0085 addendum of 2026-11-17).
 */
const adaOf = async (b: Awaited<ReturnType<typeof backend>>) =>
  (await b.api.agents.list(ORG_ID)).find((a) => a.id === ADA_ID) as Agent;

async function dialog(o: Options = {}) {
  const b = await backend(o);
  const found = await adaOf(b);
  const ada = o.rightHand ? ({ ...found, builtin: "right_hand" } as Agent) : found;
  let closed = 0;
  const r = await renderPage(
    <ComputerDialog agent={ada} open onClose={() => closed++} {...(o.start ? { start: o.start } : {})} />,
    { api: b.api, org: true, createSocket: b.sockets.factory },
  );
  await settle(8);
  return { ...r, ...b, closed: () => closed };
}

const sub = () => (document.querySelector(".ac-dialog__sub") as HTMLElement | null)?.textContent ?? null;
const box = () => screen().getByRole("dialog", { name: "Computador da Ada" });
const view = () => within(box());
const calls = (s: { state: ReturnType<typeof seedState> }, method: string) =>
  s.state.calls.filter((c) => c.method === method).map((c) => c.args);
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const screenAsk = (over: Partial<BrowserHandoff> = {}): BrowserHandoff => ({
  id: "h-screen",
  agentId: ADA_ID,
  runId: "r-1",
  machineId: "machine-1",
  screen: "desktop",
  kind: "ask",
  instructions: "Entrar no banco com o token da empresa",
  status: "pending",
  requestedForUserId: null,
  controllerUserId: null,
  note: null,
  expiresAt: new Date(Date.now() + 4 * 60_000).toISOString(),
  createdAt: new Date().toISOString(),
  resolvedAt: null,
  ...over,
});

beforeEach(() => localStorage.clear());
afterEach(() => {
  setSystemTime();
  cleanup();
});

describe("the computer dialog, Cloud: the workspace's own computer", () => {
  test("being prepared: the steps, the time left, the email to owners, the size; no screen yet", async () => {
    const t = await dialog({
      setup: {
        step: "installing",
        secondsLeft: 330,
        expectedReadyAt: new Date(Date.now() + 330_000).toISOString(),
        requestedAt: new Date(Date.now() - 120_000).toISOString(),
        secondsWaited: 120,
        notifyByEmail: true,
        specs: SPECS,
      },
      machine: null,
      desktop: { available: false, reason: "no_computer" },
    });
    expect(sub()).toBe("Sendo preparado");
    const text = box().textContent ?? "";
    // One name and one status: the head's. The card says neither again.
    expect(text).not.toContain("Computador da Acme");
    expect(text).not.toMatch(/Preparando/);
    expect(text).toContain("Passo 3 de 4 · Instalando os programas");
    expect(text).toContain("Faltam uns 6 min");
    expect(text).toContain("Avisamos\u00a0você\u00a0em walter@acme.com.br quando\u00a0ele\u00a0ficar\u00a0pronto.");
    expect(text).not.toContain("Pode fechar esta página");
    expect(text).toContain("4\u00a0CPUs\u00a0· 8\u00a0GB\u00a0de\u00a0memória\u00a0· 100\u00a0GB\u00a0de\u00a0disco");
    // The head already says whose computer this is: no line that Ada waits, no users line, no plans.
    expect(text).not.toMatch(/começa a usar|Um usuário para cada agente|plano de IA/);
    // Nothing to do but close: no screen opens, no take control.
    expect(t.sockets.screens).toHaveLength(0);
    expect(view().queryByRole("button", { name: "Assumir o controle" })).toBeNull();
    // The wait takes the screen's box and its line's room (the empty row steps aside, computer.css).
    const row = box().querySelector(".cmp-body > .cmp-prep + .cmp-steps-row");
    expect(row?.childElementCount).toBe(0);
    expect(box().querySelector(".cmp-body")?.lastElementChild).toBe(row);
  });

  test("its header says where the wait is, as the chip does: being prepared, in line, a problem; the card never again", async () => {
    const heads: (string | null)[] = [];
    for (const setup of [
      { step: "installing" },
      { state: "waiting", reason: "capacity", notifyByEmail: true },
      { state: "preparing" },
      { state: "problem" },
    ] as const) {
      await dialog({ setup, machine: null, desktop: { available: false, reason: "no_computer" } });
      heads.push(sub());
      const card = box().querySelector(".cmp-prep")?.textContent ?? "";
      // In line: the owner's email in place of a time, and no line saying it waits (the head says "Na fila").
      if (setup.state === "waiting") {
        expect(card).not.toContain("Esperando um computador disponível");
        expect(card).toContain("Avisamos\u00a0você\u00a0em walter@acme.com.br quando\u00a0ele\u00a0ficar\u00a0pronto.");
      }
      // Before its first step, nothing says it's being prepared but the head.
      if (setup.state === "preparing") expect(card).not.toContain("Preparando o computador.");
      // A problem says what happens next.
      if (setup.state === "problem") expect(card).toContain("Algo deu errado ao preparar o computador");
      cleanup();
    }
    expect(heads).toEqual(["Sendo preparado", "Na fila", "Sendo preparado", "Com problema"]);
  });

  test("ready: it flashes Pronto, then opens with nothing to click", async () => {
    const t = await dialog({
      setup: { step: "connecting" },
      machine: null,
      desktop: { available: false, reason: "no_computer" },
    });
    const socket = t.sockets.realtime.last();
    await act(async () => socket.open());
    // The wait takes the screen's box with its line's room.
    expect(box().querySelector(".cmp-body > .cmp-prep + .cmp-steps-row")).toBeTruthy();
    // The computer is made, Ada is on it and its screen shows.
    const m = t.machines.pair({
      name: "Computador da Acme",
      kind: "managed",
      os: "other",
      online: true,
      egress: { ip: "203.0.113.7", at: new Date().toISOString() },
    });
    await t.api.sandbox.setTarget(ORG_ID, ADA_ID, m.id);
    t.fake.desktops.set(ADA_ID, RUNNING);
    await act(async () =>
      socket.push({
        type: "event",
        scope: "org",
        event: { type: "machine.provisioning", state: "ready", machineId: m.id, since: new Date().toISOString() },
      }),
    );
    await settle(8);
    // The cover says it; the head says nothing over it.
    expect(sub()).toBe("");
    expect(box().textContent?.match(/Pronto/g)).toHaveLength(1);
    // The Pronto leads to the screen: the screen's line keeps its room under it, so the screen opens where it was, and
    // already says what the screen's will (where its internet goes out), never an empty band.
    expect(box().querySelector(".cmp-body > .cmp-stage + .dsk-line")?.textContent).toContain("203.0.113.7");
    await act(async () => new Promise((r) => setTimeout(r, 1600)));
    await settle(8);
    // Opening, then the screen: no step of the person's.
    expect(t.sockets.screens.length).toBeGreaterThan(0);
    expect(box().textContent).toContain("Abrindo o computador da Ada…");
    expect(sub()).toBe("");
  });

  test("on hold before the computer is ready: the pause alone, said once, never a countdown", async () => {
    await dialog({
      setup: { secondsLeft: 330, expectedReadyAt: new Date(Date.now() + 330_000).toISOString() },
      machine: null,
      desktop: { available: false, reason: "no_computer", held: true },
    });
    // Nothing to watch here: the cover alone says the pause.
    expect(sub()).toBe("");
    expect(box().textContent).toContain("A Ada está em pausa por enquanto");
    expect(box().textContent).toContain("Ninguém assume o controle até a pausa acabar.");
    expect(box().textContent?.match(/pausa por enquanto/g)).toHaveLength(1);
    expect(box().textContent).not.toMatch(/assistir/i);
    expect(box().textContent).not.toContain("min");
  });

  test("a hold that arrives during the wait: the pause at once, never a Pronto it isn't", async () => {
    const t = await dialog({
      setup: { step: "installing", secondsLeft: 330 },
      machine: null,
      desktop: { available: false, reason: "no_computer" },
    });
    expect(sub()).toBe("Sendo preparado");
    t.fake.desktops.set(ADA_ID, { available: false, reason: "no_computer", held: true });
    await act(async () => t.services.queryClient.invalidateQueries({ queryKey: keys.agentDesktop(ORG_ID, ADA_ID) }));
    await settle(8);
    expect(sub()).toBe("");
    expect(box().textContent).not.toContain("Pronto");
    expect(box().textContent).toContain("A Ada está em pausa por enquanto");
  });

  test("its computer not answering: once, under the window's one name; looked after, nothing to do, no other computer", async () => {
    // Its browser was there before it stopped answering: no page to show from a computer that doesn't answer. Its
    // first owner's language named it in English: no name of its own shows, in either language.
    const t = await dialog({
      setup: { state: "ready" },
      machine: { name: "Acme's computer", kind: "managed", os: "other", online: false },
      desktop: { available: false, reason: "offline" },
      browser: true,
    });
    expect(sub()).toBe("Sem resposta");
    const text = box().textContent ?? "";
    expect(text).toContain("Costuma voltar em poucos minutos. Já estamos cuidando.");
    expect(text).toContain("Tentando de novo…");
    expect(text).not.toMatch(/Computador da Acme|Acme's computer|não está respondendo/);
    expect(text).not.toContain("nada a fazer");
    expect(view().queryByRole("button", { name: "Trocar computador" })).toBeNull();
    expect(t.sockets.screens).toHaveLength(0);
  });

  test("its computer moving to another server: said so, back in a few minutes, never that it isn't answering", async () => {
    await dialog({
      setup: { state: "ready" },
      machine: {
        name: "Acme's computer",
        kind: "managed",
        os: "other",
        online: false,
        moving: true,
        maintenance: { kind: "moving", since: "", eta: null, detail: null, away: true },
      },
      desktop: { available: false, reason: "offline" },
      browser: true,
    });
    expect(sub()).toBe("Mudando de servidor");
    const text = box().textContent ?? "";
    expect(text).toContain("Mudando de servidor… volta em alguns minutos");
    expect(text).not.toContain("Sem resposta");
    expect(text).not.toContain("Já estamos cuidando");
  });

  test("its computer restarted because it stopped answering: said so, why and about when it is back", async () => {
    const maintenance = {
      kind: "restarting",
      since: new Date(Date.now() - 60_000).toISOString(),
      eta: new Date(Date.now() + 2 * 60_000 + 10_000).toISOString(),
      detail: "unresponsive",
      away: true,
    };
    await dialog({
      setup: { state: "ready" },
      machine: { name: "Acme's computer", kind: "managed", os: "other", online: false, moving: true, maintenance },
      desktop: { available: false, reason: "offline" },
      browser: true,
    });
    expect(sub()).toBe("Reiniciando");
    const text = box().textContent ?? "";
    expect(text).toContain("Reiniciando… volta em cerca de 2 min");
    expect(text).toContain("Ele parou de responder, então reiniciamos automaticamente.");
    expect(text).not.toContain("Sem resposta");
  });

  test("back while this tab was away: the reconnect asks for the computers again, and its screen opens", async () => {
    const t = await dialog({
      setup: { state: "ready" },
      machine: { name: "Computador da Acme", kind: "managed", os: "other", online: false },
      desktop: { available: false, reason: "offline" },
    });
    await act(async () => t.sockets.realtime.last().open());
    await settle(4);
    expect(sub()).toBe("Sem resposta");
    // It comes back by itself: the screen's line stays under the cover, so the screen opens where it was.
    expect(box().querySelector(".cmp-body > .cmp-stage + .dsk-line")).toBeTruthy();
    // The socket drops; meanwhile the computer comes back, and its machine.status never reaches this tab.
    await act(async () => t.sockets.realtime.last().drop());
    t.machines.patch((t.machine as Machine).id, { online: true });
    t.fake.desktops.set(ADA_ID, RUNNING);
    await act(() => new Promise((r) => setTimeout(r, 650)));
    await act(async () => t.sockets.realtime.last().open());
    await settle(8);
    expect(sub()).not.toBe("Sem resposta");
    expect(t.sockets.screens.length).toBeGreaterThan(0);
  });

  test("its screen can't be shown: only to try again in a moment, never a command", async () => {
    await dialog({
      setup: { state: "ready" },
      machine: { name: "Computador da Acme", kind: "managed", os: "other" },
      desktop: { available: false, reason: "not_allowed" },
    });
    expect(box().textContent).toContain("A tela da Ada não pode ser mostrada agora");
    expect(box().textContent).toContain("Tente de novo daqui a pouco.");
    expect(document.querySelector(".machine-command__code")).toBeNull();
    expect(view().getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    // A cover that stays until someone acts takes the screen's frame and its line's room (the empty row steps aside),
    // as the screen's own do.
    expect(box().querySelector(".cmp-stage")).toBeTruthy();
    expect(box().querySelector(".dsk-line")).toBeNull();
    expect(box().querySelector(".cmp-body > .cmp-steps-row")?.childElementCount).toBe(0);
  });
});

describe("the computer dialog, live", () => {
  test("watching while the agent doesn't work: the steps' row stays empty, for the screen's own line to take its room", async () => {
    await dialog();
    expect(box().querySelector(".dsk")).toBeTruthy();
    const row = box().querySelector(".cmp-body > .cmp-steps-row");
    expect(row?.childElementCount).toBe(0);
    expect(row?.textContent).toBe("");
    expect(box().querySelector(".cmp-body")?.lastElementChild).toBe(row);
  });

  test("opened for an agent's shared place: named for it, and what it reads and shows is that place", async () => {
    const b = await backend();
    const ada = await adaOf(b);
    await renderPage(
      <SeatContext.Provider value={{ agentId: ADA_ID, seat: SHARED_SEAT }}>
        <ComputerDialog agent={ada} open onClose={() => {}} />
      </SeatContext.Provider>,
      { api: b.api, org: true, createSocket: b.sockets.factory },
    );
    await settle(8);
    // The name's gender is the agent's own, whatever is written beside it.
    expect(screen().getByRole("dialog", { name: "Computador da Ada (compartilhado)" })).toBeTruthy();
    const status = calls(b, "desktop.status");
    expect(status.length).toBeGreaterThan(0);
    expect(status.every((args) => args[2] === SHARED_SEAT)).toBe(true);
    expect(b.sockets.screens.at(-1)?.url).toContain("seat=shared");
  });

  test("the steps' line comes under the screen while the agent works there, and goes with its run", async () => {
    const b = await backend();
    const ada = await adaOf(b);
    /** The conversation the agent works in, open in this tab: its runs come live. */
    function Listening() {
      useChannelRealtime(ORG_ID, ENG_ID, true);
      return null;
    }
    await renderPage(
      <>
        <Listening />
        <ComputerDialog agent={ada} open onClose={() => {}} />
      </>,
      { api: b.api, org: true, createSocket: b.sockets.factory },
    );
    await settle(8);
    const socket = b.sockets.realtime.last();
    await act(async () => socket.open());
    const ev = (event: Record<string, unknown>) =>
      act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
    const run = { threadId: null, runId: "r-desktop", agentId: ADA_ID };
    await ev({ type: "agent.thinking", ...run });
    await ev({ type: "agent.tool", ...run, tool: "desktop_click", toolUseId: "c1" });
    await settle(4);
    const row = () => box().querySelector(".cmp-body > .cmp-steps-row");
    expect(row()?.querySelectorAll("li")).toHaveLength(1);
    expect(box().querySelector(".cmp-body")?.lastElementChild).toBe(row());
    await ev({ type: "agent.run", ...run, status: "done" });
    await settle(4);
    // The steps go with the run; their row stays, empty, and steps aside for the screen's own line (computer.css), so
    // the window keeps its size.
    expect(row()?.childElementCount).toBe(0);
  });

  test("held with a ready computer: watching, under the pause's banner, with no take control", async () => {
    await dialog({ desktop: { ...RUNNING, held: true } });
    expect(box().querySelector(".cmp-banner")?.textContent).toContain("A Ada está em pausa por enquanto");
    // Its two lines, in the body's column, where the screen gives it its room (computer.css).
    expect(box().querySelector(":scope > .cmp-body > .cmp-banner > .cmp-banner__t > span")?.textContent).toBe(
      "Ninguém assume o controle até a pausa acabar.",
    );
    // The banner says the pause: the head never says it again.
    expect(sub()).not.toMatch(/pausa/i);
    expect(view().queryByRole("button", { name: "Assumir o controle" })).toBeNull();
  });

  test("a request on the screen for me: the banner's Ajudar takes control of the screen, with the request on top", async () => {
    const t = await dialog({ handoff: screenAsk() });
    const banner = box().querySelector(".cmp-banner") as HTMLElement;
    expect(banner.dataset.tone).toBe("warn");
    expect(banner.textContent).toContain("A Ada precisa de você: “Entrar no banco com o token da empresa”");
    // Who asks and what: the banner's alone, its line beside a button.
    expect(sub()).not.toMatch(/precisa de você|pediu/);
    expect(box().querySelector(":scope > .cmp-body > .cmp-banner > .ac-btn")?.textContent).toBe("Ajudar");
    expect(view().queryByRole("button", { name: "Assumir o controle" })).toBeNull();
    await click(within(banner).getByRole("button", { name: "Ajudar" }));
    expect(calls(t, "browser.takeControl")).toEqual([[ORG_ID, "h-screen"]]);
    await settle(4);
    expect(t.sockets.screens.at(-1)?.url).toContain("mode=control");
    expect(sub()).toBe("Você no controle · a\u00a0Ada pediu");
    // In the screen's column, over it in the window and under it on a phone's sheet (computer.css).
    expect(box().querySelector(":scope > .cmp-body > .dsk > .cmp-asked")?.textContent).toBe(
      "“Entrar no banco com o token da empresa”",
    );
    // Both ways out in the bar under the screen, the main one on the right, none in the head.
    const foot = box().querySelector(".dsk > .brw-ac__back") as HTMLElement;
    expect([...foot.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Deixar um recado",
      "Não consegui",
      "Pronto",
    ]);
    expect(foot.textContent).toContain("Devolver à Ada");
    expect(box().querySelector(".cmp-acts")?.textContent).not.toMatch(/Pronto|Não consegui/);
  });

  test("Não consegui on the screen takes the words written in the bar, and Pronto waits for its answer", async () => {
    const t = await dialog({ handoff: screenAsk() });
    await click(within(box().querySelector(".cmp-banner") as HTMLElement).getByRole("button", { name: "Ajudar" }));
    await settle(4);
    const foot = box().querySelector(".dsk > .brw-ac__back") as HTMLElement;
    // Together, so they wrap as one and the main one never sits alone under the other.
    expect(foot.querySelector(".brw-ac__ways")?.textContent).toBe("Não conseguiPronto");
    await click(within(foot).getByRole("button", { name: "Deixar um recado" }));
    await act(async () =>
      fireEvent.change(within(foot).getByRole("textbox", { name: "Recado para a Ada" }), {
        target: { value: "O token venceu" },
      }),
    );
    const browser = t.api.browser as { failed: (...args: unknown[]) => Promise<unknown> };
    const failed = browser.failed;
    let answer = () => {};
    browser.failed = (...args) =>
      new Promise((done) => {
        answer = () => done(failed(...args));
      });
    await click(within(foot).getByRole("button", { name: "Não consegui" }));
    await click(within(foot).getByRole("button", { name: "Pronto" }));
    expect(calls(t, "browser.done")).toEqual([]);
    await act(async () => answer());
    await settle(4);
    expect(calls(t, "browser.failed")).toEqual([[ORG_ID, "h-screen", "O token venceu"]]);
  });

  test("a sign-in request in the browser, its window on the screen: who may drive the screen helps on the whole screen, the request on top", async () => {
    const browserAsk = screenAsk({ id: "h-sign-in", screen: "browser", instructions: "Entrar no painel da loja" });
    const b = await backend({ handoff: browserAsk, browser: true });
    b.fake.sameWindow.add(ADA_ID);
    const ada = await adaOf(b);
    await renderPage(<ComputerDialog agent={ada} open onClose={() => {}} />, {
      api: b.api,
      org: true,
      createSocket: b.sockets.factory,
    });
    await settle(8);
    const banner = box().querySelector(".cmp-banner") as HTMLElement;
    expect(banner.textContent).toContain("Entrar no painel da loja");
    await click(within(banner).getByRole("button", { name: "Ajudar" }));
    expect(calls(b, "browser.takeControl")).toEqual([[ORG_ID, "h-sign-in"]]);
    await settle(4);
    // The screen in control, never the page alone: the keys and the paste go through the screen.
    expect(box().querySelector(":scope > .cmp-body > .dsk.is-control")).not.toBeNull();
    expect(box().querySelector(".brw-ac")).toBeNull();
    expect(b.sockets.screens.at(-1)?.url).toContain("mode=control");
    expect(box().querySelector(":scope > .cmp-body > .dsk > .cmp-asked")?.textContent).toBe(
      "“Entrar no painel da loja”",
    );
    expect(view().getByRole("button", { name: "Pronto" })).toBeTruthy();
  });

  test("the same request for who may drive only the browser: the page, labelled as the browser", async () => {
    const browserAsk = screenAsk({ id: "h-sign-in", screen: "browser", instructions: "Entrar no painel da loja" });
    const t = await dialog({ handoff: browserAsk, browser: true, desktop: { ...RUNNING, canControl: false } });
    t.fake.sameWindow.add(ADA_ID);
    await click(within(box().querySelector(".cmp-banner") as HTMLElement).getByRole("button", { name: "Ajudar" }));
    await settle(4);
    expect(box().querySelector(".brw-ac.is-surface.is-control")).not.toBeNull();
    expect(box().querySelector(".dsk")).toBeNull();
  });

  test("Ajudar refused (someone got there first): said in the head for a moment, not in a toast over the window", async () => {
    const t = await dialog({ handoff: screenAsk() });
    t.api.browser.takeControl = async () => {
      throw new ApiError(409, "conflict", "Someone else is in control");
    };
    await click(within(box().querySelector(".cmp-banner") as HTMLElement).getByRole("button", { name: "Ajudar" }));
    const said = box().querySelector(".ac-dialog__sub > .cmp-said");
    expect(said?.textContent).toBe("Outra pessoa já está ajudando.");
    expect(said?.getAttribute("role")).toBe("alert");
    expect(box().querySelector(".cmp-sub")?.hasAttribute("hidden")).toBe(true);
    expect(document.querySelector(".ac-toast")).toBeNull();
  });

  test("full screen on the agent's page fills the app's window, never the display, the page over the dock", async () => {
    const asked: Element[] = [];
    Object.defineProperty(document.documentElement, "requestFullscreen", {
      configurable: true,
      value(this: Element) {
        asked.push(this);
        return Promise.resolve();
      },
    });
    try {
      await dialog({ desktop: { available: false, reason: "no_desktop" }, browser: true });
      await click(view().getByRole("button", { name: "Tela cheia" }));
      expect(box().classList.contains("is-full")).toBe(true);
      expect(box().querySelector(".cmp-body .brw-ac.is-surface")).not.toBeNull();
      expect(box().querySelector(".cmp-dock")).not.toBeNull();
      expect(asked).toEqual([]);
    } finally {
      delete (document.documentElement as { requestFullscreen?: unknown }).requestFullscreen;
    }
  });

  test("whoever may take over the browser but not the screen takes the browser: the page shows", async () => {
    const t = await dialog({ desktop: { ...RUNNING, canControl: false }, browser: true });
    // Watching the screen; not connected yet: no take control until it's live, and the cover alone says it opens.
    expect(t.sockets.screens).toHaveLength(1);
    expect(sub()).toBe("");
    expect(box().textContent).toContain("Abrindo o computador da Ada…");
  });
});

/** A JPEG's first bytes (SOI + a start-of-frame for 1280×800): enough for the page's size. */
const FRAME_DATA = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 3, 32, 5, 0, 3, 0, 0, 0));
const pageFrame = {
  type: "browser.frame",
  agentId: ADA_ID,
  seq: 1,
  data: FRAME_DATA,
  metadata: { deviceWidth: 1280, deviceHeight: 800 },
};

describe("switching between the page and the screen, and watching the page", () => {
  test("handing the page back: the screen opens over the page's last picture, dimmed under Devolvendo à Ada…, never Abrindo", async () => {
    const mine = screenAsk({
      id: "h-page",
      screen: "browser",
      kind: "takeover",
      status: "active",
      controllerUserId: "u-walter",
      expiresAt: null,
    });
    const t = await dialog({ handoff: mine, browser: true, desktop: { ...RUNNING, canControl: false } });
    await act(async () => t.sockets.realtime.last().open());
    await act(async () => t.sockets.realtime.last().push(pageFrame));
    await settle(2);
    expect(box().querySelector(".brw-ac.is-surface.is-control")).not.toBeNull();
    await click(view().getByRole("button", { name: "Devolver" }));
    await settle(6);
    expect(calls(t, "browser.done")).toEqual([[ORG_ID, "h-page"]]);
    expect(box().querySelector(".brw-ac")).toBeNull();
    const still = box().querySelector(".dsk-screen > img.dsk-still") as HTMLImageElement | null;
    expect(still?.getAttribute("src")).toBe(`data:image/jpeg;base64,${FRAME_DATA}`);
    expect(screen().getByText("Devolvendo à Ada…").closest(".brw-dim")?.classList.contains("is-clear")).toBe(true);
    expect(box().textContent).not.toContain("Abrindo o computador da Ada…");
  });

  test("watching the idle agent's page: a key asks, a click takes control with no question, and nothing reaches the page", async () => {
    const t = await dialog({ desktop: { available: false, reason: "no_desktop" }, browser: true });
    await act(async () => t.sockets.realtime.last().open());
    await act(async () => t.sockets.realtime.last().push(pageFrame));
    await settle(2);
    const stage = box().querySelector(".brw-ac__stage") as HTMLElement;
    const img = stage.querySelector(".brw-ac__page img") as HTMLElement;
    const prompt = () => box().querySelector(".dsk-ask") as HTMLElement | null;
    // Take control waits on the picture, out of the head.
    expect(stage.querySelector(".cmp-over button")?.textContent).toBe("Assumir o controle");
    stage.focus();
    await act(async () => void fireEvent.keyDown(stage, { key: "a" }));
    expect(prompt()?.textContent).toContain("Quer assumir o controle?");
    await click(within(prompt() as HTMLElement).getByRole("button", { name: "Cancelar" }));
    expect(prompt()).toBeNull();
    await act(async () => fireEvent.pointerDown(img, { pointerType: "mouse", button: 0 }));
    await settle(2);
    expect(prompt()).toBeNull();
    expect(calls(t, "browser.takeover")).toHaveLength(1);
    const sent = t.sockets.realtime.last().sent.filter((f) => (f as { type: string }).type === "browser.input");
    expect(sent).toEqual([]);
  });
});

describe("the computer dialog, self-host", () => {
  test("paused on the computer itself: until when and by whom, live, no take control", async () => {
    const until = new Date(Date.now() + 2 * 3_600_000);
    await dialog({ machine: { paused: { until: until.toISOString() } } });
    const banner = box().querySelector(".cmp-banner") as HTMLElement;
    expect(banner.textContent).toContain("O Servidor de casa está pausado até");
    expect(banner.textContent).toContain("Pausado no próprio computador por quem o conectou.");
    // The banner names the computer and its pause: the head names neither again.
    expect(sub()).not.toMatch(/Servidor de casa|[Pp]ausado/);
    expect(view().queryByRole("button", { name: "Assumir o controle" })).toBeNull();
  });

  test("offline: since when, Ada waits, and Trocar computador for who may move her", async () => {
    // Mid-day: half an hour ago is still today, so the time shows without its date.
    setSystemTime(new Date(2026, 9, 21, 12));
    const seen = new Date(Date.now() - 30 * 60_000).toISOString();
    const t = await dialog({
      machine: { online: false, lastSeenAt: seen },
      desktop: { available: false, reason: "offline" },
      browser: true,
    });
    expect(box().textContent).toContain("O Servidor de casa está offline");
    // Since when is the head's: the cover says only that Ada waits.
    expect(box().textContent).toContain("A Ada espera o computador voltar.");
    expect(box().textContent).not.toMatch(/Desde \d\d:\d\d/);
    expect(sub()).toMatch(/^Offline desde \d\d:\d\d$/);
    // The switch shows where the server lists the outage.
    expect(view().queryByRole("button", { name: "Trocar computador" })).toBeNull();
    cleanup();

    const listed = await backend({
      machine: { online: false, lastSeenAt: seen },
      desktop: { available: false, reason: "offline" },
    });
    const m = listed.machine as Machine;
    listed.machines.setOutages({
      outages: [
        {
          machineId: m.id,
          name: m.name,
          platform: "linux",
          offlineSince: seen,
          agents: [{ agentId: ADA_ID, name: "Ada", brain: "claude_code", waiting: { routines: 0, conversations: 1 } }],
          waitingRuns: 1,
        },
      ],
      targets: [],
    });
    const ada = await adaOf(listed);
    await renderPage(<ComputerDialog agent={ada} open onClose={() => {}} />, {
      api: listed.api,
      org: true,
      createSocket: listed.sockets.factory,
    });
    await settle(8);
    await click(view().getByRole("button", { name: "Trocar computador" }));
    expect(screen().getByRole("dialog", { name: "Trocar o computador" })).toBeTruthy();
    expect(t.closed()).toBe(0);
  });

  test("offline while her owner's laptop helps: the cover says her new work can think there meanwhile", async () => {
    setSystemTime(new Date(2026, 9, 21, 12));
    const seen = new Date(Date.now() - 30 * 60_000).toISOString();
    const b = await backend({
      machine: { online: false, lastSeenAt: seen },
      desktop: { available: false, reason: "offline" },
    });
    const ada = await adaOf(b);
    b.machines.pair({ name: "MacBook do Bruno", online: true, pairedBy: { id: ada.ownerUserId ?? "", name: "Bruno" } });
    await renderPage(<ComputerDialog agent={ada} open onClose={() => {}} />, {
      api: b.api,
      org: true,
      createSocket: b.sockets.factory,
    });
    await settle(8);
    expect(box().textContent).toContain(
      "A Ada espera o computador voltar. Enquanto isso, o trabalho novo pode pensar em MacBook do Bruno.",
    );
  });

  test("a Mac with its browser off: that, and who turns it on, never a screen it doesn't have", async () => {
    await dialog({
      machine: { name: "Mac mini", os: "darwin", mode: "single" },
      desktop: { available: false, reason: "not_allowed" },
      settings: {
        allowedDomains: null,
        available: false,
        reason: "switched_off",
        detail: null,
        machine: { id: "machine-1", name: "Mac mini" },
      },
    });
    expect(box().textContent).toContain("O navegador da Ada está desligado no Mac mini");
    expect(box().textContent).toContain(
      "Quem conectou o computador liga aqui ou no app do agentes.chat nele: Configurações\u00a0›\u00a0Este Mac\u00a0›\u00a0Pastas e ferramentas.",
    );
    expect(box().textContent).not.toContain("A tela da Ada não pode ser mostrada agora");
  });

  test("no computer yet: choose one for her", async () => {
    await dialog({ machine: null, desktop: { available: false, reason: "no_computer" } });
    expect(sub()).toBe("Sem computador ainda");
    expect(box().textContent).toContain("Escolha um computador para a Ada.");
    expect(view().getByRole("button", { name: "Escolher um computador" })).toBeTruthy();
  });

  test("no computer yet for the right hand: never one to choose", async () => {
    await dialog({ machine: null, desktop: { available: false, reason: "no_computer" }, rightHand: true });
    expect(view().queryByRole("button", { name: "Escolher um computador" })).toBeNull();
  });

  test("neither its screen nor its browser: where to allow them is the button", async () => {
    await dialog({ desktop: { available: false, reason: "no_desktop" } });
    expect(box().textContent).toContain("A Ada não tem tela para mostrar aqui");
    expect(box().textContent).not.toContain("Libere a tela ou o navegador");
    expect(view().getByRole("button", { name: "Abrir Aplicativos" })).toBeTruthy();
  });

  test("not allowed: someone who may not watch it reads so", async () => {
    await dialog({ forbidden: true });
    expect(box().textContent).toContain("Você não pode ver este computador.");
  });
});

describe("the links", () => {
  test("?computer=1, and the older ?browser=1, ?desktop=1 and ?terminal=1, open the dialog on the agent's page", async () => {
    for (const link of ["computer", "browser", "desktop", "terminal"]) {
      const b = await backend();
      const r = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?${link}=1`, {
        api: b.api,
        createSocket: b.sockets.factory,
      });
      await settle(10);
      expect(screen().getByRole("dialog", { name: "Computador da Ada" })).toBeTruthy();
      // Used once: a reload doesn't open it again.
      const search = r.router.state.location.search as Record<string, unknown>;
      expect({ link, computer: search.computer, own: search[link] }).toEqual({
        link,
        computer: undefined,
        own: undefined,
      });
      cleanup();
    }
  });
});

describe("the profile card's computer button", () => {
  /** Ada's card in #eng, as Walter (an owner) sees it. */
  async function card(o: Options = {}) {
    const b = await backend(o);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: b.api, createSocket: b.sockets.factory });
    await settle(8);
    const trigger = screen()
      .getAllByRole("button", { name: "Perfil de Ada" })
      .find((x) => !x.hasAttribute("aria-hidden"));
    if (!trigger) throw new Error("no trigger");
    await click(trigger);
    await settle(6);
    return { ...b, card: screen().getByRole("dialog", { name: "Perfil" }) };
  }
  const menuOf = async (c: HTMLElement) => {
    await act(async () => fireEvent.pointerDown(within(c).getByRole("button", { name: "Mais" }), { button: 0 }));
    await settle(2);
    return within(screen().getByRole("menu", { name: "Mais" }))
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
  };

  test("beside the ⋯, round like it, it opens her computer in its dialog and closes the card", async () => {
    const { card: c } = await card();
    const button = within(c).getByRole("button", { name: "Abrir o computador da Ada" });
    expect(button.getAttribute("title")).toBe("Abrir o computador da Ada");
    expect(button.classList.contains("mcard__act")).toBe(true);
    expect(within(c).getByRole("button", { name: "Mais" }).classList.contains("mcard__act")).toBe(true);
    // First of the banner's buttons, the ⋯ last.
    expect(button.nextElementSibling?.getAttribute("aria-label") ?? "").toBe("Mais");
    await click(button);
    await settle(6);
    expect(screen().getByRole("dialog", { name: "Computador da Ada" })).toBeTruthy();
    expect(screen().queryByRole("dialog", { name: "Perfil" })).toBeNull();
  });

  test("the ⋯ lists Abrir o computador under Ver perfil, and it opens the dialog too", async () => {
    const { card: c } = await card();
    expect((await menuOf(c)).slice(0, 3)).toEqual(["Mensagem direta", "Ver perfil", "Abrir o computador"]);
    await click(
      within(screen().getByRole("menu", { name: "Mais" })).getByRole("menuitem", { name: "Abrir o computador" }),
    );
    await settle(6);
    expect(screen().getByRole("dialog", { name: "Computador da Ada" })).toBeTruthy();
  });

  test("nothing for whoever may not watch it, nor for a self-hosted agent with no computer yet", async () => {
    for (const o of [{ forbidden: true }, { machine: null }] satisfies Options[]) {
      const { card: c } = await card(o);
      expect(within(c).queryByRole("button", { name: "Abrir o computador da Ada" })).toBeNull();
      expect(await menuOf(c)).not.toContain("Abrir o computador");
      cleanup();
    }
  });

  test("the Cloud's agents have the workspace's computer: the button shows with no computer of their own", async () => {
    const { card: c } = await card({ setup: {}, machine: null });
    expect(within(c).getByRole("button", { name: "Abrir o computador da Ada" })).toBeTruthy();
  });
});

describe("what the agent keeps running (keep_running), in the dialog's head", () => {
  const HOLD = {
    id: "0193f6b4-1111-7000-8000-000000000001",
    agentId: ADA_ID,
    machineId: "machine-1",
    what: "Bot do Telegram",
    why: "responde o suporte",
    kind: "program" as const,
    since: new Date().toISOString(),
    until: null,
  };

  test("its count, then each line and its Stop in the menu; nothing when there is none", async () => {
    const d = await dialog({ holds: { holds: [HOLD], canStop: true } });
    const button = view().getByRole("button", { name: "Mantido rodando · 1" });
    // Radix menus open on pointer down.
    await act(async () => fireEvent.pointerDown(button, { button: 0, ctrlKey: false }));
    await settle(2);
    // Radix names the menu after its trigger.
    const menu = screen().getByRole("menu", { name: "Mantido rodando · 1" });
    expect(menu.textContent).toContain("Bot do Telegram");
    expect(menu.textContent).toMatch(/Ada · desde .+ · até parar/);
    await click(within(menu).getByRole("menuitem", { name: "Parar “Bot do Telegram”" }));
    expect(calls(d, "desktop.stopHold")).toEqual([[ORG_ID, ADA_ID, HOLD.id]]);
    cleanup();
    await dialog();
    expect(view().queryByRole("button", { name: /Mantido rodando/ })).toBeNull();
  });
});

describe("full screen's dock (ADR 0058 §19)", () => {
  const dock = () => document.querySelector(".cmp-dock") as HTMLElement;

  test("opened straight into full screen: the dock says whose computer it is, and leads back to the window or closes", async () => {
    const t = await dialog({ start: { full: true } });
    expect(box().classList.contains("is-full")).toBe(true);
    expect(dock().querySelector(".cmp-dock__name")?.textContent).toBe("Ada");
    // The head's buttons are the dock's now: no second way to full screen, one way out of it.
    expect(view().queryByRole("button", { name: "Tela cheia" })).toBeNull();
    await click(within(dock()).getByRole("button", { name: "Sair da tela cheia" }));
    expect(box().classList.contains("is-full")).toBe(false);
    expect(document.querySelector(".cmp-dock")).toBeNull();
    expect(t.closed()).toBe(0);
    cleanup();
    const again = await dialog({ start: { full: true } });
    await click(within(dock()).getByRole("button", { name: "Fechar" }));
    expect(again.closed()).toBe(1);
  });

  test("a dark island of one row and one height: the face fills its square, the name and its line on one line", async () => {
    await dialog({ start: { full: true } });
    // An island in the dark look whatever the app's, as the notice island is, over the screen's dark room.
    expect(dock().getAttribute("data-theme")).toBe("dark");
    expect(dock().querySelector(".cmp-dock__face > .ac-avatar")?.classList.contains("ac-avatar--fill")).toBe(true);
    // One line beside the face centres on it, as the buttons' words do: no rise to the face's top.
    expect(dock().querySelector(".cmp-dock__name b")?.classList.contains("ac-captop")).toBe(false);
    const buttons = [...dock().querySelectorAll("button")];
    // What to do says it in words, then the ways out, every one of the small buttons' height: no face nor arrow that
    // would need a guess.
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Mensagem",
      "Sair da tela cheia",
      "Fechar",
    ]);
    expect(buttons.filter((b) => !b.classList.contains("ac-btn--sm"))).toEqual([]);
    // The head's sky stays with the window's head: at the dock's height it drew only noise along its edge.
    expect(dock().querySelector(".cmp-strip")).toBeNull();
  });

  test("watching, the dock is whose computer and a message to the agent: one face, no word that only says it is live", async () => {
    // Atlas on the same computer is no second face: his own computer opens from his.
    await dialog({ atlas: true, start: { full: true } });
    expect(dock().querySelectorAll(".ac-avatar")).toHaveLength(1);
    expect(within(dock()).queryByRole("button", { name: "Abrir o computador do Atlas" })).toBeNull();
    // The screen moving says it is live and the name says whose: the line beside it is empty while the agent has it.
    expect(dock().querySelector(".cmp-dock__t")?.textContent).toBe("Ada");
    // No field kept open in the dock: one button with its words opens it.
    expect(within(dock()).queryByRole("textbox")).toBeNull();
    expect(within(dock()).getByRole("button", { name: "Mensagem" }).getAttribute("aria-haspopup")).toBe("dialog");
  });

  test("helping on the agent's page: the address bar over it says the site, the dock the agent's name alone", async () => {
    const mine = screenAsk({
      id: "h-page",
      screen: "browser",
      instructions: "Entrar no painel da loja",
      status: "active",
      controllerUserId: "u-walter",
      expiresAt: null,
    });
    const t = await dialog({
      handoff: mine,
      browser: true,
      desktop: { ...RUNNING, canControl: false },
      start: { full: true },
    });
    const url = "https://loja.example.com/entrar";
    await act(async () => t.sockets.realtime.last().open());
    await act(async () => t.sockets.realtime.last().push({ ...pageFrame, metadata: { ...pageFrame.metadata, url } }));
    await settle(2);
    expect(box().querySelector(".brw-ac.is-surface.is-control")).not.toBeNull();
    expect((box().querySelector(".brw-go input") as HTMLInputElement).value).toBe("loja.example.com/entrar");
    // Who asked is the request's line over the screen, and the dock's buttons say who holds it: beside the one face,
    // the name alone.
    expect(dock().querySelector(".cmp-dock__t")?.textContent).toBe("Ada");
    expect(dock().querySelectorAll(".ac-avatar")).toHaveLength(1);
  });

  test("someone else at the computer: the dock's one line says who, after the name", async () => {
    await dialog({
      start: { full: true },
      handoff: screenAsk({ kind: "takeover", status: "active", controllerUserId: "u-joao", expiresAt: null }),
    });
    expect(dock().querySelector(".cmp-dock__t")?.textContent).toBe("AdaJoão no controle");
    expect(dock().classList.contains("is-control")).toBe(false);
  });

  test("a message to the agent without leaving its screen: in its DM when it works nowhere this tab listens", async () => {
    const t = await dialog({ start: { full: true } });
    const opener = within(dock()).getByRole("button", { name: "Mensagem" });
    await click(opener);
    // A card over the dock, dark as the dock is (it lives on the page's floating layer, out of the dock's tree), its
    // field holding the focus.
    const card = screen().getByRole("dialog", { name: "Mensagem para Ada" });
    expect(card.getAttribute("data-theme")).toBe("dark");
    expect(dock().contains(card)).toBe(false);
    const field = within(card).getByRole("textbox", { name: "Mensagem para Ada" }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("enterkeyhint")).toBe("send");
    // Enter on an empty field sends nothing, and Enviar is off.
    expect((within(card).getByRole("button", { name: "Enviar" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await settle(2);
    expect(calls(t, "chat.post")).toEqual([]);
    // Shift+Enter is a new line, as in the chat's composer.
    await act(async () => fireEvent.change(field, { target: { value: "Use a conta de teste" } }));
    await act(async () => fireEvent.keyDown(field, { key: "Enter", shiftKey: true }));
    await settle(2);
    expect(calls(t, "chat.post")).toEqual([]);
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await settle(4);
    expect(calls(t, "dms.open")).toEqual([[ORG_ID, { agentId: ADA_ID }]]);
    expect(calls(t, "chat.post").map(([, , input]) => (input as { body: string }).body)).toEqual([
      "Use a conta de teste",
    ]);
    // Sent, the card closes and the focus goes back to its button; opened again, its field is empty.
    expect(screen().queryByRole("dialog", { name: "Mensagem para Ada" })).toBeNull();
    expect(document.activeElement).toBe(opener);
    await click(opener);
    expect((screen().getByRole("textbox", { name: "Mensagem para Ada" }) as HTMLTextAreaElement).value).toBe("");
  });

  test("closed with Esc, the message card keeps what was written for the next time", async () => {
    const t = await dialog({ start: { full: true } });
    const opener = within(dock()).getByRole("button", { name: "Mensagem" });
    await click(opener);
    const field = screen().getByRole("textbox", { name: "Mensagem para Ada" });
    await act(async () => fireEvent.change(field, { target: { value: "Ainda pensando" } }));
    await act(async () => fireEvent.keyDown(field, { key: "Escape" }));
    await settle(2);
    expect(screen().queryByRole("dialog", { name: "Mensagem para Ada" })).toBeNull();
    // The computer's window stays open under it: Esc closed the card alone.
    expect(dock()).not.toBeNull();
    expect(t.closed()).toBe(0);
    expect(calls(t, "chat.post")).toEqual([]);
    await click(opener);
    expect((screen().getByRole("textbox", { name: "Mensagem para Ada" }) as HTMLTextAreaElement).value).toBe(
      "Ainda pensando",
    );
  });

  test("in control the dock holds the hand-back row, the person being the one at work: no message to the agent", async () => {
    await dialog({
      start: { full: true },
      handoff: screenAsk({ kind: "takeover", status: "active", controllerUserId: "u-walter", expiresAt: null }),
    });
    expect(dock().classList.contains("is-control")).toBe(true);
    const foot = dock().querySelector(".cmp-dock__foot > .brw-ac__back") as HTMLElement;
    // Its buttons alone, no title: Devolver says who holds it. One line of words, the name, beside the one face.
    expect(dock().querySelector(".cmp-dock__t")?.textContent).toBe("Ada");
    expect(dock().querySelectorAll(".ac-avatar")).toHaveLength(1);
    expect(foot.querySelector(".brw-ac__say")).toBeNull();
    expect([...foot.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Deixar um recado", "Devolver"]);
    expect(within(dock()).queryByRole("textbox")).toBeNull();
    expect(within(dock()).queryByRole("button", { name: "Mensagem" })).toBeNull();
    // The note a field of the buttons' height, Enter handing back as it does in the bar under the screen.
    await click(within(foot).getByRole("button", { name: "Deixar um recado" }));
    const note = within(foot).getByRole("textbox", { name: "Recado para a Ada" });
    expect(note.tagName).toBe("INPUT");
    expect(note.classList.contains("ac-input--sm")).toBe(true);
    expect(document.activeElement).toBe(note);
  });

  test("in control of a request, every way in the dock is a button with its plate, the note's too", async () => {
    await dialog({
      start: { full: true },
      handoff: screenAsk({ status: "active", controllerUserId: "u-walter", expiresAt: null }),
    });
    const foot = dock().querySelector(".cmp-dock__foot > .brw-ac__back") as HTMLElement;
    const ways = [...foot.querySelectorAll("button")];
    expect(ways.map((b) => b.textContent)).toEqual(["Deixar um recado", "Não consegui", "Pronto"]);
    expect(ways.filter((b) => b.classList.contains("ac-btn--ghost") || b.classList.contains("ac-link"))).toEqual([]);
    // The hint over the bar stays the window's: the dock keeps its one row.
    expect(foot.querySelector(".brw-ac__hint")).toBeNull();
  });

  test("a note shaped like a password waits in the dock, said over it, the ways it offers plated as the rest", async () => {
    const t = await dialog({
      start: { full: true },
      handoff: screenAsk({ status: "active", controllerUserId: "u-walter", expiresAt: null }),
    });
    const foot = dock().querySelector(".cmp-dock__foot > .brw-ac__back") as HTMLElement;
    await click(within(foot).getByRole("button", { name: "Deixar um recado" }));
    const note = within(foot).getByRole("textbox", { name: "Recado para a Ada" });
    await act(async () => fireEvent.change(note, { target: { value: "Xk29pq7Lm" } }));
    await act(async () => fireEvent.keyDown(note, { key: "Enter" }));
    await settle(4);
    expect(calls(t, "browser.done")).toEqual([]);
    expect(within(dock()).getByRole("alert").textContent).toContain("Isso parece um código ou uma senha.");
    const ways = [...foot.querySelectorAll(".brw-ac__ways button")];
    expect(ways.map((b) => b.textContent)).toEqual(["Enviar mesmo assim"]);
    expect(ways[0]?.classList.contains("ac-btn--ghost")).toBe(false);
  });

  test("grown out of a card, its way out is back into it: the dialog closes, with no close of its own", async () => {
    const card = document.createElement("div");
    document.body.append(card);
    try {
      const t = await dialog({ start: { full: true, from: card } });
      expect(within(dock()).queryByRole("button", { name: "Fechar" })).toBeNull();
      await click(within(dock()).getByRole("button", { name: "Sair da tela cheia" }));
      expect(t.closed()).toBe(1);
    } finally {
      card.remove();
    }
  });

  test("grown out of a card no longer there, its way out is the window", async () => {
    const card = document.createElement("div");
    const t = await dialog({ start: { full: true, from: card } });
    await click(within(dock()).getByRole("button", { name: "Sair da tela cheia" }));
    expect(t.closed()).toBe(0);
    expect(box().classList.contains("is-full")).toBe(false);
  });
});

describe("full screen's night (ADR 0058 §19)", () => {
  /** The night's sky as the dialog draws it now: what the engine reads on its next frame. */
  const nightOf = (started: ReturnType<typeof spyOn<typeof sky, "startSky">>) => {
    const call = started.mock.calls.findLast(([canvas]) => canvas.classList.contains("ac-night"));
    return (call?.[1] as (() => SkyOptions) | undefined)?.();
  };

  test("full screen stands on the night, behind everything else there; the window has none", async () => {
    await dialog({ start: { full: true } });
    expect(box().querySelector(":scope > canvas.ac-night")).not.toBeNull();
    await click(
      within(document.querySelector(".cmp-dock") as HTMLElement).getByRole("button", { name: "Sair da tela cheia" }),
    );
    expect(box().querySelector(".ac-night")).toBeNull();
  });

  test("in the agent's color while she works or waits, graphite and still while the person holds her computer", async () => {
    const started = spyOn(sky, "startSky");
    try {
      await dialog({ start: { full: true } });
      const watching = nightOf(started);
      expect(watching?.still).toBe(false);
      expect(watching?.palette).not.toEqual(nightTones("graphite"));
      cleanup();
      await dialog({
        start: { full: true },
        handoff: screenAsk({ status: "active", controllerUserId: "u-walter", expiresAt: null }),
      });
      const held = nightOf(started);
      expect(held?.still).toBe(true);
      expect(held?.palette).toEqual(nightTones("graphite"));
      expect(held?.sprites).toBe(0);
    } finally {
      started.mockRestore();
    }
  });
});
