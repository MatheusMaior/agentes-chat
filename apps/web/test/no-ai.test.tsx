import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type {
  AgentBrain,
  AiAccounts,
  AiComputer,
  AiStatus,
  MachineAccount,
  MachineAccountKind,
  Message,
} from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { loadLocale } from "@/i18n";
import { addAi, aiSelect } from "./ai-picker";
import { accountRows, rowUses } from "./ai-rows";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  fakeMachinesOf,
  meWithRole,
  NOW,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { withNamed } from "./fakes/machines";
import { hintOf, shownText } from "./hint";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

type State = ReturnType<typeof seedState>;

/** Ada and Atlas: the ones listed have no AI; `any` as the organization's. */
const aiStatus = (any: boolean, ...without: string[]): AiStatus => ({
  any,
  agents: [ADA_ID, ATLAS_ID].map((agentId) =>
    without.includes(agentId) ? { agentId, state: "no_ai", reason: "no_key" } : { agentId, state: "ready" },
  ),
});

/** Ada's card in #eng: she can't answer Walter's message (`intent`: what Jev read in it). */
const card = (noAi: Record<string, unknown> = {}): Message => ({
  id: "m-noai",
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ADA_ID },
  body: "I can't answer yet: I have no AI connected.",
  mentionedAgentIds: [],
  agentRunId: "r-noai",
  meta: {
    bodyCode: "no_ai",
    noAi: { agentId: ADA_ID, forUserId: "u-walter", reason: "no_key", intent: "task", runId: "r-noai", ...noAi },
  },
  createdAt: NOW.toISOString(),
});

/** A plan thinks only for its owner's agents (ADR 0059 §3): these become Walter's, so he may connect his. */
const walters = (state: State, ...agentIds: string[]) => {
  for (const a of state.agents) if (agentIds.includes(a.id)) a.ownerUserId = "u-walter";
  return state;
};

const withCard = (noAi: Record<string, unknown> = {}, status = aiStatus(false, ADA_ID, ATLAS_ID)) => {
  const state = seedState({ aiStatus: status });
  state.messages.push(card(noAi));
  return state;
};

const open = async (state: State = seedState(), path = `c/${ENG_ID}`) => {
  const api = createFakeApi(state);
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  return { ...r, api, socket, state };
};
const push = (socket: { push: (f: unknown) => void }, event: Record<string, unknown>) =>
  act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
const click = async (el: HTMLElement, rounds = 4) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const calls = (state: State, method: string) => state.calls.filter((c) => c.method === method);
const banner = () => document.querySelector(".noai-banner") as HTMLElement | null;
const cardRow = () =>
  screen()
    .getAllByRole("article")
    .find((a) => a.querySelector(".rq-open, .rq-done")) as HTMLElement;
const dialog = (name: string | RegExp) => screen().queryByRole("dialog", { name });
/** The server's own computer, where Walter adds accounts. */
const SERVER: AiComputer = {
  machineId: "machine_1",
  name: "Servidor",
  online: true,
  mine: false,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
  shares: { claude_code: true, codex: true, key: true },
};
/** The computer's own sign-in isn't Walter's here: a plan signs in from the page. */
const noOwnSignIn = (api: ReturnType<typeof createFakeApi>) => {
  const brain = api.agents.brain;
  api.agents.brain = async (orgId, agentId) => ({ ...(await brain(orgId, agentId)), ownSignIn: false });
};
/** The receipt under my message with this text. */
const receiptOf = (text: string) =>
  screen()
    .getAllByRole("article")
    .find((a) => a.textContent?.includes(text))
    ?.querySelector(".ac-receipt") as HTMLElement;
/**
 * Connect for an agent of the person's own is the narrow dialog under the sky from every way in (ADR 0160, addendum):
 * what they already have first, then the choices behind "Conectar outra IA".
 */
const inBand = (box: HTMLElement) => box.querySelector(".arrival-hero") !== null;
/** In the narrow dialog, a new plan's steps: past what the person already has, if anything, its card. */
const toPlan = async (box: HTMLElement, name: string) => {
  const other = within(box).queryByRole("button", { name: "Conectar outra IA" });
  if (other) await click(other);
  await click(within(box).getByRole("button", { name: new RegExp(`^${name}`) }), 8);
};
/** Its sign-in window stubbed while `run` clicks it. */
const withPopup = async (run: () => Promise<void>) => {
  const realOpen = window.open;
  window.open = (() => ({ closed: false, opener: {}, location: { href: "" }, close: () => {} })) as never;
  try {
    await run();
  } finally {
    window.open = realOpen;
  }
};
/** An agent's own "Who thinks", where a no-AI notice about that one agent leads when it names no AI (ADR 0032 §5). */
const quemPensa = () =>
  screen()
    .getAllByRole("dialog")
    .find((d) => d.querySelector(".bd-foot")) as HTMLElement;
/** The title a dialog under the sky shows: its name follows the screen it is on. */
const screenOf = (d: HTMLElement) => d.querySelector(".arrival-lede__title")?.textContent ?? "";
/** The checks of "Quem usa?": each agent's name and whether it is checked, "Selecionar todos" aside. */
const checks = (d: HTMLElement) =>
  Object.fromEntries(
    [...d.querySelectorAll(".who-list__rows > label:not(.who-list__all)")].map((row) => [
      row.querySelector(".scope-row__text > span")?.textContent ?? "",
      row.querySelector('[role="checkbox"]')?.getAttribute("aria-checked") === "true",
    ]),
  );
/**
 * Connect an AI for one agent alone, where it still opens for one: once an agent is made with nothing to think with
 * (a no-AI notice about one agent opens its own "Who thinks" instead). A proposal with her handle stands for that: the
 * fake makes it her, and Connect opens for her as after "Criar".
 */
const withAsk = (state: State, agentId = ADA_ID) => {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent) throw new Error(`no agent ${agentId}`);
  state.proposalAi = "none";
  state.messages.push({
    id: `m-ask-${agentId}`,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "Proposed a new agent: server text",
    mentionedAgentIds: [],
    agentRunId: `r-ask-${agentId}`,
    meta: {
      bodyCode: "agent_proposal",
      bodyParams: { name: agent.name },
      actionCard: {
        kind: "agent_proposal",
        forUserId: "u-walter",
        params: {
          draft: {
            name: agent.name,
            handle: agent.handle,
            role: agent.role,
            instructions: agent.instructions,
            channelIds: [ENG_ID],
            access: [],
            ai: { kind: "none" },
          },
          why: "Server text.",
        },
        state: "pending",
        agentId: null,
        decidedByUserId: null,
        decidedAt: null,
        expiresAt: new Date(Date.now() + 20 * 3_600_000).toISOString(),
      },
    },
    createdAt: new Date(NOW.getTime() + 60_000).toISOString(),
  });
  return state;
};
/** That proposal's "Criar", by the name it is for: Connect opens for that agent alone. */
const connectFromAsk = (name = "Ada", rounds = 8) =>
  click(screen().getByRole("button", { name: `Criar ${name}` }), rounds);
const sendText = async (text: string) => {
  // The composer in Portuguese, or in German for the worst case.
  const box = screen().getByRole("combobox", { name: /Mensagem para|Nachricht an/ });
  await act(async () => fireEvent.change(box, { target: { value: text } }));
  await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
  await settle(4);
};

