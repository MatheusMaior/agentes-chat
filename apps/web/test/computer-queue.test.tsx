import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ActiveRun, Agent, ComputerQueue, Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { biggerOfferShows } from "@/lib/bigger-computer";
import { STORAGE_KEYS } from "@/lib/storage";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// The stylesheet cases run a whole Vite build each. Under a full-suite load that passes 5 s, and the preload's longer
// default reaches only the first test file of a run.
setDefaultTimeout(30_000);

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const NOVA_ID = "00000000-0000-4000-8000-0000000000a7";
const RIO_ID = "00000000-0000-4000-8000-0000000000a8";
const in_ = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const click = (el: Element) => act(async () => fireEvent.click(el));
const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;
const turns = () => [...document.querySelectorAll<HTMLElement>(".cq-turn")];
/** A run with no words yet shows here, not as a block of its own. */
const thinking = () => document.querySelector(".ac-typing")?.textContent ?? "";
const orgEvent = (event: Record<string, unknown>) => ({ type: "event", scope: "org", event });
const atlasWaits = () => ({
  type: "agent.run",
  channelId: ENG_ID,
  threadId: null,
  agentId: ATLAS_ID,
  runId: "r-atlas",
  status: "waiting_input",
  computer: "queued",
});

function setup() {
  const state = seedState();
  const me = state.me?.user.id ?? "";
  const base = state.agents[0] as Agent;
  state.agents.push(
    { ...base, id: NOVA_ID, name: "Nova", handle: "nova" },
    { ...base, id: RIO_ID, name: "Rio", handle: "rio" },
  );
  state.channelMembers[ENG_ID]?.push({ type: "agent", id: NOVA_ID }, { type: "agent", id: RIO_ID });
  const api = createFakeApi(state);
  const machines = fakeMachinesOf.get(api);
  const studio = machines?.pair({
    name: "Studio",
    agents: [ADA_ID, ATLAS_ID, NOVA_ID, RIO_ID].map((id) => ({ id, name: id, handle: id })),
  });
  const machineId = studio?.id ?? "";
  const where = { channelId: ENG_ID, threadId: null };
  const queue: ComputerQueue = {
    machineId,
    name: "Studio",
    working: [
      {
        runId: "r-ada",
        agentId: ADA_ID,
        purpose: { kind: "agent", agentId: NOVA_ID },
        where,
        startedAt: in_(-6),
        estimatedEndAt: in_(2),
      },
    ],
    waiting: [
      {
        runId: "r-atlas",
        agentId: ATLAS_ID,
        purpose: { kind: "person", userId: me },
        where,
        people: true,
        position: 1,
        estimatedStartAt: in_(2),
        after: [ADA_ID],
      },
      {
        runId: "r-rio",
        agentId: RIO_ID,
        purpose: { kind: "agent", agentId: NOVA_ID },
        where,
        people: false,
        position: 2,
        estimatedStartAt: null,
        after: [ATLAS_ID],
      },
    ],
  };
  machines?.setQueue(queue);
  return { state, api, me, machines, queue };
}

const said = (over: Partial<Message>) =>
  ({
    id: "m-ask",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-joao" },
    body: "@atlas olha o deploy",
    mentionedAgentIds: [ATLAS_ID],
    agentRunId: null,
    meta: {},
    createdAt: new Date().toISOString(),
    ...over,
  }) as Message;

