import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type CallRecapCard, type CallRing, type Message } from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedDm, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle, showIn } from "./render";

/** An agent that calls a person (ADR 0298): its ring, what it leaves in the conversation, and the switches for it. */

afterEach(cleanup);

const ME = "u-walter";
const CALL = "call-ada";
const AT = new Date(NOW.getTime() - 60_000).toISOString();
const WORDS = "me liga quando o relatório ficar pronto";
const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(8);
};

/** My conversation with Ada, ending in what a call of hers left there. */
async function openLeft(
  meta: Record<string, unknown>,
  {
    calls = true,
    body = "O relatório está pronto. Posso enviar?",
    after = 0,
  }: { calls?: boolean; body?: string; after?: number } = {},
) {
  const state = seedState();
  const channelId = seedDm(state, { type: "agent", id: ADA_ID });
  if (calls) state.voiceCalls = fakeVoiceCalls();
  const message = (id: string, more: Partial<Message>) =>
    ({
      id,
      channelId,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: AT,
      ...more,
    }) as Message;
  const old = new Date(Date.parse(AT) - after * 60_000);
  state.messages.push(message("m-left", { meta, createdAt: old.toISOString() }));
  for (let n = 1; n <= after; n++)
    state.messages.push(
      message(`m-after-${n}`, { body: `Nota ${n}`, createdAt: new Date(old.getTime() + n * 60_000).toISOString() }),
    );
  const api = createFakeApi(state);
  // Opened from a link to the message, when it is on a page of older ones.
  const r = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}${after ? "?m=m-left" : ""}`, { api });
  await settle(8);
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  await settle(4);
  const row = () => document.querySelector<HTMLElement>('[data-message-id="m-left"]') as HTMLElement;
  return { r, api, state, channelId, row, line: () => row().previousElementSibling as HTMLElement, socket };
}
const missed = (more: Record<string, unknown> = {}, personId = ME) => ({
  callMissed: {
    v: 1,
    callId: CALL,
    from: { kind: "agent", id: ADA_ID, name: "Ada" },
    to: { kind: "person", id: personId, name: "Walter" },
    how: "missed",
    reason: "O relatório está pronto",
    ...more,
  },
  agentCall: { callId: CALL, personId },
});

test("a missed call of an agent: one line over its own message says when and why, with Call back and no second line", async () => {
  const { r, row, line, channelId } = await openLeft(missed({ words: WORDS }));
  expect(line().classList.contains("ac-eventpill")).toBe(true);
  expect(line().textContent).toBe(
    `Chamada perdida. O relatório está pronto${formatTime("pt-BR", AT)}Ligar de voltaNão me ligue mais por isso`,
  );
  expect(document.body.textContent?.match(/Chamada perdida/g)).toHaveLength(1);
  expect(row().textContent).toContain(`Você pediu: “${WORDS}”`);
  expect(row().textContent).toContain("Posso enviar?");
  await showIn(r.services, "de");
  expect(line().textContent).toContain("Verpasster Anruf. O relatório está pronto");
  await click(within(line()).getByRole("button", { name: "Zurückrufen" }));
  expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/call/${channelId}`);
});

test("a declined one says so, and claims no words nobody said", async () => {
  const { row, line } = await openLeft(missed({ how: "declined" }));
  expect(line().textContent).toContain("Chamada recusada. O relatório está pronto");
  expect(row().textContent).not.toContain("Você pediu");
});

test("Don't call me for this: one press, its Undo in the same place, and the other device's word", async () => {
  const { state, line, socket, channelId } = await openLeft(missed());
  const button = (name: string) => within(line()).getByRole("button", { name });
  await click(button("Não me ligue mais por isso"));
  expect(line().textContent).toContain("Sem mais ligações sobre issoDesfazer");
  await click(button("Desfazer"));
  expect(state.calls.filter((c) => c.method === "calls.closeAgentCall").map((c) => c.args)).toEqual([
    [CALL, true],
    [CALL, false],
  ]);
  const agentCall = { callId: CALL, personId: ME, closed: true };
  const event = { type: "agent_call.updated", channelId, threadId: null, messageId: "m-left", agentCall };
  await act(async () => socket.push({ type: "event", channelId, event }));
  await settle(4);
  expect(button("Desfazer")).toBeTruthy();
});