describe("no AI connected: above the composer", () => {
  test("the organization has none: everyone sees it in a channel with agents; Connect opens on Claude's sign-in for the first agent with no AI", async () => {
    const jev = { by: "jev", mine: "jev", model: null, noSmallModel: null } as const;
    const { api } = await open(
      walters(seedState({ aiStatus: { ...aiStatus(false, ADA_ID, ATLAS_ID), routing: jev } }), ADA_ID),
    );
    // The MacBook he connected, its Claude Code signed in there.
    fakeMachinesOf.get(api)?.setAiAccounts({
      accounts: [],
      computers: [
        {
          machineId: "machine_1",
          name: "MacBook",
          online: true,
          mine: true,
          canAdd: true,
          keys: true,
          brains: { claude_code: true, codex: true },
          own: { claude_code: { plan: "max" } },
        },
      ],
    });
    const shown = banner();
    // One line and Connect; that it can also be asked for in the chat is the line's ⓘ, named by its topic (the
    // line is a whole sentence). Jev is what understands that ask.
    expect(shownText(shown as HTMLElement)).toBe("Os agentes ainda não têm uma\u00a0IA.Conectar uma IA");
    expect(hintOf("Conectar uma IA", shown as HTMLElement).text).toBe(
      "Você também pode pedir no chat, como “usar meu plano do Claude”.",
    );
    await click(within(shown as HTMLElement).getByRole("button", { name: "Conectar uma IA" }), 6);
    // Ada alone is Walter's and has no AI (Atlas isn't his): her own dialog, never a team of one. What he may give her
    // already comes first (the workspace's key), a new one under it: then the AIs are the list.
    const first = dialog("Conectar uma IA para a Ada") as HTMLElement;
    expect(shownText(first)).not.toContain("sem IA");
    await click(within(first).getByRole("button", { name: "Conectar outra IA" }));
    for (const name of ["Claude", "ChatGPT", "Outro plano", "Chave de API", "Começar grátis"])
      expect(within(first).getByRole("button", { name: new RegExp(`^${name}`) })).toBeTruthy();
    await click(within(first).getByRole("button", { name: /^Claude/ }), 6);
    // The plan is for her, on the MacBook he connected.
    const panel = within(first).getByRole("region", { name: "Seu plano do Claude" });
    expect(within(panel).queryByRole("combobox", { name: "Agentes que usam este plano" })).toBeNull();
    expect(panel.textContent).toContain("A conta que os seus agentes dividem");
  });

  test("a channel with one agent of the person's: Connect for the whole team all the same, its other agents too", async () => {
    const state = walters(seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) }), ADA_ID, ATLAS_ID);
    state.channelMembers[ENG_ID] = (state.channelMembers[ENG_ID] ?? []).filter((m) => m.id !== ATLAS_ID);
    await open(state);
    await click(within(banner() as HTMLElement).getByRole("button", { name: "Conectar uma IA" }), 6);
    const team = dialog("Conectar uma IA para o time") as HTMLElement;
    expect(inBand(team)).toBe(true);
    expect(shownText(team)).toContain("2 agentes sem IA");
  });

  test("without Jev, nothing in the chat would understand the ask: no ⓘ", async () => {
    for (const routing of [undefined, { by: "rules", mine: "rules", model: null, noSmallModel: null } as const]) {
      await open(seedState({ aiStatus: { ...aiStatus(false, ADA_ID, ATLAS_ID), ...(routing ? { routing } : {}) } }));
      expect(shownText(banner() as HTMLElement)).toBe("Os agentes ainda não têm uma\u00a0IA.Conectar uma IA");
      expect(within(banner() as HTMLElement).queryByRole("button", { name: "Sobre Conectar uma IA" })).toBeNull();
      cleanup();
    }
  });

  test("the ready email's Connect your AI: the picker on Claude, with the computer said ready first; not from the banner", async () => {
    const state = walters(seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) }), ADA_ID);
    const api = createFakeApi(state);
    noOwnSignIn(api);
    fakeMachinesOf.get(api)?.setSetup({ state: "ready", machineId: "machine_1" });
    const { router } = await renderApp(`/org/${ORG_ID}?connect=ai`, { api });
    await settle(8);
    expect(router.state.location.search).toEqual({});
    // Ada, the only one of his with no AI. Claude is a card, and its steps say the computer is ready first.
    const first = dialog("Conectar uma IA para a Ada") as HTMLElement;
    await toPlan(first, "Claude");
    const panel = within(first).getByRole("region", { name: "Seu plano do Claude" });
    // Said to a screen reader only: the sign-in coming on says it to the eye.
    expect(panel.querySelector(".ac-visually-hidden[role=status]")?.textContent).toBe("O computador está pronto.");
    expect((within(first).getByRole("button", { name: "Entrar com Claude" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    // Opened from the banner, nothing just got ready: no word about it.
    await act(async () => fireEvent.keyDown(first, { key: "Escape" }));
    await act(async () =>
      router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } }),
    );
    await settle(6);
    await click(within(banner() as HTMLElement).getByRole("button", { name: "Conectar uma IA" }), 8);
    const hers = dialog("Conectar uma IA para a Ada") as HTMLElement;
    await toPlan(hers, "Claude");
    const again = within(hers).getByRole("region", { name: "Seu plano do Claude" });
    expect(again.textContent).not.toContain("está pronto");
  });

  test("an admin with no agent of their own: Adicionar IA, every choice in view, a plan's step offering a computer", async () => {
    await open(seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) }));
    await click(within(banner() as HTMLElement).getByRole("button", { name: "Conectar uma IA" }));
    const first = dialog("Adicionar IA") as HTMLElement;
    for (const name of ["Claude", "ChatGPT", "Chave de API"])
      expect((within(first).getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false);
    await click(within(first).getByRole("button", { name: "Claude" }));
    expect(first.textContent).toContain("As contas ficam num computador conectado. Conecte um seu primeiro.");
    expect(within(first).getByRole("button", { name: "Conectar um computador" })).toBeTruthy();
  });

  /** IA e uso, where the person was told to go, with no agent at all, and these computers and accounts. */
  type Machines = NonNullable<ReturnType<typeof fakeMachinesOf.get>>;
  const bare = async (
    ai: (machines: Machines) => Parameters<Machines["setAiAccounts"]>[0],
    seed?: (state: ReturnType<typeof seedState>) => void,
  ) => {
    const state = seedState({ aiStatus: { any: false, agents: [] } });
    state.agents = [];
    seed?.(state);
    const api = createFakeApi(state);
    const machines = fakeMachinesOf.get(api) as Machines;
    machines.setAiAccounts(ai(machines));
    await renderApp(`/org/${ORG_ID}/settings/keys`, { api });
    await settle(5);
    return { state, machines };
  };
  /** "Adicionar IA" there, on Claude's sign-in. */
  const bareClaude = async (...args: Parameters<typeof bare>) => {
    const made = await bare(...args);
    await click(screen().getByRole("button", { name: "Adicionar IA" }), 6);
    const box = dialog("Adicionar IA") as HTMLElement;
    await click(within(box).getByRole("button", { name: /^Claude/ }), 6);
    expect(screenOf(box)).toBe("Seu plano do Claude");
    return { ...made, box };
  };
  const CLAUDE_OF_MINE: Parameters<Machines["setAiAccounts"]>[0]["accounts"][number] = {
    id: "acct_1",
    kind: "claude_code",
    label: "Trabalho",
    email: "walter@example.com",
    plan: "max",
    status: "active",
    ownerId: "u-walter",
    ownerName: "Walter",
    mine: true,
    usedBy: [],
    usage: null,
    provider: null,
    keyHint: null,
    shared: true,
    machineId: "machine_1",
    computer: "Servidor",
  };
  const CLAUDE_CODE = { kind: "claude_code" as const, available: true, models: [], defaultModel: null };
  test("a workspace with no agent at all: a plan signs in for the agents to come, and its next step is one made with it", async () => {
    const { machineId: _, computer: __, ...account } = CLAUDE_OF_MINE;
    const { state, box } = await bareClaude(
      (machines) => {
        machines.endLogin("login_1", { state: "done", account });
        return { accounts: [], computers: [SERVER] };
      },
      (s) => {
        s.brainMachines = [{ machineId: "machine_1", name: "Servidor", online: true, options: [CLAUDE_CODE] }];
        s.newAgentSetup = { brain: "model", model: "claude-opus-5-5", key: null, contextTokens: null };
      },
    );
    await withPopup(() => click(within(box).getByRole("button", { name: "Entrar com Claude" }), 8));
    expect(calls(state, "machines.beginAccountLogin")[0]?.args.slice(0, 3)).toEqual([
      ORG_ID,
      "machine_1",
      "claude_code",
    ]);
    await settle(6);
    // Nobody to ask about: the account waits for the agents they create.
    expect(calls(state, "agents.setBrain")).toEqual([]);
    expect(screenOf(box)).toBe("Trabalho está conectada");
    expect(box.textContent).toContain("Os agentes que você criar pensam com ele.");
    await click(within(box).getByRole("button", { name: "Criar um agente com este plano" }), 8);
    // Over the workspace's last setup: a starting point of the list, then its AI and apps, then its card.
    const made = screen().getByRole("dialog", { name: "Criar agente" });
    await click(within(made).getAllByRole("option")[1] as HTMLElement, 4);
    await click(within(made).getByRole("button", { name: /^Continuar/ }), 4);
    await click(within(made).getByRole("button", { name: /^Criar / }), 8);
    const agentId = state.agents[0]?.id;
    expect(calls(state, "sandbox.setTarget").map((c) => c.args)).toEqual([[ORG_ID, agentId, "machine_1"]]);
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, agentId, { brain: "claude_code", account: "acct_1" }],
    ]);
  });

  test("no agent, and a Claude account of theirs already: on the list, one click from an agent made with it; adding is another sign-in", async () => {
    await bare(() => ({ accounts: [CLAUDE_OF_MINE], computers: [SERVER] }));
    await click(rowUses(accountRows()[0]), 6);
    const uses = screen().getByRole("dialog", { name: "Trabalho está conectada" });
    expect(uses.textContent).toContain("Os agentes que você criar pensam com ele.");
    await click(within(uses).getByRole("button", { name: "Criar um agente com este plano" }), 8);
    await click(within(screen().getByRole("dialog", { name: "Criar agente" })).getByRole("button", { name: "Fechar" }));
    await click(screen().getByRole("button", { name: "Adicionar IA" }), 6);
    const box = dialog("Adicionar IA") as HTMLElement;
    await click(within(box).getByRole("button", { name: /^Claude/ }), 6);
    // Claude's page would take the account already there: the step says which one, for another to sign in.
    expect(box.textContent).toContain("Você já tem Trabalho aqui.");
    expect(within(box).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
  });

  test("no agent, a plan connected, and no way to make agents: only Pronto", async () => {
    await bare(
      () => ({ accounts: [CLAUDE_OF_MINE], computers: [SERVER] }),
      (s) => meWithRole(s, ["manage_credentials"]),
    );
    await click(rowUses(accountRows()[0]), 6);
    const uses = screen().getByRole("dialog", { name: "Trabalho está conectada" });
    expect(within(uses).queryByRole("button", { name: "Criar um agente com este plano" })).toBeNull();
    await click(within(uses).getByRole("button", { name: "Pronto" }));
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("no agent, a key added: saved, and whom it reaches, with nobody to ask about", async () => {
    const { state } = await bare(() => ({ accounts: [CLAUDE_OF_MINE], computers: [SERVER] }));
    await click(screen().getByRole("button", { name: "Adicionar IA" }), 6);
    const box = dialog("Adicionar IA") as HTMLElement;
    await click(within(box).getByRole("button", { name: /^Chave de API/ }), 6);
    await act(async () =>
      fireEvent.change(within(box).getByPlaceholderText(/^sk-ant-/), {
        target: { value: `sk-ant-api03-${"x".repeat(40)}` },
      }),
    );
    await click(within(box).getByRole("button", { name: "Salvar chave" }), 10);
    expect(screenOf(box)).toBe(`Chave ${state.credentials.at(-1)?.label} salva`);
    expect(within(box).queryByRole("button", { name: "Criar um agente com este plano" })).toBeNull();
    await click(within(box).getByRole("button", { name: "Pronto" }));
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  /** Only Ana's own computer there. */
  const anasMac = (machines: Machines) => {
    const mac = machines.pair({ name: "MacBook da Ana", pairedBy: { id: "u-ana", name: "Ana Souza" } });
    return { accounts: [], computers: [{ ...SERVER, machineId: mac.id, name: "MacBook da Ana", canAdd: false }] };
  };

  test("no agent, and only someone else's computer: a computer of their own is the way on, or the key", async () => {
    const { box } = await bareClaude(anasMac);
    expect(box.textContent).toContain("Só Ana conecta um plano no MacBook da Ana.");
    // Both are the step's actions: the whole width of the card on a phone, one under the other.
    for (const name of ["Conectar meu computador", "Usar uma chave de API agora"]) {
      expect(within(box).getByRole("button", { name }).closest(".ai-panel__act")).not.toBeNull();
    }
    // Their own computer connects in place, over the plan's step.
    await click(within(box).getByRole("button", { name: "Conectar meu computador" }), 4);
    const pairing = screen().getByRole("dialog", { name: "Conectar um dispositivo" });
    await click(within(pairing).getByRole("button", { name: "Fechar" }), 4);
    expect(dialog("Seu plano do Claude")).toBe(box);
    await click(within(box).getByRole("button", { name: "Usar uma chave de API agora" }));
    expect(screenOf(box)).toBe("Adicionar uma chave de API");
  });

  test("no agent, only someone else's computer, and no key to add: Conectar meu computador is the step's only action", async () => {
    const { box } = await bareClaude(anasMac, (s) => meWithRole(s, ["create_agents", "pair_computers"]));
    expect(within(box).queryByRole("button", { name: "Usar uma chave de API agora" })).toBeNull();
    const mine = within(box).getByRole("button", { name: "Conectar meu computador" });
    // The step's own action: the whole width of the card on a phone.
    expect(mine.closest(".ai-panel__act")).not.toBeNull();
  });

  test("no agent, only someone else's computer, and no way to connect one: no Conectar meu computador", async () => {
    const { box } = await bareClaude(anasMac, (s) => {
      meWithRole(s, ["create_agents"]);
      for (const role of s.roles ?? []) role.permissions = role.permissions.filter((p) => p !== "pair_computers");
    });
    expect(box.textContent).toContain("Só Ana conecta um plano no MacBook da Ana.");
    expect(within(box).queryByRole("button", { name: "Conectar meu computador" })).toBeNull();
  });

  test("no agent, and the server's own computer just added: it connects, its steps waiting, never a blank name", async () => {
    const { box } = await bareClaude((machines) => {
      // Made with the workspace before the runner here got its token (ADR 0060 §3): no name yet, never seen.
      const host = machines.pair({
        name: "",
        kind: "host",
        online: false,
        lastSeenAt: null,
        pairedBy: null,
        createdAt: new Date().toISOString(),
      });
      return { accounts: [], computers: [{ ...SERVER, machineId: host.id, name: "", online: false }] };
    });
    expect(box.textContent).toContain("O computador deste servidor conecta em até um minuto.");
    expect(box.textContent).not.toContain("está offline");
    expect(within(box).queryByRole("button", { name: "Usar uma chave de API agora" })).toBeNull();
    // The sign-in's steps stay in view, off until it connects.
    expect((within(box).getByRole("button", { name: /Entrar com Claude/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a DM with an agent that has none says so for that agent; an organization with AI shows nothing in channels", async () => {
    const state = seedState({ aiStatus: aiStatus(true, ADA_ID) });
    await open(state, `dm/agent/${ADA_ID}`);
    expect(banner()?.textContent).toContain("Ada não vai responder porque não tem uma IA\u00a0conectada.");
    cleanup();
    await open(seedState({ aiStatus: aiStatus(true, ADA_ID) }));
    expect(banner()).toBeNull();
  });

  test("an agent's DM: Connect opens its own Who thinks, others of the viewer's waiting or not; Connect stays the team's", async () => {
    const both = () => walters(seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) }), ADA_ID, ATLAS_ID);
    for (const state of [both(), walters(seedState({ aiStatus: aiStatus(true, ADA_ID) }), ADA_ID, ATLAS_ID)]) {
      await open(state, `dm/agent/${ADA_ID}`);
      await click(within(banner() as HTMLElement).getByRole("button", { name: "Conectar" }), 8);
      // Her own "Who thinks", beside the conversation, its account list open: never Connect's dialog.
      expect(dialog("Conecte uma IA para o seu time pensar")).toBeNull();
      expect(dialog("Conectar uma IA para a Ada")).toBeNull();
      expect(screen().getByRole("dialog", { name: "Quem pensa pela Ada" })).toBeTruthy();
      cleanup();
    }
    // The agents' own "Connect an AI" card for her, Atlas without one too: one sign-in is offered for both, and the
    // For can narrow it to Ada.
    await open(withAsk(both()));
    await connectFromAsk("Ada", 6);
    const team = dialog("Conecte uma IA para o seu time pensar") as HTMLElement;
    const whom = within(team).getByRole("group", { name: "Agentes que usam este plano" });
    expect(
      within(whom)
        .getByRole("button", { name: /^Todos os agentes/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(whom).getByRole("button", { name: /^Ada/ }).getAttribute("aria-pressed")).toBe("false");
    // Each card is its title and an ⓘ, no line under it: whom it covers is the card's description, one per line.
    expect(whom.querySelectorAll(".ac-option__desc")).toHaveLength(0);
    expect(whom.querySelectorAll(".ac-hint")).toHaveLength(2);
    const [all, ada] = within(whom).getAllByRole("button");
    expect(all?.getAttribute("aria-description")).toBe("Ada · Dev\nAtlas · Ops");
    expect(ada?.getAttribute("aria-description")).toBe("Dev");
    for (const name of ["Claude", "ChatGPT", "Outro plano", "Começar grátis"])
      expect(within(team).getByRole("button", { name: new RegExp(`^${name}`) })).toBeTruthy();
    cleanup();
    // The channel's notice, with no AI anywhere, is for the whole team: both on one line, and the way to pick.
    await open(both());
    await click(within(banner() as HTMLElement).getByRole("button", { name: "Conectar uma IA" }), 6);
    const any = dialog("Conectar uma IA para o time") as HTMLElement;
    expect(shownText(any.querySelector(".arrival-forline") as HTMLElement)).toBe("2 agentes sem IAEscolher");
  });

  test("All agents from one agent's card are the same agents on the first screen and in the plan's panel, the right hand aside", async () => {
    // As a workspace is after its agents were made: the right hand first, on no computer, then two agents on one.
    const state = walters(seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) }), ADA_ID, ATLAS_ID);
    withRightHand(state);
    state.agents.unshift(state.agents.pop() as (typeof state.agents)[number]);
    state.aiStatus?.agents.push({ agentId: state.agents[0]?.id ?? "", state: "no_ai", reason: "no_key" });
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.pair({
      id: "machine_1",
      name: "MacBook",
      agents: [
        { id: ADA_ID, name: "Ada", handle: "ada" },
        { id: ATLAS_ID, name: "Atlas", handle: "atlas" },
      ],
    });
    withAsk(state, ATLAS_ID);
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    await act(async () => r.sockets.last().open());
    await settle(2);
    await connectFromAsk("Atlas", 8);
    const box = screen().getByRole("dialog");
    const whom = within(box).getByRole("group", { name: "Agentes que usam este plano" });
    // The conversation's agent leads, the right hand isn't one of them.
    expect(
      within(whom)
        .getByRole("button", { name: /^Todos os agentes/ })
        .getAttribute("aria-description"),
    ).toBe("Atlas · Ops\nAda · Dev");
    await click(within(box).getByRole("button", { name: /^Claude/ }), 8);
    // The plan's panel signs in for both, one at a time, the conversation's agent first: whose turn in words, their
    // faces in order, and the sign-in as the dialog's own action.
    const steps = screen().getByRole("dialog");
    expect(steps.textContent).toContain("Entre no Claude para o Atlas");
    expect([...steps.querySelectorAll(".ai-strip__face")].map((li) => li.getAttribute("title"))).toEqual([
      "Atlas",
      "Ada",
    ]);
    expect(within(steps).getByRole("button", { name: "Entrar no Claude" })).toBeTruthy();
  });

  test("the agent's page: 'No AI' by its name opens its Who thinks, never Connect", async () => {
    await open(seedState({ aiStatus: aiStatus(true, ADA_ID) }), `agents/${ADA_ID}`);
    await click(screen().getByRole("button", { name: "Sem IA" }), 8);
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    expect(screen().getByRole("dialog", { name: "Quem pensa pela Ada" })).toBeTruthy();
  });

  test("the agent's page: who it thinks with says no AI too, not the model it's set to, and connects one", async () => {
    await open(seedState({ aiStatus: aiStatus(true, ADA_ID) }), `agents/${ADA_ID}`);
    const work = screen().getByRole("region", { name: "Como trabalha" });
    const brain = within(work).getByRole("button", { name: /^Pensa com/ });
    expect(brain.querySelector(".ac-setrow__value")?.textContent).toBe("Sem IA");
    expect(brain.querySelector(".ac-setrow__status")?.textContent).toBe("Conectar uma IA");
    expect(work.textContent).not.toContain("Pela API");
    // Who may change her AI adds one in her Who thinks, right here.
    await click(brain, 6);
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    expect(screen().getByRole("dialog", { name: "Quem pensa pela Ada" })).toBeTruthy();
    cleanup();
    await open(seedState({ aiStatus: aiStatus(true, ATLAS_ID) }), `agents/${ADA_ID}`);
    // Another agent without one: hers is her model, on the key she thinks with.
    const hers = screen().getByRole("region", { name: "Como trabalha" }).textContent;
    expect(hers).toContain("Claude Sonnet 5.5");
    expect(hers).toContain("Claude da Acme");
    expect(hers).not.toContain("Sem IA");
  });

  test("the agent's page: its account signed out names it, with Sign in again for whose it is; another thinking says so", async () => {
    const signedOut = { accountId: "acc-1", label: "Trabalho", machineId: "m-1", ownerUserId: "u-walter" };
    const status = (via?: string): AiStatus => ({
      any: true,
      agents: [
        via
          ? { agentId: ADA_ID, state: "ready", signedOut: { ...signedOut, ownerUserId: "u-joao", via } }
          : { agentId: ADA_ID, state: "no_ai", reason: "not_signed_in", signedOut },
      ],
    });
    const lineOf = (text: string) =>
      screen()
        .getAllByRole("status")
        .find((e) => e.textContent?.replace(/\s/g, " ").includes(text)) as HTMLElement;
    const state = walters(seedState({ aiStatus: status() }), ADA_ID);
    const api = createFakeApi(state);
    const trabalho: AiAccounts["accounts"][number] = {
      id: "acc-1",
      kind: "claude_code",
      label: "Trabalho",
      email: "walter@example.com",
      plan: "max",
      status: "signed_out",
      ownerId: "u-walter",
      ownerName: "Walter",
      mine: true,
      usedBy: ["Ada"],
      usedByIds: [ADA_ID],
      usage: null,
      provider: null,
      keyHint: null,
      machineId: SERVER.machineId,
      computer: SERVER.name,
    };
    fakeMachinesOf.get(api)?.setAiAccounts({ accounts: [trabalho], computers: [SERVER] });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(6);
    const line = lineOf("Ada não consegue pensar: o login de Trabalho acabou.");
    await click(within(line).getByRole("button", { name: "Entrar de novo" }), 8);
    // That account's sign-in at once, nothing else asked.
    const again = screen().getByRole("dialog", { name: "Entrar de novo no Claude" });
    expect(again.textContent).toContain("Trabalho");
    expect(within(again).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
    cleanup();

    // Disconnected meanwhile: a new one, in the same place.
    await open(walters(seedState({ aiStatus: status() }), ADA_ID), `agents/${ADA_ID}`);
    await click(
      within(lineOf("Ada não consegue pensar: o login de Trabalho acabou.")).getByRole("button", {
        name: "Entrar de novo",
      }),
      8,
    );
    expect(screen().getByRole("dialog", { name: "Adicionar IA" })).toBeTruthy();
    cleanup();

    // João's account, another thinking for her meanwhile: the line alone.
    await open(seedState({ aiStatus: status("Pessoal") }), `agents/${ADA_ID}`);
    const via = lineOf("O login de Trabalho acabou: Ada pensa com Pessoal por enquanto.");
    expect(within(via).queryByRole("button")).toBeNull();
  });

  test("the agent's page, for an agent of the person's on Codex: its row and 'No AI' open her Who thinks, where an AI is added", async () => {
    const state = walters(seedState({ aiStatus: aiStatus(true, ADA_ID) }), ADA_ID);
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.brain = { kind: "codex", model: null };
    await open(state, `agents/${ADA_ID}`);
    const work = screen().getByRole("region", { name: "Como trabalha" });
    await click(within(work).getByRole("button", { name: /^Pensa com/ }), 6);
    const cell = screen().getByRole("dialog", { name: "Quem pensa pela Ada" });
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    // "Adicionar IA", in its place: ChatGPT's steps, never Claude's; Back leads to her Who thinks again.
    const add = await addAi(cell);
    await click(within(add).getByRole("button", { name: /^ChatGPT/ }), 6);
    expect(screenOf(add)).toBe("Seu plano do ChatGPT");
    await click(within(add).getByRole("button", { name: "Voltar" }), 6);
    await click(within(add).getByRole("button", { name: "Voltar" }), 6);
    const again = screen().getByRole("dialog", { name: "Quem pensa pela Ada" });
    await click(within(again).getAllByRole("button", { name: "Fechar" })[0] as HTMLElement, 6);
    expect(screen().queryByRole("dialog")).toBeNull();
    await click(screen().getByRole("button", { name: "Sem IA" }), 8);
    expect(screen().getByRole("dialog", { name: "Quem pensa pela Ada" })).toBeTruthy();
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
  });
});

describe("the agent's no-AI card", () => {
  test("its computer with no such CLI, or no computer: the card says that, not that it has no AI", async () => {
    await open(withCard({ reason: "cli_missing" }));
    expect(cardRow().textContent).toContain(
      "Ada não vai responder: o programa da IA não está instalado no computador.",
    );
    expect(cardRow().textContent).not.toContain("não tem uma IA");
    expect(within(cardRow()).getByRole("button", { name: "Conectar" })).toBeTruthy();
  });

  test("the right hand at its model's own limit names the model, with the way to an API key", async () => {
    await open(withCard({ reason: "model_limit", model: "Kimi K2" }));
    expect(cardRow().textContent).toContain(
      "Ada não consegue responder agora: o Kimi K2 chegou ao limite dele no plano. Os outros modelos do plano continuam funcionando.",
    );
    expect(cardRow().textContent).not.toContain("o plano chegou ao limite");
    expect(within(cardRow()).getByRole("button", { name: "Usar uma chave de API" })).toBeTruthy();
  });

  test("a key saved for her: Quem usa? asks who, her checked; Selecionar todos takes her owner's other agent too, Desfazer both back", async () => {
    const state = walters(withCard({ intent: "api_key" }), ADA_ID, ATLAS_ID);
    for (const a of state.agents) if (a.id === ATLAS_ID) a.hasCredential = false;
    await open(state);
    await click(within(cardRow()).getByRole("button", { name: "Conectar" }), 8);
    const d = dialog("Adicionar uma chave de API") as HTMLElement;
    await act(async () =>
      fireEvent.change(within(d).getByPlaceholderText(/^sk-ant-/), {
        target: { value: `sk-ant-api03-${"x".repeat(40)}` },
      }),
    );
    await click(within(d).getByRole("button", { name: "Salvar chave" }), 10);
    const saved = state.credentials.at(-1);
    expect(screenOf(d)).toBe(`Quem usa ${saved?.label}?`);
    expect(checks(d)).toMatchObject({ Ada: true, Atlas: false });
    await click(within(d).getByRole("checkbox", { name: /^Selecionar todos/ }));
    expect(checks(d)).toMatchObject({ Ada: true, Atlas: true });
    await click(within(d).getByRole("button", { name: "Usar em 2 agentes" }), 10);
    const put = calls(state, "agents.applySetup").at(-1)?.args[1] as { setup: unknown; agentIds: string[] };
    expect(put.agentIds.toSorted()).toEqual([ADA_ID, ATLAS_ID].toSorted());
    expect(put.setup).toMatchObject({ brain: "model", accountOnly: true });
    expect(screen().queryByRole("dialog")).toBeNull();
    // Undo, on the toast: both as they were.
    expect(screen().getByText(`2 agentes agora pensam com ${saved?.label}.`)).toBeTruthy();
    await click(screen().getByRole("button", { name: "Desfazer" }), 10);
    expect(screen().queryByText(`2 agentes agora pensam com ${saved?.label}.`)).toBeNull();
  });

  test("in place of its text, with Connect at the step the message asked for; a key saved there and used by her answers by itself", async () => {
    const state = withCard({ intent: "api_key", provider: "openai" });
    await open(state);
    const row = cardRow();
    expect(row.textContent).toContain("Ada não vai responder porque não tem uma IA\u00a0conectada.");
    // The pill is that line and Connect, even for whoever asked: nothing under it.
    expect(row.querySelector(".rq-open__below")).toBeNull();
    expect(row.textContent).not.toContain("Depois de conectar");
    expect(row.textContent).not.toContain("Ainda não consigo responder");
    await click(within(row).getByRole("button", { name: "Conectar" }), 8);
    // "Adicionar IA" on the key the message asked for, its maker picked: never Connect's dialog.
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    const d = dialog("Adicionar uma chave de API") as HTMLElement;
    expect(within(d).getByRole("combobox", { name: "Provedor" }).textContent).toContain("OpenAI");
    await act(async () =>
      fireEvent.change(within(d).getByPlaceholderText("sk-…"), {
        target: { value: `sk-proj-${"x".repeat(40)}` },
      }),
    );
    await click(within(d).getByRole("button", { name: "Salvar chave" }), 10);
    expect(calls(state, "agents.addCredential")[0]?.args[1]).toMatchObject({
      provider: "openai",
      apiKey: "[redacted]",
    });
    // Who uses it: she starts checked, and her message is answered by itself once she thinks with it.
    expect(checks(d).Ada).toBe(true);
    expect(calls(state, "chat.answerNow")).toEqual([]);
    state.aiStatus = aiStatus(true);
    await click(within(d).getByRole("button", { name: "Usar em 1 agente" }), 10);
    expect(calls(state, "agents.applySetup").at(-1)?.args[1]).toMatchObject({
      setup: { brain: "model", key: state.credentials.at(-1)?.id, accountOnly: true },
      agentIds: [ADA_ID],
    });
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(calls(state, "chat.answerNow").map((c) => c.args)).toEqual([[ORG_ID, "m-noai"]]);
    expect(cardRow().textContent).toContain("Ada está respondendo…");
  });

  test("a Claude plan: signed in on Ada's computer, she starts checked, and used by her she answers", async () => {
    const account: MachineAccount = {
      id: "acct_1",
      kind: "claude_code",
      label: "Walter",
      email: "walter@acme.com.br",
      plan: "max",
      status: "active",
      ownerId: "u-walter",
      ownerName: "Walter",
      mine: true,
      usedBy: [],
      usage: null,
      provider: null,
      keyHint: null,
    };
    const state = walters(withCard({ intent: "claude" }), ADA_ID);
    const api = createFakeApi(state);
    noOwnSignIn(api);
    // The computer finishes the sign-in as soon as the page asks.
    fakeMachinesOf.get(api)?.setAiAccounts({ accounts: [], computers: [SERVER] });
    fakeMachinesOf.get(api)?.endLogin("login_1", { state: "done", account });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    await click(within(cardRow()).getByRole("button", { name: "Conectar" }), 8);
    // "Adicionar IA" on the plan the message asked for: Claude's sign-in, Back on every AI. Never Connect's.
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    const d = dialog("Seu plano do Claude") as HTMLElement;
    await click(within(d).getByRole("button", { name: "Voltar" }), 6);
    expect(screenOf(d)).toBe("Adicionar IA");
    await click(within(d).getByRole("button", { name: /^Claude/ }), 6);
    expect(screenOf(d)).toBe("Seu plano do Claude");
    // Claude's sign-in starts on its button, in a window of its own.
    await withPopup(() => click(within(d).getByRole("button", { name: "Entrar com Claude" }), 8));
    expect(calls(state, "machines.beginAccountLogin")[0]?.args.slice(0, 3)).toEqual([
      ORG_ID,
      "machine_1",
      "claude_code",
    ]);
    await settle(8);
    expect(screenOf(d)).toBe("Quem usa Walter?");
    expect(checks(d).Ada).toBe(true);
    state.aiStatus = aiStatus(true);
    await click(within(d).getByRole("button", { name: "Usar em 1 agente" }), 10);
    expect(calls(state, "agents.applySetup").at(-1)?.args[1]).toMatchObject({
      setup: { brain: "claude_code", account: "acct_1", accountOnly: true },
      agentIds: [ADA_ID],
    });
    expect(calls(state, "chat.answerNow").map((c) => c.args)).toEqual([[ORG_ID, "m-noai"]]);
  });

  /** Ada thinks with her own login of this kind, signed out, and her card says so; the computer's own isn't Walter's. */
  const signedOutCard = (kind: MachineAccountKind) => {
    const out: MachineAccount = {
      id: "acct_ada",
      kind,
      label: "Pessoal",
      email: "walter@acme.com.br",
      plan: "max",
      status: "signed_out",
      ownerId: "u-walter",
      ownerName: "Walter",
      mine: true,
      usedBy: ["Ada"],
      usage: null,
      provider: null,
      keyHint: null,
    };
    const state = walters(withCard({ reason: "not_signed_in" }), ADA_ID);
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.brain = { kind, model: null };
    const api = createFakeApi(state);
    const brain = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => ({
      ...(await brain(orgId, agentId)),
      ownSignIn: false,
      ...(agentId === ADA_ID ? { brain: kind, account: out.id, accounts: [out] } : {}),
    });
    return { state, api };
  };

  test("her login signed out: she says so, and Sign in again in her Who thinks signs that login in once more", async () => {
    const { state, api } = signedOutCard("claude_code");
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    const row = cardRow();
    expect(row.textContent).toContain("Ada não vai responder porque a IA dela saiu da conta.");
    expect(row.textContent).not.toContain("não tem uma IA");
    await click(within(row).getByRole("button", { name: "Entrar de novo" }), 8);
    // Her own "Who thinks", whose first screen signs that login in again.
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    const plan = quemPensa();
    await click(within(plan).getByRole("button", { name: "Entrar de novo" }), 6);
    expect(screenOf(plan)).toBe("Entrar de novo no Claude");
    const realOpen = window.open;
    window.open = (() => ({ closed: false, opener: {}, location: { href: "" }, close: () => {} })) as never;
    try {
      await click(within(plan).getByRole("button", { name: "Entrar com Claude" }), 8);
    } finally {
      window.open = realOpen;
    }
    expect(calls(state, "machines.beginAccountLogin")[0]?.args).toEqual([
      ORG_ID,
      "machine_1",
      "claude_code",
      { accountId: "acct_ada", email: "walter@acme.com.br" },
    ]);
    // Which login, in words: the one to sign in again as.
    expect(shownText(plan)).toContain("Entre de novo como walter@acme.com.br.");
  });

  test("her ChatGPT login signed out: Entrar de novo opens on ChatGPT and signs that login in again, never Claude", async () => {
    const { state, api } = signedOutCard("codex");
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    await click(within(cardRow()).getByRole("button", { name: "Entrar de novo" }), 8);
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    const plan = quemPensa();
    await click(within(plan).getByRole("button", { name: "Entrar de novo" }), 6);
    expect(screenOf(plan)).toBe("Entrar de novo no ChatGPT");
    expect(within(plan).queryByRole("button", { name: "Entrar com Claude" })).toBeNull();
    const realOpen = window.open;
    window.open = (() => ({ closed: false, opener: {}, location: { href: "" }, close: () => {} })) as never;
    try {
      await click(within(plan).getByRole("button", { name: "Entrar com ChatGPT" }), 8);
    } finally {
      window.open = realOpen;
    }
    expect(calls(state, "machines.beginAccountLogin")[0]?.args).toEqual([
      ORG_ID,
      "machine_1",
      "codex",
      { accountId: "acct_ada" },
    ]);
  });

  test("Codex on its computer's own sign-in, which isn't there: she says so and how, and Connect leads to ChatGPT's sign-in", async () => {
    const state = walters(withCard({ reason: "not_signed_in", own: "codex" }), ADA_ID);
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.brain = { kind: "codex", model: null };
    const api = createFakeApi(state);
    const brain = api.agents.brain;
    // The workspace's computer: nobody connected it, so its own sign-in thinks for nobody.
    api.agents.brain = async (orgId, agentId) => ({
      ...(await brain(orgId, agentId)),
      ownSignIn: false,
      ...(agentId === ADA_ID ? { brain: "codex" as const } : {}),
    });
    fakeMachinesOf.get(api)?.setAiAccounts({ accounts: [], computers: [SERVER] });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    const row = cardRow();
    expect(row.textContent).toContain(
      "O Codex está sem login neste computador. Conecte uma conta do ChatGPT na página da Ada.",
    );
    expect(row.textContent).not.toMatch(/saiu da|quando ele voltar/);
    expect(within(row).queryByRole("button", { name: "Entrar de novo" })).toBeNull();
    await click(within(row).getByRole("button", { name: "Conectar" }), 8);
    // Her own "Who thinks", then "Adicionar IA": ChatGPT's own sign-in from there.
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    const plan = quemPensa();
    expect(screenOf(plan)).toBe("Quem pensa pela Ada");
    const add = await addAi(plan);
    await click(within(add).getByRole("button", { name: /^ChatGPT/ }), 6);
    expect(screenOf(add)).toBe("Seu plano do ChatGPT");
    expect(within(add).getByRole("button", { name: "Entrar com ChatGPT" })).toBeTruthy();
  });

  test("the open ChatGPT panel unlocks when the runner reports Codex installed", async () => {
    const state = withAsk(walters(withCard({ intent: "chatgpt" }), ADA_ID));
    const api = createFakeApi(state);
    const brain = api.agents.brain;
    let installed = false;
    api.agents.brain = async (orgId, agentId) => {
      const view = await brain(orgId, agentId);
      return {
        ...view,
        ownSignIn: false,
        options: view.options.map((option) =>
          option.kind === "codex" && !installed ? { ...option, available: false, reason: "not_installed" } : option,
        ),
      };
    };
    const { sockets } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    const socket = sockets.last();
    await act(async () => socket.open());
    await connectFromAsk("Ada", 8);
    const box = dialog("Conectar uma IA para a Ada") as HTMLElement;
    await toPlan(box, "ChatGPT");
    const panel = () => within(box).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(within(panel()).queryByRole("region", { name: "Adicionar conta do ChatGPT" })).toBeNull();
    installed = true;
    await act(async () =>
      socket.push({
        type: "event",
        scope: "org",
        event: { type: "machine.updated", machineId: "machine_1", executors: true },
      }),
    );
    await settle(8);
    expect(within(panel()).getByRole("region", { name: "Adicionar conta do ChatGPT" })).toBeTruthy();
  });

  test("Conectar asks the computers for their own sign-ins again: ChatGPT's is known by the usage read with it", async () => {
    const { state } = await open(withAsk(walters(withCard({ intent: "chatgpt" }), ADA_ID)));
    expect(calls(state, "machines.refreshAccountUsage")).toEqual([]);
    await connectFromAsk("Ada", 8);
    expect(dialog("Conectar uma IA para a Ada")).not.toBeNull();
    expect(calls(state, "machines.refreshAccountUsage").map((c) => c.args)).toEqual([[ORG_ID]]);
  });

  test("a plan while the workspace's computer is on its way: it waits, for the time left; a key meanwhile", async () => {
    const state = withAsk(walters(withCard({ intent: "claude" }), ADA_ID));
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.setSetup({ state: "preparing", step: "installing", secondsLeft: 330 });
    const brain = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => ({ ...(await brain(orgId, agentId)), computer: null });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    await connectFromAsk("Ada", 8);
    const plan = dialog("Conectar uma IA para a Ada") as HTMLElement;
    await toPlan(plan, "Claude");
    const panel = within(plan).getByRole("region", { name: "Seu plano do Claude" });
    expect(panel.textContent).toContain("Faltam uns 6 min");
    // The well says how far it is and, with no email to promise, when the sign-in under it turns on: once.
    expect(panel.querySelector(".ai-panel__wait")?.lastElementChild?.textContent).toBe(
      "Você entra aqui assim que o computador ficar pronto.",
    );
    expect(panel.textContent?.split("pronto")).toHaveLength(2);
    expect((within(plan).getByRole("button", { name: "Entrar com Claude" }) as HTMLButtonElement).disabled).toBe(true);
    // A key meanwhile: back to the choices, its card.
    await click(within(plan).getByRole("button", { name: "Voltar" }));
    await toPlan(plan, "Chave de API");
    expect(within(plan).getByRole("region", { name: "Chave de API" })).toBeTruthy();
  });

  test("the workspace's computer ready and still none for her after asking again: the sign-in stops loading and says what's needed", async () => {
    const state = withAsk(walters(withCard({ intent: "claude" }), ADA_ID));
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.setSetup({ state: "ready", machineId: "machine_1" });
    const brain = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => ({ ...(await brain(orgId, agentId)), computer: null, accounts: [] });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    await connectFromAsk("Ada", 10);
    const plan = dialog("Conectar uma IA para a Ada") as HTMLElement;
    await toPlan(plan, "Claude");
    const panel = within(plan).getByRole("region", { name: "Seu plano do Claude" });
    expect(panel.querySelector("[aria-busy='true']")).toBeNull();
    expect(panel.textContent).toContain("não vai mudar sozinho");
    expect(within(plan).queryByRole("button", { name: "Conectar um computador" })).toBeNull();
    expect(within(plan).getByRole("button", { name: "Usar uma chave de API agora" })).toBeTruthy();
  });

  test("its views don't load: the plan's panel says so with Tentar de novo, which asks again", async () => {
    const state = withAsk(walters(withCard({ intent: "claude" }), ADA_ID));
    const api = createFakeApi(state);
    const brain = api.agents.brain;
    let down = true;
    api.agents.brain = async (orgId, agentId) => {
      if (down) throw new ApiError(500, "internal", "down");
      return brain(orgId, agentId);
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    await connectFromAsk("Ada", 10);
    const plan = dialog("Conectar uma IA para a Ada") as HTMLElement;
    await toPlan(plan, "Claude");
    const panel = within(plan).getByRole("region", { name: "Seu plano do Claude" });
    expect(panel.textContent).toContain("Não foi possível carregar");
    down = false;
    await click(within(panel).getByRole("button", { name: "Tentar de novo" }), 10);
    expect(within(plan).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
  });

  test("connected elsewhere: 'Responder agora'; still no AI: it says so and keeps Connect", async () => {
    const state = withCard({}, aiStatus(true));
    await open(state);
    expect(cardRow().textContent).toContain("Ada já tem uma IA.");
    state.answerNowError = new ApiError(409, "ai.still_missing", "There is still no AI connected");
    await click(within(cardRow()).getByRole("button", { name: "Responder agora" }));
    expect(calls(state, "chat.answerNow").map((c) => c.args)).toEqual([[ORG_ID, "m-noai"]]);
    expect(cardRow().textContent).toContain("Ainda falta conectar uma IA para\u00a0Ada.");
    expect(within(cardRow()).getByRole("button", { name: "Conectar" })).toBeTruthy();
  });

  /** Self-host: Walter's MacBook, connected by him, with Claude Code signed in on its own (its runner says so). */
  const macSignedIn = (state: State) => {
    const api = createFakeApi(state);
    const machines = fakeMachinesOf.get(api);
    machines?.pair({
      id: "machine_1",
      name: "MacBook",
      os: "darwin",
      access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: false } },
      browser: { available: false, version: null, chrome: null, reason: null },
    });
    machines?.setAiAccounts({
      accounts: [],
      computers: [
        {
          machineId: "machine_1",
          name: "MacBook",
          online: true,
          mine: true,
          canAdd: true,
          keys: true,
          brains: { claude_code: true, codex: true },
          own: { claude_code: { plan: "max" } },
        },
      ],
    });
    return api;
  };

  test("self-host, her owner's MacBook has Claude signed in on its own: one click moves her there onto it, and she answers", async () => {
    const state = walters(withCard(), ADA_ID);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: macSignedIn(state) });
    await settle(5);
    // The way that works now goes first; Conectar stays for any other AI.
    expect(within(cardRow()).getByRole("button", { name: "Conectar" })).toBeTruthy();
    await click(within(cardRow()).getByRole("button", { name: "Usar Claude em MacBook" }), 8);
    expect(calls(state, "sandbox.setTarget").map((c) => c.args)).toEqual([[ORG_ID, ADA_ID, "machine_1"]]);
    expect(calls(state, "agents.setBrain").map((c) => c.args[2])).toEqual([{ brain: "claude_code", account: null }]);
    expect(calls(state, "chat.answerNow").map((c) => c.args)).toEqual([[ORG_ID, "m-noai"]]);
  });

  test("no one-click onto a computer's own sign-in for someone else's agent, nor on the Cloud", async () => {
    // Ada is João's: Walter's MacBook's own sign-in would never think for her.
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: macSignedIn(withCard()) });
    await settle(5);
    expect(within(cardRow()).queryByRole("button", { name: "Usar Claude em MacBook" })).toBeNull();
    cleanup();
    const cloud = walters(withCard(), ADA_ID);
    const api = macSignedIn(cloud);
    fakeMachinesOf.get(api)?.setSetup({ state: "ready" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    expect(within(cardRow()).queryByRole("button", { name: "Usar Claude em MacBook" })).toBeNull();
  });

  test("someone without the rights is told who connects it (an admin with a key, the owner with a plan)", async () => {
    const state = withCard();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await open(state);
    // No Conectar that leads nowhere: the card itself says who can.
    expect(cardRow().textContent).toContain(
      "Quem conecta a IA de Ada: um admin, com uma chave de API, ou João, com o próprio plano.",
    );
    expect(within(cardRow()).queryByRole("button", { name: "Conectar" })).toBeNull();
  });

  test("a member who holds the role that answers for Ada connects her AI, as her owner would", async () => {
    const state = withCard();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) Object.assign(ada, { ownerUserId: null, ownerRoleId: "r-support", owns: true, canManage: false });
    await open(state);
    expect(cardRow().textContent).not.toContain("Só um admin pode conectar uma IA.");
    await click(within(cardRow()).getByRole("button", { name: "Conectar" }), 10);
    expect(dialog("Conectar uma IA para a Ada")).toBeTruthy();
  });

  test("the right hand's plan line offers a key only to who can add one", async () => {
    const state = withCard({ reason: "plan_limit" });
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await open(state);
    expect(cardRow().textContent).toContain("Só um admin pode conectar uma IA.");
    expect(within(cardRow()).queryByRole("button", { name: "Usar uma chave de API" })).toBeNull();
  });
});

describe("Conectar uma IA for an agent with no AI: what the person already has, first", () => {
  /** An account on Ada's computer, as her view lists it: Walter's, unless said otherwise. */
  const acct = (over: Partial<MachineAccount> & { id: string }): MachineAccount => ({
    kind: "claude_code",
    label: "Claude Team",
    email: null,
    plan: "team",
    status: "active",
    ownerId: "u-walter",
    ownerName: "Walter",
    mine: true,
    usedBy: [],
    usage: null,
    provider: null,
    keyHint: null,
    ...over,
  });
  const team = acct({ id: "acct_team", email: "team@example.com" });
  const pessoal = acct({
    id: "acct_pessoal",
    label: "Claude Pessoal",
    plan: "max",
    email: "walter@acme.com.br",
    usedBy: ["Atlas"],
  });
  const plus = acct({
    id: "acct_plus",
    kind: "codex",
    label: "ChatGPT Plus",
    plan: "plus",
    email: "walt@gmail.com",
    usedBy: ["Atlas"],
  });

  /** Ada's row on Claude Code, as the server lists an agent on a plan, whatever her AI status says. */
  const onClaudeCode = (state: State) => {
    for (const a of state.agents) if (a.id === ADA_ID) a.brain = { kind: "claude_code", model: "Sonnet" };
    return state;
  };

  /**
   * Connect for Ada from the agents' own "Connect an AI" card (her no-AI card opens her "Who thinks"), her view over
   * the fake's (`brain`); the computer's own sign-in isn't Walter's. What he may give her first (`group`), whosever she
   * is, each picked and then used at the foot.
   */
  const connectAda = async (state: State, brain: Partial<AgentBrain> = {}) => {
    withAsk(state);
    const api = createFakeApi(state);
    const viewOf = api.agents.brain;
    // Its accounts as the server sends them: whether each name is the automatic one.
    const ada = brain.accounts ? { ...brain, accounts: brain.accounts.map(withNamed) } : brain;
    api.agents.brain = async (orgId, agentId) => ({
      ...(await viewOf(orgId, agentId)),
      ownSignIn: false,
      ...(agentId === ADA_ID ? ada : {}),
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    await connectFromAsk("Ada", 8);
    const box = dialog("Conectar uma IA para a Ada") as HTMLElement;
    return {
      api,
      box,
      group: () => within(box).getByRole("radiogroup", { name: "Já conectadas" }),
    };
  };
  /** The rows of what the person already has, as titled, in order; and the one picked. */
  const haveTitles = (box: HTMLElement) =>
    [...box.querySelectorAll(".arrival-have__row .arrival-have__title")].map((t) => t.textContent);
  const haveRow = (box: HTMLElement, title: string) =>
    [...box.querySelectorAll<HTMLElement>(".arrival-have__row")].find(
      (r) => r.querySelector(".arrival-have__title")?.textContent === title,
    ) as HTMLElement;
  const pickedHave = (box: HTMLElement) =>
    box.querySelector(".arrival-have__row[data-state='checked'] .arrival-have__title")?.textContent;
  /** A row picked, then used at the dialog's foot ("Usar …"). */
  const useHave = async (box: HTMLElement, title: string) => {
    if (pickedHave(box) !== title) await click(haveRow(box, title).querySelector("[role='radio']") as HTMLElement);
    await click(within(box).getByRole("button", { name: `Usar ${title}` }), 8);
  };
  /** The end: what she thinks with now, as the dialog's title says it. */
  const thinksWith = (box: HTMLElement, label: string) => expect(screenOf(box)).toBe(`A Ada já pensa com ${label}`);
  /** "Entrar com Claude", the dialog's own action under the plan's steps, its sign-in window stubbed. */
  const signInWithClaude = (box: HTMLElement) =>
    withPopup(() => click(within(box).getByRole("button", { name: "Entrar com Claude" }), 8));

  test("the free account first, then those other agents use, the workspace's key past them; used, she thinks with it, no sign-in", async () => {
    const state = walters(withCard(), ADA_ID);
    const { box, group } = await connectAda(state, { accounts: [pessoal, plus, team] });
    // Four in all: the three with most room, picked the one used in one click, and the way to every one.
    expect(group().firstElementChild?.textContent).toBe("Com mais folga agora");
    expect(haveTitles(box)).toEqual(["team@example.com", "Claude Pessoal", "walt@gmail.com"]);
    expect(pickedHave(box)).toBe("team@example.com");
    await click(within(box).getByRole("button", { name: "Ver as 4 contas" }));
    expect(haveTitles(box)).toEqual(["team@example.com", "Claude Pessoal", "walt@gmail.com", "Claude da Acme"]);
    await click(within(box).getByRole("button", { name: "Voltar" }));
    expect(within(box).getByRole("button", { name: "Conectar outra IA" })).toBeTruthy();
    await useHave(box, "team@example.com");
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { brain: "claude_code", account: "acct_team" }],
    ]);
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(0);
    thinksWith(box, "team@example.com");
    // On his plan she answers only him until he lets everyone in (ADR 0059 §5), in one line with the way to.
    expect(box.textContent).toContain("Com a sua assinatura, a Ada responde só a você.");
    expect(within(box).getByRole("button", { name: "Liberar para o time" })).toBeTruthy();
    // Opened from the agents' card, not hers: nothing is answered by itself.
    expect(calls(state, "chat.answerNow")).toHaveLength(0);
    await click(within(box).getByRole("button", { name: "Pronto" }));
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("a 60-plus-character account name: Usar … is the foot's whole name, its words in the label a narrow dialog cuts", async () => {
    const state = walters(withCard(), ADA_ID);
    const long = acct({
      id: "acct_long",
      label: "Conta compartilhada do time de atendimento ao cliente da Acme",
      plan: "max",
    });
    const { box } = await connectAda(state, { accounts: [long] });
    const use = within(box).getByRole("button", {
      name: "Usar Conta compartilhada do time de atendimento ao cliente da Acme",
    });
    expect(use.closest(".ac-dialog__foot")).not.toBeNull();
    expect(use.querySelector(":scope > .ac-btn__label")?.textContent).toBe(
      "Usar Conta compartilhada do time de atendimento ao cliente da Acme",
    );
  });

  test("Só algumas pessoas with nobody picked: opening the plan to the team lets nobody in, so it says why and stays hers", async () => {
    const state = walters(withCard(), ADA_ID);
    for (const a of state.agents) if (a.id === ADA_ID) a.audience = { mode: "people", userIds: [] };
    const { box } = await connectAda(state, { accounts: [team] });
    await useHave(box, "team@example.com");
    await click(within(box).getByRole("button", { name: "Liberar para o time" }), 6);
    expect(calls(state, "agents.setBrain").at(-1)?.args).toEqual([ORG_ID, ADA_ID, { onlyOwner: false }]);
    expect(box.textContent).toContain("Com a sua assinatura, a Ada responde só a você.");
    expect(document.body.textContent).toContain(
      "A Ada só atende as pessoas escolhidas, e ninguém foi escolhido ainda. Escolha em Quem pode falar.",
    );
  });

  test("an account another agent thinks with: used here too, a sign-in of that account for her, its email Claude's hint", async () => {
    const state = walters(withCard(), ADA_ID);
    const { box } = await connectAda(state, { accounts: [pessoal] });
    await useHave(box, "Claude Pessoal");
    expect(calls(state, "agents.setBrain")).toHaveLength(0);
    // Its plan's steps, for her.
    expect(within(box).getByRole("region", { name: "Seu plano do Claude" })).toBeTruthy();
    await signInWithClaude(box);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([
      [ORG_ID, "machine_1", "claude_code", { email: "walter@acme.com.br" }],
    ]);
  });

  test("a row's sign-in is that sign-in, even with an account of the plan there for all of her owner's agents", async () => {
    const state = walters(withCard(), ADA_ID);
    const forAll = acct({ id: "acct_all", label: "Claude Max", plan: "max", shared: true, usedBy: ["Atlas"] });
    const { box } = await connectAda(state, { accounts: [pessoal, forAll] });
    await useHave(box, "Claude Pessoal");
    expect(within(box).getByRole("region", { name: "Seu plano do Claude" })).toBeTruthy();
    expect(within(box).queryByRole("button", { name: /^Usar Claude Max/ })).toBeNull();
    expect(within(box).queryByRole("button", { name: "Outra conta" })).toBeNull();
    await signInWithClaude(box);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([
      [ORG_ID, "machine_1", "claude_code", { email: "walter@acme.com.br" }],
    ]);
  });

  test("its computer off: the row's steps say so, and Usar uma chave de API agora opens the key", async () => {
    const state = walters(withCard(), ADA_ID);
    const { box } = await connectAda(state, {
      accounts: [pessoal],
      computer: { machineId: "machine_1", name: "MacBook", online: false },
    });
    await useHave(box, "Claude Pessoal");
    await click(within(box).getByRole("button", { name: "Usar uma chave de API agora" }));
    expect(within(box).getByRole("region", { name: "Chave de API" })).toBeTruthy();
    expect(aiSelect(box, "Provedor")).toBeTruthy();
  });

  test("a free login signed out, signed in again from its row: she thinks with it", async () => {
    const state = walters(withCard(), ADA_ID);
    const out = acct({ id: "acct_out", label: "Claude 08", email: "it@example.org", status: "signed_out" });
    const { api, box } = await connectAda(state, { accounts: [out] });
    const title = haveTitles(box)[0] ?? "";
    expect(title).toStartWith("it@example.org");
    await useHave(box, title);
    expect(within(box).getByRole("region", { name: "Seu plano do Claude" })).toBeTruthy();
    fakeMachinesOf.get(api)?.endLogin("login_1", { state: "done", account: { ...out, status: "active" } });
    await signInWithClaude(box);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([
      [ORG_ID, "machine_1", "claude_code", { accountId: "acct_out", email: "it@example.org" }],
    ]);
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { brain: "claude_code", account: "acct_out" }],
    ]);
    thinksWith(box, "it@example.org");
  });

  test("the account she already thinks with, still signed in, isn't offered again: picking it would change nothing", async () => {
    const state = walters(withCard(), ADA_ID);
    const hers = acct({ id: "acct_hers", kind: "codex", label: "ChatGPT Pro", plan: "pro", email: "hers@example.com" });
    const other = acct({
      id: "acct_other",
      kind: "codex",
      label: "ChatGPT Plus",
      plan: "plus",
      email: "o@example.com",
    });
    const { box } = await connectAda(onClaudeCode(state), {
      brain: "codex",
      account: "acct_hers",
      accounts: [{ ...hers, usedBy: ["Ada"] }, other],
    });
    expect(haveTitles(box)).toContain("o@example.com");
    expect(haveTitles(box)).not.toContain("hers@example.com");
  });

  test("the account she thinks with, signed out, is offered to sign in again", async () => {
    const state = walters(withCard(), ADA_ID);
    const out = acct({ id: "acct_hers", label: "Claude 08", email: "hers@example.com", status: "signed_out" });
    const { box } = await connectAda(onClaudeCode(state), {
      brain: "claude_code",
      account: "acct_hers",
      accounts: [{ ...out, usedBy: ["Ada"] }],
    });
    expect(haveTitles(box)[0]).toStartWith("hers@example.com");
  });

  test("on Claude Code with no sign-in left she has no AI either: the list shows, the free account hers in one click", async () => {
    const state = onClaudeCode(walters(withCard(), ADA_ID));
    const { box, group } = await connectAda(state, { brain: "claude_code", accounts: [team] });
    expect(group()).toBeTruthy();
    expect(pickedHave(box)).toBe("team@example.com");
    await useHave(box, "team@example.com");
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { brain: "claude_code", account: "acct_team" }],
    ]);
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(0);
    thinksWith(box, "team@example.com");
  });

  test("the workspace's API key: used, she thinks with it on the workspace's model", async () => {
    const state = onClaudeCode(walters(withCard(), ADA_ID));
    const { box } = await connectAda(state, { brain: "claude_code" });
    expect(shownText(haveRow(box, "Claude da Acme"))).toBe(
      "Claude da AcmeClaude · termina em 7f2aPago por uso. Conta no orçamento da Ada.",
    );
    const said = Array.from(haveRow(box, "Claude da Acme").querySelectorAll(".arrival-have__line")).at(-1);
    expect(said?.textContent).toBe("Pago por uso. Conta no orçamento da Ada.");
    await useHave(box, "Claude da Acme");
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([[ORG_ID, ADA_ID, { brain: "model" }]]);
    // Her model runs on that key: it stays.
    expect(calls(state, "agents.update").map((c) => c.args)).toEqual([[ORG_ID, ADA_ID, { credentialId: "cred-1" }]]);
    thinksWith(box, "Claude da Acme");
    // A key answers whoever may talk to her: no word of whom, and the key is there for the others too.
    expect(within(box).queryByRole("button", { name: "Liberar para o time" })).toBeNull();
    expect(within(box).queryByRole("button", { name: /outra conta/ })).toBeNull();
    await click(within(box).getByRole("button", { name: "Usar em mais agentes" }), 8);
    expect(dialog("Quem usa Claude da Acme?")).toBeTruthy();
  });

  test("an endpoint's key whose models never passed: the real cause and Testar modelos, never a toast that something didn't answer", async () => {
    const state = onClaudeCode(walters(withCard(), ADA_ID));
    state.credentials = [
      {
        id: "cred-cc",
        provider: "custom",
        label: "Gateway Sul",
        keyHint: "x7Qp",
        endpoint: { style: "openai", baseURL: "https://api.example.com/v1", models: [{ id: "deep-flash" }] },
        createdAt: NOW.toISOString(),
        revokedAt: null,
      },
    ];
    const { api, box } = await connectAda(state, { brain: "claude_code" });
    // The list names the endpoint's host, never the raw id "custom".
    expect(shownText(haveRow(box, "Gateway Sul"))).toBe(
      "Gateway Sulapi.example.com · termina em x7QpPago por uso. Conta no orçamento da Ada.",
    );
    api.agents.checkCredential = async () => ({ check: "unchecked" });
    await useHave(box, "Gateway Sul");
    expect(calls(state, "agents.update").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { credentialId: "cred-cc", model: "custom:cred-cc:deep-flash" }],
    ]);
    expect(document.querySelector(".ac-toast")).toBeNull();
    expect(box.textContent).toContain("Nenhum modelo do Gateway Sul passou no teste ainda.");
    expect(box.textContent).not.toContain("já pensa com");
    await click(within(box).getByRole("button", { name: "Testar modelos" }));
    const models = dialog("Modelos de Gateway Sul") as HTMLElement;
    await click(within(models).getByRole("button", { name: "Salvar e testar de novo" }), 6);
    expect(calls(state, "agents.setEndpointModels").map((c) => c.args)).toEqual([
      [ORG_ID, "cred-cc", [{ id: "deep-flash", images: false }]],
    ]);
    await click(within(models).getByRole("button", { name: "Concluir" }), 6);
    // The model answered its test: she thinks with the key, said plainly.
    thinksWith(box, "Gateway Sul");
    expect(box.textContent).not.toContain("Nenhum modelo");
  });

  test("a stored key out of credit: the provider's reason and the page that fixes it, and she doesn't move to it", async () => {
    const state = onClaudeCode(walters(withCard(), ADA_ID));
    const { api, box } = await connectAda(state, { brain: "claude_code" });
    api.agents.checkCredential = async () => {
      throw new ApiError(400, "provider_key_no_credit", "refused", {
        provider: "Claude",
        said: "Your credit balance is too low",
      });
    };
    await useHave(box, "Claude da Acme");
    expect(box.textContent).toContain("Your credit balance is too low");
    expect(within(box).getByRole("link", { name: "platform.claude.com" })).toBeTruthy();
    expect(calls(state, "agents.update")).toHaveLength(0);
    expect(box.textContent).not.toContain("já pensa com");
  });

  test("someone else's agent: its owner's account isn't listed, a line says it is his alone to give; an admin may still give her a key or a plan of his own", async () => {
    const joao = acct({
      id: "acct_joao",
      label: "Claude Max",
      plan: "max",
      ownerId: "u-joao",
      ownerName: "João",
      mine: false,
    });
    // Ada is João's; Walter owns the workspace.
    const state = withCard();
    const { box } = await connectAda(state, { accounts: [joao], canUsePlans: false, canManageAccounts: false });
    expect(haveTitles(box)).toEqual(["Claude da Acme"]);
    expect(box.textContent).toContain("Mais 1 conta de João que só João pode dar.");
    expect(calls(state, "agents.setBrain")).toHaveLength(0);
    // Walter manages her: never told to ask an admin. On a computer where he can't add a sign-in, the plan is João's.
    await toPlan(box, "Claude");
    expect(box.textContent).not.toContain("Quem conecta a IA de Ada");
    expect(box.textContent).toContain("Só o dono do agente conecta um plano para ele.");
  });

  test("an admin on another member's agent signs in a plan of his own for her where he may add one", async () => {
    // Ada is João's; Walter owns the workspace and may add accounts on her computer.
    const state = withCard();
    const { box } = await connectAda(state, { canUsePlans: false, canManageAccounts: true });
    await toPlan(box, "Claude");
    expect(box.textContent).not.toContain("Quem conecta a IA de Ada");
    expect(box.textContent).not.toContain("Só o dono do agente");
    expect(within(box).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
  });

  test("nothing the person can pick, only an account its owner alone may give: straight to which AI to connect", async () => {
    const joao = acct({
      id: "acct_joao",
      label: "Claude Max",
      plan: "max",
      ownerId: "u-joao",
      ownerName: "João",
      mine: false,
    });
    const state = withCard();
    state.credentials = [];
    const { box } = await connectAda(state, { accounts: [joao], canUsePlans: false, canManageAccounts: false });
    expect(haveTitles(box)).toEqual([]);
    expect(within(box).queryByRole("button", { name: "Voltar" })).toBeNull();
    for (const name of ["Claude", "ChatGPT", "Chave de API"])
      expect(within(box).getByRole("button", { name })).toBeTruthy();
  });

  test("a pick is a radio, someone else's agent too: a row or an arrow key changes nothing until Usar", async () => {
    const bia = acct({
      id: "acct_bia",
      label: "Claude Max",
      plan: "max",
      ownerId: "u-bia",
      ownerName: "Bia",
      mine: false,
    });
    const state = withCard();
    const { box, group } = await connectAda(state, {
      accounts: [bia],
      canUsePlans: false,
      canManageAccounts: false,
      canUseOthersPlans: true,
    });
    const row = within(group()).getByRole("radio", { name: /^Claude Max/ });
    await click(row);
    await act(async () => fireEvent.keyDown(row, { key: "ArrowDown" }));
    await settle(4);
    expect(calls(state, "agents.setBrain")).toHaveLength(0);
    expect(within(box).getByRole("button", { name: /^Usar / })).toBeTruthy();
  });

  test("one account João signed in once per agent is one row, offering the sign-in that's free; past three rows, all of them in Todas as contas", async () => {
    // Thirteen sign-ins of João's Claude Team: ten with an agent each, two signed out, the last free.
    const logins = Array.from({ length: 13 }, (_, i) =>
      acct({
        id: `acct_t${i + 1}`,
        label: "Claude",
        ownerId: "u-joao",
        ownerName: "João Pereira",
        mine: false,
        sameAs: "acct_t1",
        status: i === 10 || i === 11 ? "signed_out" : "active",
        usedBy: i < 10 ? [`Agente ${i + 1}`] : [],
      }),
    );
    const other = (id: string, label: string, over: Partial<MachineAccount> = {}) =>
      acct({ id, label, plan: "max", ownerId: "u-joao", ownerName: "João Pereira", mine: false, sameAs: id, ...over });
    const state = withCard();
    const { box } = await connectAda(state, {
      accounts: [
        ...logins,
        other("acct_home", "Casa"),
        other("acct_lab", "Laboratório", { shared: true, usedBy: ["Atlas"] }),
        other("acct_gone", "Antiga", { status: "signed_out" }),
      ],
      canUsePlans: false,
      canManageAccounts: false,
      canUseOthersPlans: true,
    });
    // Three accounts of João's usable, the workspace's key: four rows, the three with most room shown.
    expect(haveTitles(box)).toHaveLength(3);
    expect(box.textContent).toContain("Mais 1 conta de João que só João pode dar.");
    expect(box.textContent).not.toContain("@");
    await click(within(box).getByRole("button", { name: "Ver as 4 contas" }));
    expect(screenOf(box)).toBe("Todas as contas");
    expect(haveTitles(box)).toEqual(["Claude da Acme", "Claude · Team", "Casa · Max", "Laboratório · Max"]);
    expect(shownText(haveRow(box, "Claude · Team"))).toBe("Claude · TeamDe João");
    fireEvent.change(within(box).getByRole("searchbox", { name: "Buscar conta ou pessoa" }), {
      target: { value: "team" },
    });
    expect(haveTitles(box)).toEqual(["Claude · Team"]);
    await useHave(box, "Claude · Team");
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { brain: "claude_code", account: "acct_t13" }],
    ]);
    // Someone else's account by its name with its plan.
    thinksWith(box, "Claude · Team");
  });

  test("who may use other people's plans picks a teammate's in one click; one another agent has is counted, not listed", async () => {
    const bia = acct({
      id: "acct_bia",
      label: "Claude Max",
      plan: "max",
      ownerId: "u-bia",
      ownerName: "Bia",
      mine: false,
    });
    const busy = acct({
      id: "acct_caio",
      label: "Claude Pro",
      plan: "pro",
      ownerId: "u-caio",
      ownerName: "Caio",
      mine: false,
      usedBy: ["Atlas"],
    });
    const state = withCard();
    const { box } = await connectAda(state, {
      accounts: [bia, busy],
      canUsePlans: false,
      canManageAccounts: false,
      canUseOthersPlans: true,
    });
    expect(shownText(haveRow(box, "Claude Max"))).toBe("Claude MaxDe Bia");
    expect(haveTitles(box)).not.toContain("Claude Pro");
    expect(box.textContent).toContain("Mais 1 conta de Caio que só Caio pode dar.");
    expect(box.textContent).not.toContain("pensa com ela");
    await click(haveRow(box, "Claude Max").querySelector("[role='radio']") as HTMLElement);
    // Her owner isn't Bia: the foot says Bia hears of it.
    expect(box.querySelector(".ac-dialog__foot")?.textContent).toContain("Bia");
    await useHave(box, "Claude Max");
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { brain: "claude_code", account: "acct_bia" }],
    ]);
    thinksWith(box, "Claude Max");
  });
});