describe("a computer's line", () => {
  test("an agent's picture in it opens its details beside the conversation, and the dialog closes", async () => {
    const { api } = setup();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    await click(screen().getByRole("button", { name: "Computador · 2 aguardando" }));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Fila de Studio" });
    await click(within(dialog).getByRole("button", { name: "Perfil de Atlas" }));
    await settle(6);
    const panel = screen().getByRole("complementary", { name: "Perfil do Atlas" });
    expect(screen().queryByRole("dialog", { name: "Fila de Studio" })).toBeNull();
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  test("the header says who waits and opens the line in place: working now, in line, my request first", async () => {
    const { api } = setup();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const button = screen().getByRole("button", { name: "Computador · 2 aguardando" });
    await click(button);
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Fila de Studio" });
    const text = dialog.textContent ?? "";
    expect(text).not.toContain("começa em seguida");
    expect(text).toContain("Trabalhando agora · 1");
    expect(text).toContain("a pedido de Nova · #eng · 6 min");
    expect(text).toContain("faltam ~2 min");
    expect(text).toContain("Na fila · 2");
    expect(text).toContain("respondendo você · #eng");
    expect(text).toContain("começa em ~2 min");
    // No estimate behind the head: no time, never a made-up one.
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows.at(-1)?.textContent).not.toContain("~");
    const mine = rows.find((r) => r.hasAttribute("data-mine"));
    expect(mine?.textContent).toContain("Você vai primeiro");
    expect(mine?.textContent).toContain("Atlas");
    expect(text).toContain("Pessoas vão primeiro.");
  });

  test("the waiting agent's turn after my message says it is in line, and See queue opens the line", async () => {
    const { api, state, me } = setup();
    state.messages.push(
      said({
        author: { type: "person", id: me },
        receipts: {
          seenBy: [ATLAS_ID],
          pickedBy: [ATLAS_ID],
          handled: [{ agentId: ATLAS_ID, runId: "r-atlas", status: "waiting_input", computer: "queued" }],
          blocked: [],
        },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    // The receipt under my message keeps its words; the agent's turn is its own row, where "thinking" shows.
    const foot = row("m-ask").querySelector(".ac-msg__foot") as HTMLElement;
    expect(foot.textContent).toContain("Atlas está na fila");
    expect(foot.textContent).not.toContain("próximo");
    const [turn, ...more] = turns();
    expect(more).toEqual([]);
    expect(turn?.closest(".ac-receipt")).toBeNull();
    expect(turn?.querySelector(".ac-msg__avatar")).not.toBeNull();
    expect(turn?.textContent).toContain("Atlas");
    expect(turn?.textContent).toContain("Na fila · começa em seguida");
    expect(turn?.textContent).toContain("Você vai primeiro");
    await click(within(turn as HTMLElement).getByRole("button", { name: "Ver fila" }));
    await settle(4);
    expect(screen().getByRole("dialog", { name: "Fila de Studio" })).toBeTruthy();
  });

  test("every waiting turn says one line: its place when others are ahead, else that it starts soon; no estimate or stop", async () => {
    const { api, state, machines, queue } = setup();
    // Work on the computer the viewer may stop: the line still offers no way out of its own, See queue has the rows.
    machines?.setQueue({
      ...queue,
      working: queue.working.map((w) => ({ ...w, canStop: true })),
    });
    state.messages.push(
      said({
        body: "@atlas @rio confiram",
        mentionedAgentIds: [ATLAS_ID, RIO_ID],
        receipts: {
          seenBy: [ATLAS_ID, RIO_ID],
          pickedBy: [ATLAS_ID, RIO_ID],
          handled: [
            { agentId: ATLAS_ID, runId: "r-atlas", status: "waiting_input", computer: "queued" },
            { agentId: RIO_ID, runId: "r-rio", status: "waiting_input", computer: "queued" },
          ],
          blocked: [],
        },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    // Atlas is next with an estimate, Rio second behind it.
    const says = turns().map((t) => t.querySelector(".cq-turn__say")?.textContent);
    expect(says).toEqual(["Na fila · começa em seguida", "Na fila · 2º"]);
    for (const turn of turns()) {
      expect(turn.textContent).not.toMatch(/Computador cheio|memória|Depois de|minutos?\b|Parar/);
      expect(within(turn).queryByRole("button", { name: /^Parar/ })).toBeNull();
    }
  });

  test("the line offers my own computers to help", async () => {
    const { api, state, me, machines } = setup();
    const mac = machines?.pair({ name: "MacBook da Ana", pairedBy: { id: me, name: "Ana" } });
    machines?.setAiAccounts({
      accounts: [],
      computers: [
        {
          machineId: mac?.id ?? "",
          name: "MacBook da Ana",
          online: true,
          mine: true,
          canAdd: true,
          keys: true,
          brains: { claude_code: true, codex: false },
          own: { claude_code: { plan: "max" } },
        },
      ],
    });
    state.messages.push(
      said({
        author: { type: "person", id: me },
        receipts: {
          seenBy: [ATLAS_ID],
          pickedBy: [ATLAS_ID],
          handled: [{ agentId: ATLAS_ID, runId: "r-atlas", status: "waiting_input", computer: "queued" }],
          blocked: [],
        },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const [turn] = turns();
    await click(within(turn as HTMLElement).getByRole("button", { name: "Ver fila" }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Fila de Studio" });
    expect(dialog.textContent).toContain("Seus computadores");
    const own = within(dialog).getByRole("combobox", { name: "Como MacBook da Ana ajuda" });
    expect(own.textContent).toContain("Quando este estiver cheio ou fora");
    expect(dialog.querySelector(".cq-spill__name small")?.textContent).toContain("seu plano Claude Max");
    // Studio itself, and computers someone else connected, are never offered here.
    expect(within(dialog).queryAllByRole("combobox")).toHaveLength(1);
    await click(own);
    await settle(4);
    await click(screen().getByRole("option", { name: "Para os trabalhos dos meus agentes" }));
    await settle(4);
    const call = state.calls.find((c) => c.method === "devices.updateComputer");
    expect(call?.args.at(-1)).toEqual({ spill: { own: true, first: true } });
  });

  test("with the workspace's switch off, the line offers no computer: none would help", async () => {
    const { api, state, me, machines } = setup();
    machines?.pair({ name: "MacBook da Ana", pairedBy: { id: me, name: "Ana" } });
    await api.devices.setHelp(ORG_ID, false);
    state.messages.push(
      said({
        author: { type: "person", id: me },
        receipts: {
          seenBy: [ATLAS_ID],
          pickedBy: [ATLAS_ID],
          handled: [{ agentId: ATLAS_ID, runId: "r-atlas", status: "waiting_input", computer: "queued" }],
          blocked: [],
        },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const [turn] = turns();
    await click(within(turn as HTMLElement).getByRole("button", { name: "Ver fila" }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Fila de Studio" });
    expect(dialog.textContent).not.toContain("Seus computadores");
  });

  test("my request further back says its place, and nowhere that I go first", async () => {
    const { api, state, me, machines, queue } = setup();
    const [atlas, rio] = queue.waiting;
    if (!atlas || !rio) throw new Error("no line");
    machines?.setQueue({
      ...queue,
      waiting: [
        atlas,
        { ...atlas, runId: "r-nova", agentId: NOVA_ID, purpose: { kind: "person", userId: "u-joao" }, position: 2 },
        { ...rio, purpose: { kind: "person", userId: me }, people: true, position: 3 },
      ],
    });
    state.messages.push(
      said({
        body: "@rio confere",
        mentionedAgentIds: [RIO_ID],
        receipts: {
          seenBy: [RIO_ID],
          pickedBy: [RIO_ID],
          handled: [{ agentId: RIO_ID, runId: "r-rio", status: "waiting_input", computer: "queued" }],
          blocked: [],
        },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const foot = row("m-ask").querySelector(".ac-msg__foot") as HTMLElement;
    expect(foot.textContent).toContain("Rio está na fila");
    expect(foot.textContent).not.toContain("próximo");
    expect(turns()[0]?.querySelector(".cq-turn__say")?.textContent).toBe("Na fila · 3º");
    expect(turns()[0]?.textContent).not.toContain("Você vai primeiro");
    await click(screen().getByRole("button", { name: "Ver fila" }));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Fila de Studio" });
    expect(dialog.textContent).not.toContain("começa em seguida");
    const rows = within(dialog).getAllByRole("listitem");
    const chips = rows.filter((r) => r.textContent?.includes("Você vai primeiro"));
    expect(chips.map((r) => r.textContent)).toEqual([expect.stringContaining("Atlas")]);
  });

  test("two agents in line: one receipt line, a turn each, none repeating the receipt", async () => {
    const { api, state } = setup();
    state.messages.push(
      said({
        body: "@atlas @rio confiram",
        mentionedAgentIds: [ATLAS_ID, RIO_ID],
        receipts: {
          seenBy: [ATLAS_ID, RIO_ID],
          pickedBy: [ATLAS_ID, RIO_ID],
          handled: [
            { agentId: ATLAS_ID, runId: "r-atlas", status: "waiting_input", computer: "queued" },
            { agentId: RIO_ID, runId: "r-rio", status: "waiting_input", computer: "queued" },
          ],
          blocked: [],
        },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const foot = row("m-ask").querySelector(".ac-msg__foot") as HTMLElement;
    expect(foot.textContent?.match(/estão na fila/g)).toHaveLength(1);
    expect(turns().map((t) => t.querySelector(".ac-msg__head")?.textContent)).toEqual([
      expect.stringContaining("Atlas"),
      expect.stringContaining("Rio"),
    ]);
  });

  test("an agent's message that called several agents gets one strip: each agent's state, live", async () => {
    const { api, state, machines, queue } = setup();
    state.messages.push(
      said({
        author: { type: "agent", id: NOVA_ID },
        body: "@ada @atlas @rio cada um olha uma parte",
        mentionedAgentIds: [ADA_ID, ATLAS_ID, RIO_ID],
        agentRunId: "r-nova",
        receipts: {
          seenBy: [ADA_ID, ATLAS_ID, RIO_ID],
          pickedBy: [],
          handled: [
            { agentId: ADA_ID, runId: "r-ada", status: "running" },
            { agentId: ATLAS_ID, runId: "r-atlas", status: "waiting_input", computer: "queued" },
            { agentId: RIO_ID, runId: "r-rio", status: "waiting_input", computer: "queued" },
          ],
          blocked: [],
        },
      }),
    );
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    const strip = row("m-ask").querySelector(".cq-fan") as HTMLElement;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain("3 agentes chamados · 1 trabalhando · 2 na fila");
    const chips = [...strip.querySelectorAll(".cq-fan__chip")].map((c) => c.textContent);
    expect(chips).toEqual(["Ada trabalhando", "Atlas 1º", "Rio 2º"]);
    // One strip, no turn per agent in line.
    expect(turns()).toEqual([]);
    expect(within(strip).getByRole("button", { name: "Ver fila" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Computador · 2 aguardando" })).toBeTruthy();

    // Atlas got the computer: the line says so and everyone's app reads it again.
    const [atlas, rio] = queue.waiting;
    machines?.setQueue({
      ...queue,
      working: [
        ...queue.working,
        {
          runId: "r-atlas",
          agentId: ATLAS_ID,
          purpose: atlas?.purpose ?? { kind: "routine" },
          where: atlas?.where ?? { channelId: ENG_ID, threadId: null },
          startedAt: in_(0),
          estimatedEndAt: in_(3),
        },
      ],
      waiting: rio ? [{ ...rio, position: 1, after: [ADA_ID] }] : [],
    });
    await act(async () => socket.push(orgEvent({ type: "computer.queue", machineId: queue.machineId })));
    await settle(6);
    const live = row("m-ask").querySelector(".cq-fan") as HTMLElement;
    expect([...live.querySelectorAll(".cq-fan__chip")].map((c) => c.textContent)).toEqual([
      "Ada trabalhando",
      "Atlas trabalhando",
      "Rio 1º",
    ]);
    expect(screen().getByRole("button", { name: "Computador · 1 aguardando" })).toBeTruthy();
  });

  test("the dialog stays open as the line empties, live", async () => {
    const { api, machines, queue } = setup();
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    await click(screen().getByRole("button", { name: "Computador · 2 aguardando" }));
    await settle(4);
    machines?.setQueue({ ...queue, working: [], waiting: [] });
    await act(async () => socket.push(orgEvent({ type: "computer.queue", machineId: queue.machineId })));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Fila de Studio" });
    expect(dialog.textContent).toContain("Ninguém na fila");
    expect(screen().queryByRole("button", { name: /aguardando/ })).toBeNull();
  });

  test("in an agent's DM one Computer button says who waits, and the line goes on to the computer", async () => {
    const { api, machines, queue } = setup();
    localStorage.setItem(`${STORAGE_KEYS.dmSidebar}.u-walter.${ORG_ID}`, "0");
    const r = await renderApp(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    const header = document.querySelector(".channel__header") as HTMLElement;
    const computers = () => within(header).queryAllByRole("button", { name: /^Computador/ });
    expect(computers().map((b) => b.textContent)).toEqual(["Computador · 2 aguardando2"]);
    await click(computers()[0] as Element);
    await settle(4);
    const line = screen().getByRole("dialog", { name: "Fila de Studio" });
    await click(within(line).getByRole("button", { name: "Abrir o computador" }));
    await settle(6);
    expect(screen().queryByRole("dialog", { name: "Fila de Studio" })).toBeNull();
    expect(screen().getAllByRole("dialog").length).toBe(1);
    // Nobody waits: the plain Computer button, the one way to the computer.
    machines?.setQueue({ ...queue, working: [], waiting: [] });
    await act(async () => socket.push(orgEvent({ type: "computer.queue", machineId: queue.machineId })));
    await settle(6);
    // (Behind the computer's dialog, so read from the page itself.)
    const icon = header.querySelector(".dm-computer") as HTMLElement;
    expect(icon.getAttribute("aria-label")).toBe("Computador");
    // The icon alone, a header glyph like the others, its name in the kit's tip.
    expect(icon.textContent).toBe("");
    expect(icon.classList.contains("channel__icon")).toBe(true);
    expect(header.querySelector(".cq-btn")).toBeNull();
  });
});

test("the bigger computer's offer: one wait a day, never while Not now hides it", () => {
  const now = Date.now();
  expect(biggerOfferShows(null, "r-1", now)).toBe(true);
  // Shown today on another wait: not on this one, again on the same.
  expect(biggerOfferShows({ runId: "r-0", at: now - 3_600_000 }, "r-1", now)).toBe(false);
  expect(biggerOfferShows({ runId: "r-1", at: now - 3_600_000 }, "r-1", now)).toBe(true);
  expect(biggerOfferShows({ runId: "r-0", at: now - 86_400_000 }, "r-1", now)).toBe(true);
  const hidden = { runId: "r-0", at: now - 2 * 86_400_000, hiddenUntil: now + 1 };
  expect(biggerOfferShows(hidden, "r-1", now)).toBe(false);
  expect(biggerOfferShows({ ...hidden, hiddenUntil: now }, "r-1", now)).toBe(true);
});

describe("a bigger computer while agents wait for room", () => {
  /** A provider's computer, full, in a workspace its billing service offers a bigger one to. */
  function bigger(payer: { you: boolean; name: string | null }, waitedMin = 2, both = false) {
    const ctx = setup();
    ctx.state.authConfig = { ...ctx.state.authConfig, billingUrl: "https://billing.example.com" };
    ctx.state.limits = {
      members: { used: 2, limit: 5, payer },
      storage: { usedBytes: 0, limitBytes: null, ownStorage: false },
      uploads: { usedBytes24h: 0, limitBytesPerDay: null },
      biggerComputer: { cpus: 16, memoryGb: 32 },
    };
    ctx.machines?.setQueue({
      ...ctx.queue,
      full: true,
      waiting: ctx.queue.waiting.map((w) => ({ ...w, since: in_(-waitedMin) })),
    });
    ctx.state.messages.push(
      said({
        author: { type: "person", id: ctx.me },
        receipts: {
          seenBy: [ATLAS_ID],
          pickedBy: [ATLAS_ID],
          handled: [
            { agentId: ATLAS_ID, runId: "r-atlas", status: "waiting_input", computer: "queued" },
            ...(both
              ? [{ agentId: RIO_ID, runId: "r-rio", status: "waiting_input", computer: "queued" } as const]
              : []),
          ],
          blocked: [],
        },
      }),
    );
    return ctx;
  }
  const openLine = async () => {
    await click(screen().getByRole("button", { name: "Computador · 2 aguardando" }));
    await settle(4);
    return screen().getByRole("dialog", { name: "Fila de Studio" });
  };

  test("the payer reads it in the line and on the wait, and Not now hides the wait's link", async () => {
    const { api, me } = bigger({ you: true, name: null });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const [turn] = turns();
    expect(
      within(turn as HTMLElement).getByRole("button", { name: "Espere menos com um computador maior" }),
    ).toBeTruthy();
    await click(within(turn as HTMLElement).getByRole("button", { name: "Agora não" }));
    expect(within(turn as HTMLElement).queryByRole("button", { name: "Agora não" })).toBeNull();
    const seen = JSON.parse(localStorage.getItem(`${STORAGE_KEYS.biggerSeen}.${me}.${ORG_ID}`) ?? "{}");
    expect(seen.hiddenUntil).toBeGreaterThan(Date.now() + 13 * 86_400_000);
    const dialog = await openLine();
    expect(dialog.textContent).toContain("16 CPUs e 32 GB de memória");
    expect(within(dialog).getByRole("button", { name: "Ver o plano" })).toBeTruthy();
  });

  test("anyone else who manages billing asks the payer; a short wait shows no link", async () => {
    const { api } = bigger({ you: false, name: "Bia" }, 0.2);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const [turn] = turns();
    expect(turn?.textContent).not.toContain("computador maior");
    const dialog = await openLine();
    expect(dialog.textContent).toContain("Peça a Bia, que paga o plano.");
    expect(within(dialog).queryByRole("button", { name: "Ver o plano" })).toBeNull();
  });

  test("the payer's wait under a minute shows no link", async () => {
    const { api } = bigger({ you: true, name: null }, 0.5);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    expect(turns()[0]?.textContent).not.toContain("computador maior");
  });

  test("two waits on screen: the link shows on one, and Not now hides it on both", async () => {
    const { api } = bigger({ you: true, name: null }, 2, true);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const links = () => screen().queryAllByRole("button", { name: "Espere menos com um computador maior" });
    expect(turns()).toHaveLength(2);
    expect(links()).toHaveLength(1);
    await click(screen().getByRole("button", { name: "Agora não" }));
    expect(links()).toHaveLength(0);
  });

  test("nothing without a bigger computer to offer, or while the line waits on sign-ins alone", async () => {
    const { api, state, machines, queue } = bigger({ you: true, name: null });
    machines?.setQueue({ ...queue, full: false, waiting: queue.waiting.map((w) => ({ ...w, since: in_(-5) })) });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    expect(turns()[0]?.textContent).not.toContain("computador maior");
    expect((await openLine()).textContent).not.toContain("Um computador maior");
    expect(state.limits?.biggerComputer).toBeTruthy();
  });
});

describe("a wait in the conversation holds still", () => {
  const waitingReceipt = {
    seenBy: [ATLAS_ID],
    pickedBy: [ATLAS_ID],
    handled: [{ agentId: ATLAS_ID, runId: "r-atlas", status: "waiting_input" as const, computer: "queued" as const }],
    blocked: [],
  };
  const lineWithout = (q: ComputerQueue, runId: string) => ({
    ...q,
    waiting: q.waiting.filter((w) => w.runId !== runId),
  });

  test("two messages from one person to an agent in line show one wait, after the latest", async () => {
    const { api, state, me } = setup();
    const author = { type: "person" as const, id: me };
    state.messages.push(
      said({ author, receipts: waitingReceipt }),
      said({ id: "m-again", author, body: "?", mentionedAgentIds: [], receipts: waitingReceipt }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    expect(turns()).toHaveLength(1);
    const place = row("m-again").compareDocumentPosition(turns()[0] as HTMLElement);
    expect(place & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Each message keeps its own receipt, and they say the same.
    for (const id of ["m-ask", "m-again"])
      expect(row(id).querySelector(".ac-msg__foot")?.textContent).toContain("Atlas está na fila");
  });

  test("a second message arrives live: the wait stays one, and the message gets the same receipt", async () => {
    const { api, state, me } = setup();
    const author = { type: "person" as const, id: me };
    state.messages.push(said({ author, receipts: waitingReceipt }));
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    const message = said({ id: "m-again", author, body: "?", mentionedAgentIds: [] });
    const channelEvent = (event: Record<string, unknown>) => ({ type: "event", channelId: ENG_ID, event });
    await act(async () => {
      socket.push(channelEvent({ type: "message.created", channelId: ENG_ID, message }));
      socket.push(
        channelEvent({
          type: "agent.run.steered",
          channelId: ENG_ID,
          threadId: null,
          runId: "r-atlas",
          agentId: ATLAS_ID,
          messageId: "m-again",
          computer: "queued",
        }),
      );
    });
    await settle(6);
    expect(turns()).toHaveLength(1);
    expect(row("m-again").querySelector(".ac-msg__foot")?.textContent).toContain("Atlas está na fila");
    expect(thinking()).not.toContain("pensando");
  });

  test("a read of the line that lacks the run takes nothing away: the row stays, in plain words", async () => {
    const { api, state, machines, queue, me } = setup();
    state.messages.push(said({ author: { type: "person", id: me }, receipts: waitingReceipt }));
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    expect(turns()[0]?.textContent).toContain("Na fila · começa em seguida");

    machines?.setQueue(lineWithout(queue, "r-atlas"));
    await act(async () => socket.push(orgEvent({ type: "computer.queue", machineId: queue.machineId })));
    await settle(6);
    expect(turns()).toHaveLength(1);
    expect(turns()[0]?.textContent).toContain("Na fila · começa em seguida");

    machines?.setQueue(queue);
    await act(async () => socket.push(orgEvent({ type: "computer.queue", machineId: queue.machineId })));
    await settle(6);
    expect(turns()[0]?.textContent).toContain("Na fila · começa em seguida");
  });

  test("the run goes from thinking to the line: its wait shows before the line is read", async () => {
    const { api, state, machines, queue, me } = setup();
    machines?.setQueue(lineWithout(queue, "r-atlas"));
    state.messages.push(
      said({
        author: { type: "person", id: me },
        receipts: { ...waitingReceipt, handled: [{ agentId: ATLAS_ID, runId: "r-atlas", status: "running" }] },
      }),
    );
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event: atlasWaits() }));
    await settle(6);
    expect(turns()).toHaveLength(1);
    expect(turns()[0]?.textContent).toContain("Na fila · começa em seguida");
  });

  test("back on a hidden tab, the run asking the computer again: one wait, no thinking row", async () => {
    const { api, state, me, machines, queue } = setup();
    state.messages.push(said({ author: { type: "person", id: me }, receipts: waitingReceipt }));
    state.activeRuns = {
      [ENG_ID]: [
        {
          runId: "r-atlas",
          agentId: ATLAS_ID,
          channelId: ENG_ID,
          threadId: null,
          status: "waiting_input",
          triggerMessageId: "m-ask",
          startedAt: in_(-11),
          heartbeatAt: null,
          createdAt: in_(-11),
          pendingMessageIds: [],
          background: false,
        } as unknown as ActiveRun,
      ],
    };
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    expect(turns()).toHaveLength(1);
    machines?.setQueue(lineWithout(queue, "r-atlas"));
    const visible = Object.getOwnPropertyDescriptor(document, "visibilityState");
    const tab = (state: string) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const realNow = Date.now;
    await act(async () => tab("hidden"));
    Date.now = () => realNow() + 60_000;
    await act(async () => tab("visible"));
    await settle(8);
    Date.now = realNow;
    if (visible) Object.defineProperty(document, "visibilityState", visible);
    expect(turns()).toHaveLength(1);
    expect(thinking()).not.toContain("pensando");
  });

  const backOnTheTab = async () => {
    const visible = Object.getOwnPropertyDescriptor(document, "visibilityState");
    const tab = (state: string) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const realNow = Date.now;
    await act(async () => tab("hidden"));
    Date.now = () => realNow() + 60_000;
    await act(async () => tab("visible"));
    await settle(8);
    Date.now = realNow;
    if (visible) Object.defineProperty(document, "visibilityState", visible);
  };

  test("the computer took its turn while the tab was hidden: its live row comes back, the wait goes", async () => {
    const { api, state, machines, queue, me } = setup();
    const running = {
      ...waitingReceipt,
      handled: [{ agentId: ATLAS_ID, runId: "r-atlas", status: "running" as const }],
    };
    const asked = said({ author: { type: "person", id: me }, receipts: running });
    state.messages.push(asked);
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    const channelEvent = (event: Record<string, unknown>) => ({ type: "event", channelId: ENG_ID, event });
    const where = { channelId: ENG_ID, threadId: null, agentId: ATLAS_ID, runId: "r-atlas" };
    await act(async () => socket.push(channelEvent({ type: "agent.thinking", ...where })));
    await settle(4);
    expect(thinking()).toContain("pensando");
    await act(async () => socket.push(channelEvent(atlasWaits())));
    await settle(4);
    expect(turns()).toHaveLength(1);
    expect(thinking()).not.toContain("pensando");

    // Every event of the run starting is lost: only the reads say it.
    state.messages[state.messages.indexOf(asked)] = { ...asked, receipts: { ...running } };
    state.activeRuns = {
      [ENG_ID]: [
        {
          ...where,
          status: "running",
          triggerMessageId: "m-ask",
          startedAt: in_(-1),
          heartbeatAt: in_(0),
          createdAt: in_(-11),
          pendingMessageIds: [],
          background: false,
        } as unknown as ActiveRun,
      ],
    };
    machines?.setQueue(lineWithout(queue, "r-atlas"));
    await backOnTheTab();
    expect(turns()).toHaveLength(0);
    expect(thinking()).toContain("pensando");
  });

  test("a receipt that says the line beside the run's live row is no second row", async () => {
    const { api, state, me } = setup();
    const running = {
      ...waitingReceipt,
      handled: [{ agentId: ATLAS_ID, runId: "r-atlas", status: "running" as const }],
    };
    const author = { type: "person" as const, id: me };
    state.messages.push(said({ author, receipts: running }));
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(10);
    const channelEvent = (event: Record<string, unknown>) => ({ type: "event", channelId: ENG_ID, event });
    const where = { channelId: ENG_ID, threadId: null, agentId: ATLAS_ID, runId: "r-atlas" };
    const message = said({ id: "m-again", author, body: "?", mentionedAgentIds: [] });
    await act(async () => {
      socket.push(channelEvent({ type: "agent.thinking", ...where }));
      socket.push(channelEvent({ type: "message.created", channelId: ENG_ID, message }));
      // Read while it asked, told just after the computer took the turn.
      socket.push(channelEvent({ type: "agent.run.steered", ...where, messageId: "m-again", computer: "queued" }));
    });
    await settle(6);
    expect(thinking()).toContain("pensando");
    expect(turns()).toHaveLength(0);
  });
});

describe("an offline computer's note", () => {
  test("the time away is a pill on the author line, not in the card's text", async () => {
    const { api, state } = setup();
    const machineId = fakeMachinesOf.get(api)?.all()[0]?.id ?? "";
    fakeMachinesOf.get(api)?.setOutages({
      outages: [
        {
          machineId,
          name: "Studio",
          platform: "linux",
          offlineSince: new Date(Date.now() - 3 * 60_000).toISOString(),
          agents: [{ agentId: ADA_ID, name: "Ada", brain: "claude_code", waiting: { routines: 0, conversations: 1 } }],
          waitingRuns: 1,
        },
      ],
      targets: [],
    });
    state.messages.push(
      said({
        id: "m-wait",
        author: { type: "agent", id: ADA_ID },
        body: "Claude Code is offline.",
        mentionedAgentIds: [],
        meta: {
          bodyCode: "brain_unavailable",
          bodyParams: { brain: "Claude Code" },
          brainUnavailable: { brain: "claude_code", code: "machine_offline", machineId, agentId: ADA_ID },
        },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const pill = row("m-wait").querySelector(".ac-msg__head .cq-away");
    expect(pill?.textContent).toBe("Fora há 3 min");
    expect(row("m-wait").querySelector(".rq-open")?.textContent).not.toContain("3 min");
  });
});