test("while the server answers, the button keeps the focus and takes no second press", async () => {
  const { api, state, line } = await openLeft(missed());
  let answers = () => {};
  const asked: unknown[][] = [];
  api.calls.closeAgentCall = (...args) => {
    asked.push(args);
    return new Promise<void>((done) => {
      answers = done;
    });
  };
  const button = (name: string) => within(line()).getByRole("button", { name });
  button("Não me ligue mais por isso").focus();
  await click(button("Não me ligue mais por isso"));
  expect(document.activeElement).toBe(button("Desfazer"));
  expect((button("Desfazer") as HTMLButtonElement).disabled).toBe(false);
  await click(button("Desfazer"));
  expect(asked).toHaveLength(1);
  await act(async () => answers());
  await settle(4);
  await click(button("Desfazer"));
  expect(asked).toHaveLength(2);
  expect(state.calls.some((c) => c.method === "calls.closeAgentCall")).toBe(false);
});

test("pressed on a page of older messages, which no cache update reaches, it stands there too", async () => {
  const { api, state, line } = await openLeft(missed(), { after: 220 });
  // A screen reader hears the words come in a region that was there before them.
  const said = () => line().querySelector('[role="status"]')?.textContent;
  expect(said()).toBe("");
  await click(within(line()).getByRole("button", { name: "Não me ligue mais por isso" }));
  expect(said()).toBe("Sem mais ligações sobre isso");
  // An Undo the server refuses leaves it closed.
  const { closeAgentCall } = api.calls;
  api.calls.closeAgentCall = async () => {
    throw new ApiError(429, "rate_limited", "Slow down");
  };
  await click(within(line()).getByRole("button", { name: "Desfazer" }));
  expect(said()).toBe("Sem mais ligações sobre isso");
  api.calls.closeAgentCall = closeAgentCall;
  await click(within(line()).getByRole("button", { name: "Desfazer" }));
  expect(said()).toBe("");
  expect(state.calls.filter((c) => c.method === "calls.closeAgentCall").map((c) => c.args)).toEqual([
    [CALL, true],
    [CALL, false],
  ]);
});

test("a call I answered that has no recap: a line of its own, with why, Call back and the same button", async () => {
  const { callMissed, agentCall } = missed({ how: "answered" });
  const { row } = await openLeft({
    bodyCode: "call_answered",
    notice: { kind: "call_answered" },
    callMissed,
    agentCall,
  });
  expect(row().classList.contains("ac-eventpill")).toBe(true);
  expect(row().textContent).toBe(
    `Chamada atendida. O relatório está pronto${formatTime("pt-BR", AT)}Ligar de voltaNão me ligue mais por isso`,
  );
  await click(within(row()).getByRole("button", { name: "Não me ligue mais por isso" }));
  expect(within(row()).getByRole("button", { name: "Desfazer" })).toBeTruthy();
});

test("refused by the server, it is as it was and says why", async () => {
  const { api, line } = await openLeft(missed());
  api.calls.closeAgentCall = async () => {
    throw new ApiError(429, "rate_limited", "Slow down");
  };
  await click(within(line()).getByRole("button", { name: "Não me ligue mais por isso" }));
  expect(within(line()).getByRole("button", { name: "Não me ligue mais por isso" })).toBeTruthy();
  expect(document.querySelector(".ac-toast")).not.toBeNull();
});