describe("receipts and the live block", () => {
  test("routed to nobody for want of an AI: 'Ninguém vai responder: falta uma IA · Conectar' under the message", async () => {
    const { socket, state } = await open(seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) }));
    await sendText("alguém resume o canal?");
    const mine = state.messages.at(-1) as Message;
    await push(socket, {
      type: "message.routed",
      messageId: mine.id,
      seenBy: [],
      pickedBy: [],
      strategy: "none",
      reason: "no_ai",
      intent: "task",
    });
    const receipt = receiptOf("alguém resume o canal?");
    expect(receipt.textContent).toContain("Ninguém vai responder: falta uma IA·Conectar");
    await click(within(receipt).getByRole("button", { name: "Conectar" }));
    // None of them is his: Adicionar IA, which asks who uses it.
    expect(dialog("Adicionar IA")).not.toBeNull();
  });

  test("a mentioned agent that can't think: its receipt says so, and its block leaves no failure behind", async () => {
    const { socket, state } = await open(seedState({ aiStatus: aiStatus(true, ADA_ID) }));
    await sendText("@ada e o login?");
    const mine = state.messages.at(-1) as Message;
    // Asked in the channel, answered in the channel: its events carry no thread.
    const run = { threadId: null, runId: "r-ada", agentId: ADA_ID, triggerMessageId: mine.id };
    await push(socket, { type: "agent.thinking", ...run });
    await push(socket, { type: "agent.run", ...run, status: "failed", error: "no_ai" });
    await push(socket, { type: "run.finished", ...run, status: "failed", error: "no_ai" });
    await push(socket, { type: "message.handled", messageId: mine.id, ...run, status: "failed", reason: "no_ai" });
    await settle();
    expect(document.querySelector(".ac-msg__error")).toBeNull();
    const receipt = receiptOf("e o login?");
    const check = receipt.querySelector(".ac-receipt__check") as HTMLElement;
    expect(check.getAttribute("aria-label")).toBe("Vista por Ada. Ninguém vai responder: falta uma IA");
    expect(receipt.textContent).toContain("Ninguém vai responder: falta uma IA·Conectar");
    expect(receipt.textContent).not.toContain("Tentar de novo");
  });

  test("a plan she has whose AI can't start on its computer: the receipt says that, with no Conectar to pick it again", async () => {
    const { socket, state } = await open(seedState({ aiStatus: aiStatus(true, ADA_ID) }));
    await sendText("@ada e o login?");
    const mine = state.messages.at(-1) as Message;
    const run = { threadId: null, runId: "r-ada", agentId: ADA_ID, triggerMessageId: mine.id };
    await push(socket, { type: "agent.thinking", ...run });
    await push(socket, { type: "run.finished", ...run, status: "failed", error: "no_ai" });
    await push(socket, {
      type: "message.handled",
      messageId: mine.id,
      ...run,
      status: "failed",
      reason: "no_ai",
      errorCode: "cli_failed",
    });
    await settle();
    const receipt = receiptOf("e o login?");
    const words = "Ada não consegue responder agora: a IA do plano parou com um erro.";
    expect(receipt.textContent).toContain(words);
    expect(receipt.textContent).not.toContain("falta uma IA");
    expect(within(receipt).queryByRole("button", { name: "Conectar" })).toBeNull();
    const check = receipt.querySelector(".ac-receipt__check") as HTMLElement;
    expect(check.getAttribute("aria-label")).toBe(`Vista por Ada. ${words}`);
  });

  test("her computer has no Codex: the receipt says the program is missing, and Conectar stays", async () => {
    const { socket, state } = await open(seedState({ aiStatus: aiStatus(false, ADA_ID) }));
    await sendText("@ada e o login?");
    const mine = state.messages.at(-1) as Message;
    const run = { threadId: null, runId: "r-ada", agentId: ADA_ID, triggerMessageId: mine.id };
    await push(socket, { type: "run.finished", ...run, status: "failed", error: "no_ai" });
    await push(socket, {
      type: "message.handled",
      messageId: mine.id,
      ...run,
      status: "failed",
      reason: "no_ai",
      errorCode: "cli_missing",
    });
    await settle();
    const receipt = receiptOf("e o login?");
    expect(receipt.textContent).toContain("Ada não vai responder: o programa da IA não está instalado no computador.");
    expect(within(receipt).getByRole("button", { name: "Conectar" })).not.toBeNull();
  });

  /** Walter's message to Ada, read with her run at `handled`. */
  const asked = (handled: NonNullable<Message["receipts"]>["handled"]): Message => ({
    id: "m-asked",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "@ada quem são os nossos concorrentes?",
    mentionedAgentIds: [ADA_ID],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 1000).toISOString(),
    receipts: { seenBy: [ADA_ID], pickedBy: [ADA_ID], handled, blocked: [] },
  });
  const check = () => receiptOf("quem são os nossos concorrentes?").querySelector(".ac-receipt__check") as HTMLElement;

  test("her card and her run's end, posted while the socket still opened after a page change: they show once the channel's subscription is confirmed", async () => {
    const state = seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) });
    state.messages.push(asked([{ agentId: ADA_ID, runId: "r-noai", status: "running" }]));
    const { sockets } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    // Read as her run started.
    expect(check().getAttribute("aria-label")).toBe("Vista por Ada. Ada está respondendo");
    // She has no AI: her card and her run's end come before the socket is even open, so no event carries them.
    state.messages = state.messages.map((m) =>
      m.id === "m-asked" ? asked([{ agentId: ADA_ID, runId: "r-noai", status: "failed", reason: "no_ai" }]) : m,
    );
    state.messages.push(card());
    const socket = sockets.last();
    await act(async () => socket.open());
    await settle(2);
    expect(socket.sent).toContainEqual({ type: "subscribe", channelId: ENG_ID });
    expect(cardRow()).toBeUndefined();
    // The server confirms the subscription: the channel is read again.
    await act(async () => socket.push({ type: "subscribed", channelId: ENG_ID }));
    await settle(4);
    expect(cardRow().textContent).toContain("Ada não vai responder porque não tem uma IA\u00a0conectada.");
    expect(check().getAttribute("aria-label")).toBe("Vista por Ada. Ninguém vai responder: falta uma IA");
    expect(receiptOf("quem são os nossos concorrentes?").textContent).toContain(
      "Ninguém vai responder: falta uma IA·Conectar",
    );
  });

  test("opened after her no-AI failure, then 'Responder agora': she answers, and her receipt stays answered", async () => {
    const state = seedState({ aiStatus: aiStatus(true) });
    state.messages.push(asked([{ agentId: ADA_ID, runId: "r-noai", status: "failed", reason: "no_ai" }]), card());
    const { socket } = await open(state);
    await act(async () => socket.push({ type: "subscribed", channelId: ENG_ID }));
    await settle(4);
    expect(check().getAttribute("aria-label")).toBe("Vista por Ada. Ninguém vai responder: falta uma IA");
    await click(within(cardRow()).getByRole("button", { name: "Responder agora" }));
    expect(calls(state, "chat.answerNow").map((c) => c.args)).toEqual([[ORG_ID, "m-noai"]]);
    // The server starts her again on Walter's message, in a new run.
    const run = { threadId: null, runId: "r-again", agentId: ADA_ID };
    const frame = (event: Record<string, unknown>) => ({
      type: "event",
      channelId: ENG_ID,
      event: { channelId: ENG_ID, ...event },
    });
    await act(async () => {
      socket.push(frame({ type: "message.claimed", messageId: "m-asked", agentId: ADA_ID, runId: "r-again" }));
      socket.push(frame({ type: "agent.run", ...run, status: "running" }));
    });
    await settle(2);
    expect(check().getAttribute("aria-label")).toBe("Vista por Ada. Ada está respondendo");
    // Her answer and her run's end arrive together, before the page draws the answer.
    const answer: Message = {
      id: "m-answer",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Os três maiores são a Orbe, a Lumen e a Quadra.",
      mentionedAgentIds: [],
      agentRunId: "r-again",
      createdAt: new Date().toISOString(),
    };
    await act(async () => {
      socket.push(frame({ type: "message.created", messageId: answer.id, message: answer }));
      socket.push(frame({ type: "agent.run", ...run, status: "done" }));
      socket.push(frame({ type: "run.finished", ...run, status: "done" }));
      socket.push(frame({ type: "message.handled", messageId: "m-asked", ...run, status: "done" }));
    });
    await settle(4);
    const shown = screen()
      .getAllByRole("article")
      .some((a) => a.textContent?.includes("Os três maiores são a Orbe, a Lumen e a Quadra."));
    expect(shown).toBe(true);
    expect(check().getAttribute("aria-label")).toBe("Vista por Ada. Ada respondeu");
  });
});

