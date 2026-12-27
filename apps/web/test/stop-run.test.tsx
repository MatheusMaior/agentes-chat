import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { LiveRun } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import type { TFunction } from "i18next";
import { HOVER_OPEN_MS } from "@/components/ProfileCard";
import { runContext } from "@/components/StopRun";
import { createI18n } from "@/i18n";
import { requestAgentPanel } from "@/lib/agent-panel-ask";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { headerSearchBox, renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const ids = { threadId: null, runId: "r-live", agentId: ADA_ID };

const open = async (configure?: (s: ReturnType<typeof seedState>) => void) => {
  const state = seedState();
  configure?.(state);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  const ev = (event: Record<string, unknown>) =>
    act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
  return { state, ev, router: r.router };
};
const cancels = (state: ReturnType<typeof seedState>) => state.calls.filter((c) => c.method === "agents.cancelRun");
const esc = (from: Element | Window = window, init: KeyboardEventInit = {}) =>
  act(async () => fireEvent.keyDown(from, { key: "Escape", ...init }));
/** The line in the composer after a first Esc. */
const again = () => screen().queryByText("Aperte Esc de novo para parar a Ada");

describe("Parar is immediate", () => {
  test("the conversation's last row: its face in its aura, name and step, no stop of its own; the composer stops it", async () => {
    const { state, ev } = await open((s) => {
      const ada = s.agents.find((a) => a.id === ADA_ID);
      if (ada) (ada as { appearance?: unknown }).appearance = { color: "amber", accessory: "hat" };
    });
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(3);
    // At work it has no row of its own: the conversation's last row speaks for it, in its colour.
    const tail = document.querySelector(".working-tail") as HTMLElement;
    const aura = tail.querySelector(".ac-avatar--agent > .ac-aura") as HTMLElement;
    expect(aura.style.getPropertyValue("--aura-glow-l")).not.toBe("");
    expect(tail.querySelector(".ac-typing__text")?.textContent).toBe("Ada pensando…");
    // It is at the end already: nothing to go back to.
    expect(within(tail).queryByRole("button", { name: "Ver" })).toBeNull();
    await ev({ type: "agent.typing", ...ids });
    await settle(3);
    expect(tail.querySelector(".ac-typing__text")?.textContent).toBe("Ada escrevendo…");
    // The row only says what it does: the composer's stop is the one, one click, nothing asked.
    expect(within(tail).queryByRole("button", { name: "Parar" })).toBeNull();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Parar a Ada" })));
    await settle(2);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(cancels(state)).toHaveLength(1);
  });

  test("the send button turns into stop with an empty box; one click stops, nothing asked", async () => {
    const { state, ev } = await open();
    await ev({ type: "agent.run", ...ids, status: "running" });
    await ev({ type: "agent.typing", ...ids });
    await settle(2);
    const stop = screen().getByRole("button", { name: "Parar a Ada" });
    expect(stop.getAttribute("data-mode")).toBe("stop");
    await act(async () => fireEvent.click(stop));
    await settle(2);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(cancels(state)).toHaveLength(1);
  });

  for (const [where, from] of [
    ["the page", () => window],
    ["the composer", () => screen().getByRole("combobox", { name: /Mensagem para/ })],
  ] as const)
    test(`Esc from ${where}: the first says so beside its face, a held key is still one press, the second stops`, async () => {
      const { state, ev } = await open();
      await ev({ type: "agent.run", ...ids, status: "running" });
      await settle(2);
      const el = from();
      if (el instanceof HTMLElement) el.focus();
      await esc(el);
      await esc(el, { repeat: true });
      await settle(2);
      expect(again()?.closest(".ac-composer")?.querySelector("[role=status] .ac-avatar--agent")).toBeTruthy();
      expect(cancels(state)).toHaveLength(0);
      await esc(el);
      await settle(2);
      expect(screen().queryByRole("dialog")).toBeNull();
      expect(cancels(state)).toHaveLength(1);
      expect(again()).toBeNull();
    });

  test("two seconds after the first Esc the line is gone, and the next press only says it again", async () => {
    const { state, ev } = await open();
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(2);
    await esc();
    await act(() => new Promise((r) => setTimeout(r, 2100)));
    expect(again()).toBeNull();
    await esc();
    expect(again()).not.toBeNull();
    expect(cancels(state)).toHaveLength(0);
  });

  test("the first Esc is forgotten with the conversation left: back in it, one press stops nothing", async () => {
    const { state, ev, router } = await open();
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(2);
    await esc();
    expect(again()).not.toBeNull();
    const go = async (channelId: string) => {
      await act(() => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
      await settle(5);
    };
    await go(GENERAL_ID);
    await go(ENG_ID);
    // Listening again, the page hears of the run that still goes.
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(2);
    expect(screen().getByRole("button", { name: "Parar a Ada" })).toBeTruthy();
    expect(again()).toBeNull();
    await esc();
    await settle(2);
    expect(cancels(state)).toHaveLength(0);
  });

  test("where I only read, with no message box, the first Esc says so in its place and the second stops", async () => {
    const { state, ev } = await open((s) => {
      const eng = s.channels.find((c) => c.id === ENG_ID);
      if (eng) eng.can = { post: false, callAgents: true, manage: false };
    });
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(2);
    expect(document.querySelector(".ac-composer")).toBeNull();
    await esc();
    expect(again()?.closest("[role=status]")?.querySelector(".ac-avatar--agent")).toBeTruthy();
    expect(cancels(state)).toHaveLength(0);
    await esc();
    await settle(2);
    expect(cancels(state)).toHaveLength(1);
    expect(again()).toBeNull();
  });

  test("the first Esc was for one run: the next one that starts takes two of its own", async () => {
    const { state, ev } = await open();
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(2);
    await esc();
    await ev({ type: "agent.run", ...ids, runId: "r-next", status: "running" });
    await settle(2);
    await esc();
    expect(cancels(state)).toHaveLength(0);
    await esc();
    await settle(2);
    expect(cancels(state).map((c) => c.args[1])).toEqual(["r-next"]);
  });

  test("Esc that closes a card opened under the pointer stops nothing and goes no further; the next two stop", async () => {
    const { state, ev } = await open();
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(2);
    const box = screen().getByRole("combobox", { name: /Mensagem para/ });
    box.focus();
    const face = screen().getAllByRole("button", { name: "Perfil de Ada" })[0] as HTMLElement;
    await act(async () => fireEvent.pointerEnter(face, { pointerType: "mouse" }));
    await act(() => new Promise((r) => setTimeout(r, HOVER_OPEN_MS + 100)));
    await settle(2);
    const card = () => screen().queryByRole("dialog", { name: "Perfil" });
    expect(card()).not.toBeNull();
    expect(document.activeElement === box).toBe(true);
    // What the page's own Esc handlers (an inbox reply that closes) would see.
    const reached: string[] = [];
    const onKey = (e: KeyboardEvent) => reached.push(e.key);
    window.addEventListener("keydown", onKey);
    try {
      await act(async () => fireEvent.keyDown(box, { key: "Escape" }));
      await settle(2);
      expect(card()).toBeNull();
      expect(cancels(state)).toHaveLength(0);
      expect(reached).toEqual([]);
    } finally {
      window.removeEventListener("keydown", onKey);
    }
    await esc(box);
    await settle(2);
    expect(cancels(state)).toHaveLength(0);
    await esc(box);
    await settle(2);
    expect(cancels(state)).toHaveLength(1);
  });

  test("Esc in the conversation's search stops nothing, the second one neither", async () => {
    const { state, ev } = await open();
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(2);
    const search = headerSearchBox();
    search.focus();
    await act(async () => fireEvent.change(search, { target: { value: "login" } }));
    await settle(2);
    await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
    await settle(2);
    await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
    await settle(2);
    expect(cancels(state)).toHaveLength(0);
    // From the page itself, Esc still stops it.
    search.blur();
    await esc();
    await esc();
    await settle(2);
    expect(cancels(state)).toHaveLength(1);
  });

  test("Esc in a field of the agent's page in the panel stops nothing under it", async () => {
    const { state, ev } = await open();
    await ev({ type: "agent.run", ...ids, status: "running" });
    await act(async () => requestAgentPanel(ADA_ID, "instructions"));
    await settle(6);
    const panel = screen().getByRole("complementary", { name: "Perfil da Ada" });
    const field = panel.querySelector("input, textarea") as HTMLElement;
    field.focus();
    await act(async () => fireEvent.keyDown(field, { key: "Escape" }));
    await settle(2);
    expect(cancels(state)).toHaveLength(0);
    expect(screen().getByRole("complementary", { name: "Perfil da Ada" })).toBeTruthy();
  });

  test("typing while it works: ↵ joins, ⌘↵ / Ctrl↵ stops and sends, with no row of options above the box", async () => {
    const { state, ev } = await open();
    await ev({ type: "agent.run", ...ids, status: "running" });
    await settle(2);
    const box = screen().getByRole("combobox", { name: /Mensagem para/ });
    await act(async () => fireEvent.change(box, { target: { value: "olha o refresh" } }));
    expect(screen().queryByRole("radiogroup", { name: /Como mandar/ })).toBeNull();
    await act(async () => fireEvent.keyDown(box, { key: "Enter", ctrlKey: true }));
    await settle(3);
    const posts = state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as { steer?: string });
    expect(posts.at(-1)?.steer).toBe("now");
    await act(async () => fireEvent.change(box, { target: { value: "e o login" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await settle(3);
    const again = state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as { steer?: string });
    expect(again.at(-1)?.steer).toBeUndefined();
  });

  test("a member who may not stop it still stops and sends with ⌘↵ / Ctrl↵; there is no stop button", async () => {
    const { state, ev } = await open((s) => {
      const o = s.me?.organizations[0];
      if (o) o.role = "member";
    });
    // Someone else's message in the channel started it (not mine), on an agent owned by João.
    await ev({ type: "agent.run", ...ids, triggerMessageId: "m-1", status: "running" });
    await settle(2);
    expect(screen().queryByRole("button", { name: "Parar a Ada" })).toBeNull();
    const box = screen().getByRole("combobox", { name: /Mensagem para/ });
    await act(async () => fireEvent.change(box, { target: { value: "olha o refresh" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter", ctrlKey: true }));
    await settle(3);
    const posts = state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as { steer?: string });
    expect(posts.at(-1)?.steer).toBe("now");
    await esc();
    await esc();
    await settle(2);
    expect(cancels(state)).toHaveLength(0);
  });

  test("the context line: code for N min, a tool, writing, thinking", () => {
    const i18n = createI18n("pt-BR");
    const t = i18n.t.bind(i18n) as TFunction;
    const base: LiveRun = {
      runId: "r",
      agentId: "a",
      channelId: "c",
      threadId: "t",
      status: "thinking",
      startedAt: 0,
    };
    const call = (tool: string, code: boolean) => ({
      kind: "call" as const,
      id: "x",
      tool,
      connector: null,
      detail: null,
      code: code ? { language: "bash", source: "ls" } : null,
      output: [],
      running: true,
      since: 0,
    });
    expect(runContext(t, { ...base, work: [call("run_code", true)] }, 2 * 60_000)).toBe("rodando código há 2 min");
    expect(runContext(t, { ...base, status: "running" }, 1000)).toBe("escrevendo a resposta");
    expect(runContext(t, base, 10_000)).toBe("pensando há menos de 1 min");
  });
});