test("someone else's call, one from a server before the mark, and one with calls off offer only what they can do", async () => {
  const theirs = await openLeft(missed({ words: WORDS }, "u-joao"));
  expect(within(theirs.line()).queryAllByRole("button")).toEqual([]);
  expect(theirs.row().textContent).not.toContain("Você pediu");
  cleanup();
  const { agentCall: _, ...before } = missed();
  const older = await openLeft(before);
  expect(
    within(older.line())
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Ligar de volta"]);
  cleanup();
  const off = await openLeft(missed(), { calls: false });
  expect(
    within(off.line())
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Não me ligue mais por isso"]);
});

test("after a call I answered, its recap has the same button", async () => {
  const card: CallRecapCard = {
    v: 1,
    callId: CALL,
    title: "Ada",
    startedAt: AT,
    endedAt: AT,
    durationMs: 60_000,
    participants: [
      { kind: "person", id: ME, name: "Walter" },
      { kind: "agent", id: ADA_ID, name: "Ada" },
    ],
    actionItems: [],
    decisions: [],
    sections: [],
    words: 40,
    state: "posted",
  };
  const recap = { bodyCode: "call_recap", bodyParams: { name: "Ada" }, callRecap: card };
  const reason = "O relatório está pronto";
  const { row } = await openLeft({ ...recap, agentCall: { callId: CALL, personId: ME, reason } });
  // What "this" is.
  expect(row().textContent).toContain(reason);
  await click(within(row()).getByRole("button", { name: "Não me ligue mais por isso" }));
  expect(within(row()).getByRole("button", { name: "Desfazer" })).toBeTruthy();
  cleanup();
  const mine = await openLeft(recap);
  expect(within(mine.row()).queryByRole("button", { name: "Não me ligue mais por isso" })).toBeNull();
});

test("an agent rings: why it calls in place of where, and from another workspace its own face and that workspace", async () => {
  const state = seedState();
  state.voiceCalls = fakeVoiceCalls();
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  await settle(6);
  const rings = async (ring: Partial<CallRing>) => {
    const event = {
      type: "call.ring",
      ringId: crypto.randomUUID(),
      callId: crypto.randomUUID(),
      orgId: ORG_ID,
      orgName: "Acme",
      channelId: "dm-ada",
      kind: "dm",
      from: { kind: "agent", id: ADA_ID, name: "Ada", image: null },
      endsAt: new Date(Date.now() + 40_000).toISOString(),
      ...ring,
    };
    await act(async () => socket.push({ type: "event", scope: "user", event }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: /está ligando$/ });
    const said = [...dialog.querySelectorAll(".call-ring__words > *")].map((el) => el.textContent);
    const face = dialog.querySelector<HTMLElement>(".call-ring__face");
    // The dialog takes the focus, so what it says as it comes is its name and this.
    const read = document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent;
    expect(read).toBe(said.slice(1).join(". "));
    await click(within(dialog).getByRole("button", { name: "Recusar" }));
    return { said, face };
  };
  const reason = "Urgente: os pagamentos falham desde 14:10";
  expect((await rings({ reason })).said).toEqual(["Ada está ligando", reason]);
  // A server from before gives no reason: where the call is, as ever.
  expect((await rings({})).said).toEqual(["Ada está ligando", "Chamada de voz"]);
  const look = { color: "rose", eyes: "happy", accessory: "crown" };
  const rei = { kind: "agent" as const, id: "a-rei", name: "Rei", image: null };
  const north = { orgId: "00000000-0000-4000-8000-0000000000bb", orgName: "Northwind", reason };
  const away = await rings({ ...north, from: { ...rei, appearance: look } });
  expect(away.said).toEqual(["Rei está ligando", reason, "Chamada de voz em Northwind"]);
  const plain = await rings({ ...north, from: rei });
  expect(away.face?.getAttribute("style")).not.toBe(plain.face?.getAttribute("style"));
});

test("the switches for it show only where agents may call people", async () => {
  for (const agentCalls of [true, false]) {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls({ agentCalls });
    const r = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=brakes`, { api: createFakeApi(state) });
    await settle(8);
    const people = () => screen().queryByRole("switch", { name: "Pode ligar para as pessoas quando for urgente" });
    if (!agentCalls) {
      expect(screen().getByText("Agentes que pode chamar")).toBeTruthy();
      expect(people()).toBeNull();
    } else {
      expect(people()?.getAttribute("aria-checked")).toBe("true");
      await click(people() as HTMLElement);
      expect(people()?.getAttribute("aria-checked")).toBe("false");
    }
    r.unmount();
  }
});

test("the person's own switch is where the server says it", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const prefs = api.notifications.prefs;
  api.notifications.prefs = async (orgId) => {
    const known = await prefs(orgId);
    return { ...known, categories: [...known.categories, { id: "agentCalls", on: true }] };
  };
  await renderApp(`/org/${ORG_ID}/settings/notifications`, { api });
  await settle(8);
  await click(screen().getByRole("switch", { name: "Agentes podem me ligar quando for urgente" }));
  expect(state.calls.findLast((c) => c.method === "notifications.setPref")?.args).toEqual([
    ORG_ID,
    "agentCalls",
    false,
  ]);
});