describe("the dialog opens by itself only when Jev is sure, for the author, once", () => {
  const routed = (messageId: string, extra: Record<string, unknown>) => ({
    type: "message.routed",
    messageId,
    seenBy: [],
    pickedBy: [],
    strategy: "none",
    reason: "no_ai",
    ...extra,
  });

  test("my message asking for a Claude plan (≥ 0.9): the plan step opens; never twice, never for someone else's", async () => {
    const { socket, state } = await open(walters(seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) }), ADA_ID));
    // João's message: not mine.
    await push(socket, routed("m-1", { intent: "claude", autoOpen: true }));
    expect(screen().queryByRole("dialog")).toBeNull();
    await sendText("quero usar meu plano do Claude");
    const mine = state.messages.at(-1) as Message;
    // Below 0.9 the step is only offered, never opened.
    await push(socket, routed(mine.id, { intent: "claude" }));
    expect(screen().queryByRole("dialog")).toBeNull();
    // For the team, on the plan it asked for: its steps at once, the way back to the other AIs on the title's line.
    await push(socket, routed(mine.id, { intent: "chatgpt", autoOpen: true }));
    const plan = screen().getByRole("dialog");
    expect(within(plan).getByRole("region", { name: "Seu plano do ChatGPT" })).toBeTruthy();
    expect(within(plan).getByRole("button", { name: "Voltar" })).toBeTruthy();
    await click(within(plan).getByRole("button", { name: "Fechar" }));
    expect(screen().queryByRole("dialog")).toBeNull();
    await push(socket, routed(mine.id, { intent: "claude", autoOpen: true }));
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("a card: only for who asked, never for `any`, never in a window nobody looks at", async () => {
    const { socket } = await open(seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) }));
    const created = (id: string, noAi: Record<string, unknown>) =>
      push(socket, { type: "message.created", messageId: id, message: { ...card(noAi), id } });
    await created("c-joao", { forUserId: "u-joao", intent: "api_key", autoOpen: true });
    await created("c-any", { intent: "any", autoOpen: true });
    expect(screen().queryByRole("dialog")).toBeNull();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    try {
      await created("c-hidden", { intent: "api_key", autoOpen: true });
      expect(screen().queryByRole("dialog")).toBeNull();
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
    await created("c-mine", { intent: "api_key", autoOpen: true });
    await settle(6);
    // "Adicionar IA" on the API key, for her: never Connect's dialog.
    expect(dialog("Conectar uma IA para a Ada")).toBeNull();
    expect(dialog("Adicionar uma chave de API")).toBeTruthy();
  });
});

describe("an agent whose AI isn't the person's to set", () => {
  test("asked for in a message, the dialog says who connects it and leads to them, with nothing to pick", async () => {
    const state = seedState({ aiStatus: aiStatus(false, ADA_ID, ATLAS_ID) });
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    const { socket, router } = await open(state);
    const noAi = card({ intent: "claude", autoOpen: true });
    await push(socket, { type: "message.created", messageId: "c-hers", message: { ...noAi, id: "c-hers" } });
    await settle(6);
    const box = dialog("Conectar uma IA para a Ada") as HTMLElement;
    expect(box.textContent).toContain(
      "Quem conecta a IA de Ada: um admin, com uma chave de API, ou João, com o próprio plano.",
    );
    expect(within(box).queryByRole("button", { name: "Claude" })).toBeNull();
    await click(within(box).getByRole("button", { name: "Abrir conversa com João" }), 6);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/person/u-joao`);
  });
});

describe("Tentar de novo under my message an agent couldn't answer", () => {
  const failed = (): Message => ({
    id: "m-failed",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "@ada resume o canal",
    mentionedAgentIds: [ADA_ID],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 1000).toISOString(),
    receipts: {
      seenBy: [ADA_ID],
      pickedBy: [ADA_ID],
      handled: [{ agentId: ADA_ID, runId: "r-failed", status: "failed" }],
      blocked: [],
    },
  });

  test("she answers the same message again: nothing is sent twice", async () => {
    const state = seedState({ aiStatus: aiStatus(true) });
    state.messages.push(failed());
    state.answerNowRuns = [{ agentId: ADA_ID, runId: "r-again" }];
    await open(state);
    const receipt = receiptOf("resume o canal");
    await click(within(receipt).getByRole("button", { name: "Tentar de novo" }));
    expect(calls(state, "chat.answerNow").map((c) => c.args)).toEqual([[ORG_ID, "m-failed"]]);
    expect(calls(state, "chat.post")).toEqual([]);
  });

  test("someone else's message says it failed, without a Tentar de novo they'd be refused", async () => {
    const state = seedState({ aiStatus: aiStatus(true) });
    state.messages.push({ ...failed(), author: { type: "person", id: "u-bia" } });
    await open(state);
    expect(within(receiptOf("resume o canal")).queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  const modelGone = { errorCode: "run.provider_model_unavailable", errorParams: { provider: "Gemini" } };

  test("the line says who in the failure's color and why in a few words, with Change model before Try again", async () => {
    const state = seedState({ aiStatus: aiStatus(true) });
    const message = failed();
    message.receipts?.handled.splice(0, 1, { agentId: ADA_ID, runId: "r-failed", status: "failed", ...modelGone });
    state.messages.push(message);
    await open(state);
    const receipt = receiptOf("resume o canal");
    // No alert mark before the words, and the long reason's "choose another model" is the action instead.
    expect(receipt.querySelector(".ac-receipt__check")).toBeNull();
    expect(receipt.querySelector(".ac-receipt__failed")?.textContent).toBe("Ada não conseguiu responder:");
    expect(receipt.textContent).toBe(
      "Ada não conseguiu responder: modelo indisponível no Gemini·Trocar modelo·Tentar de novo",
    );
    const fix = within(receipt).getByRole("link", { name: "Trocar modelo" });
    expect(fix.getAttribute("href")).toContain(`/agents/${ADA_ID}`);
    expect(fix.getAttribute("href")).toContain("brain=model");
  });

  test("failing while I watch, it is said once: on the line under my message, never in a row of its own", async () => {
    const state = seedState({ aiStatus: aiStatus(true) });
    const message = failed();
    message.receipts?.handled.splice(0, 1, { agentId: ADA_ID, runId: "r-live", status: "running" });
    state.messages.push(message);
    const { socket } = await open(state);
    const run = { threadId: null, runId: "r-live", agentId: ADA_ID };
    await push(socket, { type: "agent.thinking", ...run });
    await push(socket, { type: "agent.run", ...run, status: "failed", error: "provider_model_unavailable" });
    await push(socket, { type: "run.finished", ...run, status: "failed", ...modelGone });
    await push(socket, { type: "message.handled", messageId: "m-failed", ...run, status: "failed", ...modelGone });
    await settle();
    expect(document.querySelector(".ac-msg__error-row")).toBeNull();
    expect(receiptOf("resume o canal").textContent).toContain(
      "Ada não conseguiu responder: modelo indisponível no Gemini",
    );
  });

  test("her computer's error code is said in words, the code only on hover", async () => {
    const { socket } = await open(seedState({ aiStatus: aiStatus(true) }));
    await sendText("@ada e o login?");
    const run = { threadId: null, runId: "r-ada", agentId: ADA_ID };
    await push(socket, { type: "agent.thinking", ...run });
    const failure = { status: "failed", error: "runner_error", errorCode: "run.computer_failed" };
    await push(socket, { type: "agent.run", ...run, status: "failed", error: "runner_error" });
    await push(socket, { type: "run.finished", ...run, ...failure, errorParams: { code: "runner_error" } });
    await settle();
    const line = document.querySelector(".ac-msg__error") as HTMLElement;
    expect(line.textContent).toContain("Ada não conseguiu responder: o computador teve um problema e parou");
    expect(line.textContent).not.toContain("runner_error");
    expect(line.querySelector("[title]")?.getAttribute("title")).toBe("runner_error");
  });

  test("her Claude Code's own failure names it and what it said, never her computer, with nothing more on hover", async () => {
    const { socket } = await open(seedState({ aiStatus: aiStatus(true) }));
    await sendText("@ada e o login?");
    const run = { threadId: null, runId: "r-cli", agentId: ADA_ID };
    await push(socket, { type: "agent.thinking", ...run });
    const failure = {
      status: "failed",
      error: "cli_failed: Claude Code: prompt is too long",
      errorCode: "run.cli_failed",
      errorParams: { brain: "Claude Code", detail: "prompt is too long" },
    };
    await push(socket, { type: "agent.run", ...run, status: "failed", error: failure.error });
    await push(socket, { type: "run.finished", ...run, ...failure });
    await settle();
    const line = document.querySelector(".ac-msg__error") as HTMLElement;
    expect(line.textContent).toContain(
      "Ada não conseguiu responder: o Claude Code parou com um erro: prompt is too long",
    );
    expect(line.textContent).not.toContain("computador");
    expect(line.querySelector("[title]")).toBeNull();
  });

  test("a run that had already done things can't start over: the words go again", async () => {
    const state = seedState({ aiStatus: aiStatus(true) });
    state.messages.push(failed());
    state.answerNowError = new ApiError(409, "run.not_restartable", "already started");
    await open(state);
    await click(within(receiptOf("resume o canal")).getByRole("button", { name: "Tentar de novo" }));
    expect(calls(state, "chat.post").map((c) => (c.args[2] as { body: string }).body)).toEqual(["@ada resume o canal"]);
  });

  test("a voice message that can't start over is never sent again as text: the words say to record it again", async () => {
    const state = seedState({ aiStatus: aiStatus(true) });
    const voice = { clipId: "clip-1", durationMs: 4000, peaks: [] };
    state.messages.push({ ...failed(), body: "resume o canal", meta: { voice } });
    state.answerNowError = new ApiError(409, "run.not_restartable", "already started");
    await open(state);
    await click(within(receiptOf("resume o canal")).getByRole("button", { name: "Tentar de novo" }));
    expect(calls(state, "chat.post")).toEqual([]);
    expect([...document.querySelectorAll(".ac-toast")].at(-1)?.textContent).toContain(
      "Esta resposta já tinha começado, então não dá para recomeçar. Grave a mensagem de novo.",
    );
  });

  test("her failure is said once, under my message, from the start: Try again says it is trying, and the line moves on once she starts again", async () => {
    const { socket, state, api } = await open(seedState({ aiStatus: aiStatus(true) }));
    await sendText("@ada e o login?");
    const asked = state.messages.at(-1) as Message;
    const failure = { error: "runner_error", errorCode: "run.computer_failed", errorParams: { code: "runner_error" } };
    const fails = async (runId: string) => {
      const run = { threadId: null, runId, agentId: ADA_ID };
      await push(socket, { type: "agent.thinking", ...run });
      await push(socket, { type: "message.claimed", messageId: asked.id, agentId: ADA_ID, runId });
      await push(socket, { type: "agent.run", ...run, status: "failed", ...failure });
      await push(socket, { type: "run.finished", ...run, status: "failed", ...failure });
      await push(socket, {
        type: "message.handled",
        messageId: asked.id,
        agentId: ADA_ID,
        runId,
        status: "failed",
        ...failure,
      });
      await settle(2);
    };
    await fails("r1");
    const reason = "Ada não conseguiu responder: o computador teve um problema e parou";
    // No row of hers says it too: she had done nothing to show.
    const errorRow = () => document.querySelector(".ac-msg__error-row");
    expect(errorRow()).toBeNull();
    expect(receiptOf("e o login?").textContent).toBe(`${reason}·Tentar de novo`);

    // Held, to see the click's own feedback while the request is out.
    let answer: (v: { runs: { agentId: string; runId: string }[] }) => void = () => {};
    api.chat.answerNow = (orgId, messageId) => {
      state.calls.push({ method: "chat.answerNow", args: [orgId, messageId] });
      return new Promise((resolve) => {
        answer = resolve;
      });
    };
    await click(within(receiptOf("e o login?")).getByRole("button", { name: "Tentar de novo" }), 2);
    const busy = within(receiptOf("e o login?")).getByRole("button", {
      name: "Tentando de novo…",
    }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.querySelector(".ac-pixspin")).not.toBeNull();

    // What `restartFailedRun` publishes before it answers: the new run claims her message at once.
    await push(socket, { type: "agent.thinking", threadId: null, runId: "r2", agentId: ADA_ID });
    await push(socket, { type: "message.claimed", messageId: asked.id, agentId: ADA_ID, runId: "r2" });
    await act(async () => answer({ runs: [{ agentId: ADA_ID, runId: "r2" }] }));
    await settle(3);
    expect(receiptOf("e o login?").textContent ?? "").not.toContain("Não conseguiu responder");
    expect(receiptOf("e o login?").textContent ?? "").not.toContain("Tentar de novo");
    expect(calls(state, "chat.post").map((c) => (c.args[2] as { body: string }).body)).toEqual(["@ada e o login?"]);

    // It fails again: the line comes back with the button ready, still the only place that says it.
    await fails("r2");
    expect(errorRow()).toBeNull();
    expect(receiptOf("e o login?").textContent).toBe(`${reason}·Tentar de novo`);
    expect(within(receiptOf("e o login?")).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("Try again clicked twice: one request, and her new run takes the failed one's place", async () => {
    const { socket, state, api } = await open(seedState({ aiStatus: aiStatus(true) }));
    await sendText("@ada e o login?");
    const asked = state.messages.at(-1) as Message;
    const failure = { error: "runner_error", errorCode: "run.computer_failed", errorParams: { code: "runner_error" } };
    const r1 = { threadId: null, runId: "r1", agentId: ADA_ID };
    await push(socket, { type: "agent.thinking", ...r1 });
    await push(socket, { type: "message.claimed", messageId: asked.id, agentId: ADA_ID, runId: "r1" });
    await push(socket, { type: "agent.run", ...r1, status: "failed", ...failure });
    await push(socket, { type: "run.finished", ...r1, status: "failed", ...failure });
    await push(socket, {
      type: "message.handled",
      messageId: asked.id,
      agentId: ADA_ID,
      runId: "r1",
      status: "failed",
    });
    await settle(2);
    // A failure with no words: the line says only who, and her row doesn't say it again.
    expect(document.querySelector(".ac-msg__error-row")).toBeNull();
    expect(receiptOf("e o login?").textContent).toBe("Ada não conseguiu responder·Tentar de novo");

    let answer: (v: { runs: { agentId: string; runId: string }[] }) => void = () => {};
    api.chat.answerNow = (orgId, messageId) => {
      state.calls.push({ method: "chat.answerNow", args: [orgId, messageId] });
      return new Promise((resolve) => {
        answer = resolve;
      });
    };
    // A double click: both land before the button turns disabled.
    const retry = within(receiptOf("e o login?")).getByRole("button", { name: "Tentar de novo" });
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    await settle(2);
    expect(calls(state, "chat.answerNow")).toHaveLength(1);
    expect(within(receiptOf("e o login?")).getByRole("button", { name: "Tentando de novo…" })).toBeTruthy();

    // The server starts her again: her new run shows, my line moves on.
    await push(socket, { type: "agent.thinking", threadId: null, runId: "r2", agentId: ADA_ID });
    await push(socket, { type: "message.claimed", messageId: asked.id, agentId: ADA_ID, runId: "r2" });
    await act(async () => answer({ runs: [{ agentId: ADA_ID, runId: "r2" }] }));
    await settle(3);
    expect(document.querySelector(".ac-msg__error-row")).toBeNull();
    expect(receiptOf("e o login?").textContent ?? "").not.toContain("Tentar de novo");
    expect(calls(state, "chat.answerNow")).toHaveLength(1);
    expect(calls(state, "chat.post")).toHaveLength(1);
  });

  /** The longest name an agent may have (80), and a CLI's reason at its 200 with an address that can't break. */
  const LONG_NAME = "Assistente de Atendimento ao Cliente para Contas Empresariais da América Latina";
  const LONG_DETAIL =
    "Failed to connect to MCP server github: request to https://api.githubcopilot.com/mcp/x/repos/readonly?installation_id=58204931&agent=0b6f2c9e-5d4a-4f7b-9a1e-3c8d2b7f6e10 timed out after 30000 ms";

  /**
   * Ada (the longest name) fails on a CLI's longest reason, said whole on the line under my message; Atlas fails on a
   * refused key, his line with its fix. In German too.
   */
  const worstCase = async (german: boolean) => {
    const seeded = seedState({ aiStatus: aiStatus(true) });
    const ada = seeded.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.name = LONG_NAME;
    const { socket, state, services } = await open(seeded);
    if (german)
      await act(async () => {
        await loadLocale("de", services.i18n);
        await services.i18n.changeLanguage("de");
      });
    const fail = async (agentId: string, runId: string, failure: Record<string, unknown>) => {
      const asked = state.messages.at(-1) as Message;
      const run = { threadId: null, runId, agentId };
      await push(socket, { type: "agent.thinking", ...run });
      await push(socket, { type: "message.claimed", messageId: asked.id, agentId, runId });
      await push(socket, { type: "agent.run", ...run, status: "failed", ...failure });
      await push(socket, { type: "run.finished", ...run, status: "failed", ...failure });
      await push(socket, {
        type: "message.handled",
        messageId: asked.id,
        agentId,
        runId,
        status: "failed",
        ...failure,
      });
      await settle(2);
    };
    await sendText("@ada e o login?");
    await fail(ADA_ID, "r-ada", {
      error: `cli_failed: Claude Code: ${LONG_DETAIL}`,
      errorCode: "run.cli_failed",
      errorParams: { brain: "Claude Code", detail: LONG_DETAIL },
    });
    // Said once, on the line under my message, whole and never cut: the address too, and its way out.
    expect(document.querySelector(".ac-msg__error-row")).toBeNull();
    const line = receiptOf("e o login?");
    expect(line.textContent).toContain(
      german
        ? `${LONG_NAME} konnte nicht antworten: Das Programm Claude Code wurde mit einem Fehler beendet:`
        : `${LONG_NAME} não conseguiu responder: o Claude Code parou com um erro:`,
    );
    expect(line.textContent).toContain("agent=0b6f2c9e-5d4a-4f7b-9a1e-3c8d2b7f6e10 timed out after 30000 ms");
    expect(within(line).getByRole("button", { name: services.i18n.t("receipts.retry") })).toBeTruthy();

    await sendText("@atlas e a chave?");
    await fail(ATLAS_ID, "r-atlas", {
      error: "provider_error: invalid_key@Claude: invalid x-api-key",
      errorCode: "run.provider_invalid_key",
      errorParams: { provider: "Claude", detail: "invalid x-api-key" },
    });
    // A refused key: the reason in a few words, its fix before Try again.
    const keyLine = receiptOf("e a chave?");
    expect(keyLine.textContent).toContain(services.i18n.t("receipts.why.provider_invalid_key", { provider: "Claude" }));
    expect(within(keyLine).getByRole("button", { name: services.i18n.t("noAi.rightHand.useKey") })).toBeTruthy();

    await sendText("@ada e o gemini?");
    const link = "https://accounts.google.com/signin/continue?ref=x";
    const detail = `Not eligible yet. Confirm it at ${link}`;
    await fail(ADA_ID, "r-ada-2", {
      error: `provider_error: plan_no_access@Gemini: ${detail}`,
      errorCode: "run.provider_plan_no_access",
      errorParams: { provider: "Gemini", detail, link },
    });
    // A plan its provider refused: the short reason on the line, the full words behind its ⓘ, the link a button,
    // and another account, never a key.
    const planLine = receiptOf("e o gemini?");
    const short = services.i18n.t("receipts.why.provider_plan_no_access", { provider: "Gemini" });
    expect(planLine.querySelector(".ac-hintline > span")?.textContent).toBe(short);
    expect(
      within(planLine).getByRole("button", { name: services.i18n.t("common.about", { label: short }) }),
    ).toBeTruthy();
    const opens = within(planLine).getByRole("link", { name: services.i18n.t("receipts.openProviderLink") });
    expect(opens.getAttribute("href")).toBe(link);
    expect(within(planLine).getByRole("link", { name: services.i18n.t("usageCard.changeAccount") })).toBeTruthy();
    expect(within(planLine).queryByRole("button", { name: services.i18n.t("noAi.rightHand.useKey") })).toBeNull();
  };

  test("worst case: the longest agent name, a CLI's longest reason with an address, a refused key with its fix", () =>
    worstCase(false));

  test("worst case in German: the same, its sentences longer", () => worstCase(true));
});
