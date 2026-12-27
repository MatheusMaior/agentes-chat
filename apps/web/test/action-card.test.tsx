import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type Actor, type Agent, ApiError, type Message } from "@agenteschat/client";
import { ptBR } from "@agenteschat/i18n";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { setNavigateAway } from "@/lib/navigate";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, meWithRole, NOW, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { hintOf } from "./hint";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

type State = ReturnType<typeof seedState>;

/** An agent's "Conectar uma IA" card in #eng (`meta.actionCard`), as `offer_connect_ai` posts it. */
const card = (id: string, params: Record<string, unknown>, minute = 0): Message => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: "Connect an AI: server text",
  mentionedAgentIds: [],
  agentRunId: `r-${id}`,
  meta: { bodyCode: "action_connect_ai", actionCard: { kind: "connect_ai", forUserId: "u-walter", params } },
  createdAt: new Date(NOW.getTime() + minute * 60_000).toISOString(),
});

const open = async (state: State, api = createFakeApi(state)) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(5);
};
const click = async (el: HTMLElement, rounds = 6) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
/** The message with this card: a waiting pill while it can be acted on, a decided one once done. */
const cardRow = (title: string) =>
  screen()
    .getAllByRole("article")
    .find((a) => a.querySelector(".rq-open, .rq-done, .rq")?.textContent?.includes(title)) as HTMLElement;
const dialog = (name: string) => screen().queryByRole("dialog", { name });
const withBrain = (state: State, agentId: string, kind: NonNullable<Agent["brain"]>["kind"]) => {
  const agent = state.agents.find((a) => a.id === agentId);
  if (agent) agent.brain = { kind, model: null };
};

describe("an agent's Connect card", () => {
  test("in place of its text: the step for the agents it names, the agent's line; Connect opens on that plan's steps, for one agent as for several", async () => {
    const state = seedState();
    // A plan thinks only for its owner's agents (ADR 0059 §3): Walter connects his for his own.
    for (const a of state.agents) a.ownerUserId = "u-walter";
    state.messages.push(
      card("c-ada", { what: "claude", agentIds: [ADA_ID], why: "Você pediu para a Ada usar o seu plano." }),
      card("c-both", { what: "claude", agentIds: [ATLAS_ID, ADA_ID], why: "Os dois com o seu plano." }, 1),
    );
    await open(state);
    const ada = cardRow("Conectar o plano do Claude para Ada");
    expect(ada.textContent).toContain("Você pediu para a Ada usar o seu plano.");
    expect(ada.textContent).not.toContain("server text");
    // The sky says whom it is for: Ada alone, then the two of them.
    const faces = (box: HTMLElement) => box.querySelectorAll(".team-scene__agent").length;
    await click(within(ada).getByRole("button", { name: "Conectar" }), 10);
    const one = dialog("Seu plano do Claude") as HTMLElement;
    expect(faces(one)).toBe(1);
    await click(within(one).getByRole("button", { name: "Fechar" }));
    await click(
      within(cardRow("Conectar o plano do Claude para Atlas e Ada")).getByRole("button", { name: "Conectar" }),
      10,
    );
    const both = dialog("Seu plano do Claude") as HTMLElement;
    expect(faces(both)).toBe(2);
  });

  test("an organization's key: no agent named, Add account on its key with its maker picked; it stays a button", async () => {
    const state = seedState();
    state.messages.push(
      card("c-key", { what: "api_key", provider: "openai", agentIds: [], why: "Sua chave da OpenAI." }),
    );
    await open(state);
    const row = cardRow("Conectar uma chave de API");
    expect(row.textContent).not.toContain("Conectado");
    await click(within(row).getByRole("button", { name: "Conectar" }));
    // The workspace's key, as in Settings: Add account's own key step, never Connect's dialog.
    expect(dialog("Conectar uma IA")).toBeNull();
    const add = screen().getByRole("dialog") as HTMLElement;
    expect(within(add).getByRole("heading", { name: "Conectar uma chave de API" })).toBeTruthy();
    expect(within(add).getByRole("combobox", { name: "Provedor" }).textContent).toBe("OpenAI");
  });

  test("done from live data: 'Conectado' once its agents think (with that plan, for a plan's card)", async () => {
    const state = seedState({
      aiStatus: {
        any: true,
        agents: [
          { agentId: ADA_ID, state: "ready" },
          { agentId: ATLAS_ID, state: "no_ai", reason: "no_key" },
        ],
      },
    });
    withBrain(state, ADA_ID, "claude_code");
    state.messages.push(
      card("c-claude", { what: "claude", agentIds: [ADA_ID], why: "Plano do Claude." }),
      card("c-chatgpt", { what: "chatgpt", agentIds: [ADA_ID], why: "Plano do ChatGPT." }, 1),
      card("c-atlas", { agentIds: [ATLAS_ID], why: "O Atlas ainda não tem IA." }, 2),
    );
    await open(state);
    const claude = cardRow("Conectar o plano do Claude para Ada");
    expect(within(claude).queryByRole("button", { name: "Conectar" })).toBeNull();
    expect(claude.textContent).toContain("Conectado");
    // A decided pill, no longer waiting.
    expect(claude.querySelector(".rq-open")).toBeNull();
    expect(claude.querySelector(".rq-done__mark[data-done]")).not.toBeNull();
    // Ada thinks, but not with a ChatGPT plan; Atlas has no AI yet.
    for (const title of ["Conectar o plano do ChatGPT para Ada", "Conectar uma IA para Atlas"]) {
      const row = cardRow(title);
      expect(row.textContent).not.toContain("Conectado");
      expect(within(row).getByRole("button", { name: "Conectar" })).toBeTruthy();
    }
  });
});

describe("an agent's card to connect an app or an MCP server, and to invite people", () => {
  /** A card `offer_connect_app` / `offer_invites` posts as Atlas in #eng. */
  const offer = (id: string, kind: string, params: Record<string, unknown>, minute = 0): Message => ({
    ...card(id, {}, minute),
    body: "server text",
    meta: { bodyCode: "action_connect_app", actionCard: { kind, forUserId: "u-walter", params } },
  });
  const type = async (el: HTMLElement, value: string) => {
    await act(async () => fireEvent.change(el, { target: { value } }));
    await settle(2);
  };

  test("an MCP server's address: Conectar opens connecting by address with it filled in; once connected, one line", async () => {
    const state = seedState();
    state.messages.push(
      offer("c-mcp", "connect_app", {
        url: "https://oauth.acme.example.com/mcp",
        signIn: "oauth",
        scopes: ["read", "write"],
        why: "Você pediu o MCP da Acme.",
      }),
    );
    await open(state);
    const row = cardRow("Conectar oauth.acme.example.com");
    expect(row.textContent).toContain("Você pediu o MCP da Acme.");
    expect(row.textContent).toContain("Entra com uma conta · Pede: read, write");
    expect(row.textContent).not.toContain("server text");
    await click(within(row).getByRole("button", { name: "Conectar" }));
    const flow = screen().getByRole("dialog", { name: /^Conectar pelo endereço/ });
    expect((within(flow).getByLabelText("Endereço do servidor MCP") as HTMLInputElement).value).toBe(
      "https://oauth.acme.example.com/mcp",
    );
    // Its name is one of the advanced settings.
    await click(within(flow).getByText("Configurações avançadas"), 2);
    await type(within(flow).getByLabelText("Nome"), "Acme");
    await click(within(flow).getByRole("button", { name: "Conectar" }), 8);
    // Done: the server by the name it was connected under, and who uses it (the dialog's own sentence).
    const done = cardRow("Conectado: Acme");
    expect(done.querySelector(".rq-open")).toBeNull();
    // The judge's guess comes in asking too (ADR 0016 addendum of 2026-12-09).
    expect(done.textContent).toContain("2 ações pedem aprovação no chat.");
  });

  test("a catalog service connects straight away, asking only what its server wants; with no address, connecting by address asks for it", async () => {
    const state = seedState({ connections: [] });
    state.messages.push(
      offer("c-linear", "connect_app", { connector: "linear", why: "Para ler as issues." }),
      offer("c-any", "connect_app", { why: "Me passe o endereço no diálogo." }, 1),
    );
    await open(state);
    await click(within(cardRow("Conectar Linear")).getByRole("button", { name: "Conectar" }));
    expect(state.calls.find((c) => c.method === "customConnectors.connect")?.args[1]).toMatchObject({
      serverUrl: "https://mcp.linear.app/mcp",
    });
    // This server answers that it wants a key: only that is asked, under its name.
    const linear = dialog("Linear") as HTMLElement;
    expect(linear.querySelector(".ac-dialog__desc")?.textContent).toBe("mcp.linear.app pede uma chave de API.");
    await click(within(linear).getByRole("button", { name: "Fechar" }));
    await click(within(cardRow("Adicionar um servidor MCP")).getByRole("button", { name: "Conectar" }));
    const flow = screen().getByRole("dialog", { name: /^Conectar pelo endereço/ });
    expect((within(flow).getByLabelText("Endereço do servidor MCP") as HTMLInputElement).value).toBe("");
  });

  test("a server whose sign-in stopped working: the card signs that one in again, never a second one beside it", async () => {
    const state = seedState({ connections: [] });
    const api = createFakeApi(state);
    const serverUrl = "https://oauth.acme.example.com/mcp";
    const made = await api.customConnectors.connect(ORG_ID, { serverUrl, label: "Acme", returnTo: "/" });
    const list = api.customConnectors.list;
    api.customConnectors.list = async (orgId) =>
      (await list(orgId)).map((s) => ({ ...s, status: "needs_reconnect" as const }));
    state.messages.push(offer("c-mcp", "connect_app", { url: serverUrl, why: "Para ler os pedidos." }));
    await open(state, api);
    const row = cardRow("Conectar oauth.acme.example.com");
    expect(within(row).queryByRole("button", { name: "Conectar" })).toBeNull();
    await click(within(row).getByRole("button", { name: "Reconectar" }), 4);
    const calls = state.calls.filter((c) => c.method === "customConnectors.connect");
    expect(calls).toHaveLength(2);
    const id = made.status === "connected" ? made.server.id : (await list(ORG_ID))[0]?.id;
    expect(calls[1]?.args[1]).toMatchObject({ serverUrl, connectionId: id });
  });

  test("invites: Convidar opens the invite dialog with the addresses in it; done once they're invited", async () => {
    const state = seedState();
    state.messages.push(
      offer("c-inv", "invite_people", { emails: ["ana@example.com", "bia@example.com"], why: "O time de design." }),
    );
    await open(state);
    const row = cardRow("Convidar 2 pessoas");
    expect(row.textContent).toContain("ana@example.com, bia@example.com");
    await click(within(row).getByRole("button", { name: "Convidar" }));
    const invite = dialog("Convidar para a Acme") as HTMLElement;
    expect(invite.textContent).toContain("ana@example.com");
    expect(invite.textContent).toContain("bia@example.com");
    cleanup();

    const sent = seedState();
    sent.messages.push(offer("c-inv", "invite_people", { emails: ["ana@example.com"], why: "Design." }));
    sent.invitations.push({
      id: "i-ana",
      email: "ana@example.com",
      role: "member",
      status: "pending",
      expiresAt: NOW.toISOString(),
      createdAt: NOW.toISOString(),
    });
    await open(sent);
    const done = cardRow("ana@example.com");
    expect(done.querySelector(".rq-open")).toBeNull();
    expect(done.textContent).toContain("Convite enviado: ana@example.com");
  });
});

describe("an older pause card (ADR 0089)", () => {
  test("a plain past line in my language, with no Continuar", async () => {
    const state = seedState();
    state.messages.push({
      ...card("p-runs", {}),
      body: "Ada and Atlas stopped to check with you: server text",
      meta: {
        bodyCode: "stretch_paused_runs",
        bodyParams: { agents: "Ada, Atlas", count: 2 },
        actionCard: { kind: "stretch_paused", stretchId: "s-1", state: "paused", reason: "runs", limit: 50 },
      },
    });
    await open(state);
    const row = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("pararam para checar com você antes de continuar")) as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.textContent).not.toContain("server text");
    expect(within(row).queryByRole("button", { name: "Continuar" })).toBeNull();
  });
});

/** Opens a waiting pill's ⋯ from the keyboard, as Radix menus open in a test: its menu. */
const pillMenu = async (pill: HTMLElement) => {
  const more = within(pill).getByRole("button", { name: "Mais opções" });
  more.focus();
  await act(async () => {
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.keyUp(more, { key: "Enter" });
  });
  await settle(2);
  return screen().getByRole("menu");
};
/** "Ver fila" from the plan wait's ⋯ under Atlas's note. */
const seeQueue = async () => {
  await pillMenu(screen().getByRole("group", { name: /^Atlas volta/ }));
  await click(screen().getByRole("menuitem", { name: "Ver fila" }));
};
const menuItems = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent);

describe("what waits on a plan's limit: Não rodar", () => {
  /** Atlas's "I'll answer when the plan resets" in #eng, naming the run it holds. */
  const note = (id: string, usageWait: Record<string, unknown>, minute = 0): Message => ({
    ...card(id, {}, minute),
    body: "The Claude plan hit its limit: server text",
    meta: {
      bodyCode: "plan_limit_wait_unknown",
      bodyParams: { plan: "Claude" },
      usageWait: { code: "plan_limit", runId: `r-${id}`, forUserId: "u-joao", ...usageWait },
    },
  });

  test("one waiting pill under the note: who waits and until when, the rest behind its ⋯; canceled, it offers nothing", async () => {
    const state = seedState();
    const at = new Date(NOW.getTime() + 3 * 3600_000).toISOString();
    state.messages.push(note("w-open", {}), note("w-at", { resetsAt: at }, 1), note("w-done", { canceled: true }, 2));
    await open(state);
    const pill = screen().getByRole("group", { name: "Atlas volta quando o plano renovar" });
    // The square, the sentence and the ⋯: no button of its own on the line.
    expect(
      within(pill)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Mais opções"]);
    expect(pill.querySelector(".rq-wait")).not.toBeNull();
    expect(menuItems(await pillMenu(pill))).toEqual([
      "Tentar agora",
      "Conectar uma IA",
      "Escolher quem pensa",
      "Ver fila",
      "Não rodar",
    ]);
    await click(screen().getByRole("menuitem", { name: "Não rodar" }));
    expect(state.calls.some((c) => c.method === "agents.cancelRun" && c.args[1] === "r-w-open")).toBe(true);
    expect(screen().getByRole("group", { name: /^Atlas volta às \d{2}:\d{2}$/ })).toBeTruthy();
    const done = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("Cancelado. Não vai rodar quando o limite voltar.")) as HTMLElement;
    expect(done).toBeTruthy();
    expect(within(done).queryByRole("group", { name: /^Atlas volta/ })).toBeNull();
  });

  test("a note that speaks for later turns: its ⋯ says how many Não rodar stops", async () => {
    const state = seedState();
    state.messages.push(note("w-three", { runIds: ["r-later-1", "r-later-2"] }));
    await open(state);
    const pill = screen().getByRole("group", { name: "Atlas volta quando o plano renovar" });
    expect(menuItems(await pillMenu(pill))).toEqual([
      "Tentar agora",
      "Conectar uma IA",
      "Escolher quem pensa",
      "Ver fila",
      "Não rodar estas 3",
    ]);
  });

  test("Tentar agora asks the plan again and says so; the note stays", async () => {
    const state = seedState();
    state.messages.push(note("w-try", {}));
    await open(state);
    const pill = () => screen().getByRole("group", { name: "Atlas volta quando o plano renovar" });
    await pillMenu(pill());
    await click(screen().getByRole("menuitem", { name: "Tentar agora" }), 4);
    expect(state.calls.some((c) => c.method === "agents.retryUsageQueue" && c.args[1] === ATLAS_ID)).toBe(true);
    expect(document.body.textContent).toContain("Tentando agora");
    expect(pill()).toBeTruthy();
  });

  test("Tentar agora where the plan may charge its owner says why, never that it is trying", async () => {
    const state = seedState();
    state.messages.push(note("w-charge", {}));
    state.retryUsageError = new ApiError(409, "run.retry_may_charge", "Refused");
    await open(state);
    await pillMenu(screen().getByRole("group", { name: "Atlas volta quando o plano renovar" }));
    await click(screen().getByRole("menuitem", { name: "Tentar agora" }), 4);
    expect(document.body.textContent).toContain("Tentar agora poderia gastar o uso pago do dono do plano");
    expect(document.body.textContent).not.toContain("Tentando agora");
  });

  test("Tentar agora only at a plan's limit, and only for who may let it go on", async () => {
    const state = seedState();
    const budget = note("w-budget", {});
    state.messages.push({ ...budget, meta: { ...budget.meta, bodyCode: "budget_wait" } });
    await open(state);
    expect(menuItems(await pillMenu(screen().getByRole("group", { name: /^Atlas volta/ })))).not.toContain(
      "Tentar agora",
    );
    cleanup();

    const theirs = seedState();
    theirs.agents = theirs.agents.map((a) =>
      a.id === ATLAS_ID ? { ...a, ownerUserId: "u-ana", canManage: false } : a,
    );
    theirs.messages.push(note("w-theirs", { forUserId: "u-ana" }));
    await open(theirs);
    const items = menuItems(await pillMenu(screen().getByRole("group", { name: /^Atlas volta/ })));
    expect(items).toEqual(["Ver fila"]);
  });

  test("for who may change its AI: Conectar uma IA opens in place, never another page", async () => {
    const state = seedState();
    state.messages.push(note("w-add", {}));
    await open(state);
    await pillMenu(screen().getByRole("group", { name: "Atlas volta quando o plano renovar" }));
    await click(screen().getByRole("menuitem", { name: "Conectar uma IA" }));
    await settle(8);
    expect(screen().getByRole("dialog", { name: "Conectar uma IA" })).toBeTruthy();
  });

  test("Escolher quem pensa opens the agent's own picker in place", async () => {
    const state = seedState();
    state.messages.push(note("w-pick", {}));
    await open(state);
    await pillMenu(screen().getByRole("group", { name: "Atlas volta quando o plano renovar" }));
    await click(screen().getByRole("menuitem", { name: "Escolher quem pensa" }));
    await settle(8);
    expect((await screen().findByRole("dialog")).textContent).toContain("Quem pensa");
  });

  test("Ver fila: one short row each in order, Não rodar only where the viewer may, Não rodar nenhuma for all", async () => {
    const state = seedState();
    state.messages.push(note("w-line", {}));
    const row = (runId: string, over: Record<string, unknown> = {}) => ({
      runId,
      kind: "conversation" as const,
      channelId: ENG_ID,
      threadId: null,
      channelKind: "channel",
      channelName: "eng",
      messageId: "w-line",
      askers: ["u-joao"],
      since: new Date(NOW.getTime() - 3 * 24 * 3600_000).toISOString(),
      after: { count: 12, names: ["Nina", "Ada"] },
      state: "queued" as const,
      title: null,
      mayStop: true,
      ...over,
    });
    state.usageQueues = {
      [ATLAS_ID]: {
        agentId: ATLAS_ID,
        reason: "plan",
        plan: "Claude",
        resetsAt: null,
        sharedWith: [ADA_ID],
        chain: 2,
        rows: [
          row("r-a", { state: "answering" }),
          row("r-b"),
          row("r-c", { channelName: "vendas", askers: ["u-ana"], mayStop: false }),
        ],
        hidden: 1,
        mayStopAll: true,
        closed: [],
      },
    };
    await open(state);
    await seeQueue();
    const dialog = await screen().findByRole("dialog");
    // One title for the phase: it answers the first one, so it is picking up. The shared plan only behind the ⓘ.
    expect(dialog.querySelector(".ac-dialog__title")?.textContent).toContain("Atlas está retomando");
    expect(within(dialog).getByRole("button", { name: "Sobre a fila" })).toBeTruthy();
    // Every account of its order at its limit comes first behind the ⓘ.
    expect(hintOf("a fila", dialog).text).toBe(
      "As 2 contas do Claude chegaram ao limite. Ada usa o mesmo plano do Claude. As conversas dos dois entram na mesma fila.",
    );
    expect(dialog.textContent).not.toContain("mensagens depois");
    expect(dialog.textContent).not.toContain("Ver conversa");
    // Nothing skipped: no switch, the list alone.
    expect(within(dialog).queryByRole("radiogroup")).toBeNull();
    const rows = Array.from(dialog.querySelectorAll(".uq__row")) as HTMLElement[];
    expect(rows.map((r) => r.querySelector(".uq__n")?.textContent)).toEqual(["1", "2", "3"]);
    expect(rows[0]?.textContent).toContain("Respondendo");
    expect(rows[2]?.textContent).toContain("#vendas");
    // "Não rodar" only where the viewer may use it: not on the one answering, not on someone else's.
    expect(within(dialog).getAllByRole("button", { name: "Não rodar" })).toHaveLength(1);
    expect(within(rows[2] as HTMLElement).queryByRole("button", { name: "Não rodar" })).toBeNull();
    expect(dialog.textContent).toContain("+1 que você não vê");
    expect(within(dialog).getByRole("button", { name: "Trocar a IA do Atlas" })).toBeTruthy();
    await click(within(dialog).getByRole("button", { name: "Não rodar" }));
    expect(state.calls.some((c) => c.method === "agents.cancelRun" && c.args[1] === "r-b")).toBe(true);
    // Counts only what is still in line: two rows and the hidden one, never the one answering.
    await click(within(dialog).getByRole("button", { name: "Não rodar nenhuma" }));
    expect(dialog.textContent).toContain("Não rodar as 3?");
    await click(within(dialog).getByRole("button", { name: "Sim, não rodar" }));
    expect(state.calls.some((c) => c.method === "agents.cancelUsageQueue" && c.args[1] === ATLAS_ID)).toBe(true);
  });

  test("a routine waiting in the line: Não rodar asks first", async () => {
    const state = seedState();
    state.messages.push(note("w-routine", {}));
    state.usageQueues = {
      [ATLAS_ID]: {
        agentId: ATLAS_ID,
        reason: "plan",
        plan: "Claude",
        resetsAt: null,
        sharedWith: [],
        rows: [
          {
            runId: "r-routine",
            kind: "routine",
            channelId: "room",
            threadId: null,
            channelKind: "dm",
            channelName: null,
            messageId: "m-room",
            askers: [],
            since: NOW.toISOString(),
            after: { count: 0, names: [] },
            state: "queued",
            title: "Backups",
            mayStop: true,
          },
        ],
        hidden: 0,
        mayStopAll: false,
        closed: [],
      },
    };
    await open(state);
    await seeQueue();
    const canceled = () => state.calls.some((c) => c.method === "agents.cancelRun" && c.args[1] === "r-routine");
    await click(within(await screen().findByRole("dialog")).getByRole("button", { name: "Não rodar" }));
    const ask = screen().getByRole("dialog", { name: "Parar “Backups”?" });
    expect(canceled()).toBe(false);
    await click(within(ask).getByRole("button", { name: "Não rodar" }));
    expect(canceled()).toBe(true);
  });

  test("the whole row opens its conversation, with the dialog closed", async () => {
    const state = seedState();
    state.messages.push(note("w-open", {}));
    state.usageQueues = {
      [ATLAS_ID]: {
        agentId: ATLAS_ID,
        reason: "plan",
        plan: "Claude",
        resetsAt: null,
        sharedWith: [],
        rows: [
          {
            runId: "r-o",
            kind: "conversation",
            channelId: ENG_ID,
            threadId: null,
            channelKind: "channel",
            channelName: "eng",
            messageId: "w-open",
            askers: ["u-joao"],
            since: NOW.toISOString(),
            after: { count: 0, names: [] },
            state: "queued",
            title: null,
            mayStop: false,
          },
        ],
        hidden: 0,
        mayStopAll: false,
        closed: [],
      },
    };
    await open(state);
    await seeQueue();
    const dialog = await screen().findByRole("dialog");
    // Not the owner: no bulk action, no footer.
    expect(within(dialog).queryByRole("button", { name: "Não rodar nenhuma" })).toBeNull();
    await click(dialog.querySelector(".uq__open") as HTMLElement);
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("a catch-up skipped as already handled says why, with Responder mesmo assim; pressed, it says who asked", async () => {
    const state = seedState();
    const at = new Date().toISOString();
    const closed = { reason: "solved", who: { name: "Nina", userId: "u-nina" }, askers: ["u-joao"], at };
    state.messages.push(
      note("w-skip", { ended: true, closed }),
      note(
        "w-asked",
        { ended: true, closed, continuedRunId: "r-new", continuedByUserId: "u-joao", continuedByName: "João" },
        1,
      ),
    );
    await open(state);
    const rows = screen().getAllByRole("article");
    const skipped = rows.find(
      (a) => a.textContent?.includes("Não respondi: Nina já cuidou disso.") && !a.textContent.includes("pediu"),
    ) as HTMLElement;
    expect(within(skipped).queryByRole("button", { name: "Não rodar" })).toBeNull();
    await click(within(skipped).getByRole("button", { name: "Responder mesmo assim" }));
    expect(state.calls.some((c) => c.method === "agents.continueRun" && c.args[1] === "r-w-skip")).toBe(true);
    const asked = rows.find((a) => a.textContent?.includes("João pediu para eu responder mesmo assim.")) as HTMLElement;
    expect(asked).toBeTruthy();
    expect(within(asked).queryByRole("button", { name: "Responder mesmo assim" })).toBeNull();
  });

  test("Puladas: what it skipped in the last day, why in the dialog's voice, Responder mesmo assim for who may", async () => {
    const state = seedState();
    state.messages.push(note("w-q", {}));
    const at = new Date().toISOString();
    const skipped = (runId: string, closed: Record<string, unknown>, mayAnswer: boolean) => ({
      runId,
      channelId: ENG_ID,
      threadId: null,
      channelKind: "channel",
      channelName: "eng",
      messageId: `m-${runId}`,
      closed: { askers: ["u-joao"], at, ...closed } as never,
      continuedRunId: null,
      mayAnswer,
    });
    state.usageQueues = {
      [ATLAS_ID]: {
        agentId: ATLAS_ID,
        reason: "plan",
        plan: "Claude",
        resetsAt: null,
        sharedWith: [],
        rows: [
          {
            runId: "r-w",
            kind: "conversation",
            channelId: ENG_ID,
            threadId: null,
            channelKind: "channel",
            channelName: "eng",
            messageId: "w-q",
            askers: ["u-joao"],
            since: at,
            after: { count: 0, names: [] },
            state: "queued",
            title: null,
            mayStop: true,
          },
        ],
        hidden: 0,
        mayStopAll: true,
        closed: [
          skipped("r-s1", { reason: "solved", who: { name: "Nina" } }, true),
          skipped("r-s2", { reason: "withdrawn", who: { name: "João" } }, false),
        ],
      },
    };
    await open(state);
    await seeQueue();
    const dialog = await screen().findByRole("dialog");
    expect(dialog.querySelector(".ac-dialog__title")?.textContent).toBe("Atlas volta quando o plano renovar");
    // Both lists have something: the switch, on Na fila, with one count each.
    const queued = within(dialog).getByRole("radio", { name: /Na fila/ });
    expect(queued.getAttribute("aria-checked")).toBe("true");
    expect(queued.textContent).toContain("1");
    expect(dialog.textContent).not.toContain("Nina já cuidou disso");
    await click(within(dialog).getByRole("radio", { name: /Puladas/ }));
    expect(dialog.textContent).toContain("Nina já cuidou disso");
    expect(dialog.textContent).toContain("João disse que não precisa mais");
    expect(dialog.textContent).not.toContain("Não respondi");
    // The footer is the line's: not on Puladas.
    expect(within(dialog).queryByRole("button", { name: "Não rodar nenhuma" })).toBeNull();
    expect(within(dialog).getAllByRole("button", { name: "Responder mesmo assim" })).toHaveLength(1);
    await click(within(dialog).getByRole("button", { name: "Responder mesmo assim" }));
    expect(state.calls.some((c) => c.method === "agents.continueRun" && c.args[1] === "r-s1")).toBe(true);
  });

  test("Ver fila under a skipped catch-up's note opens on Puladas", async () => {
    const state = seedState();
    const at = new Date().toISOString();
    const closed = { reason: "solved", who: { name: "Nina", userId: "u-nina" }, askers: ["u-joao"], at };
    state.messages.push(note("w-skipped", { ended: true, closed }));
    state.usageQueues = {
      [ATLAS_ID]: {
        agentId: ATLAS_ID,
        reason: "plan",
        plan: "Claude",
        resetsAt: null,
        sharedWith: [],
        rows: [
          {
            runId: "r-w",
            kind: "conversation",
            channelId: ENG_ID,
            threadId: null,
            channelKind: "channel",
            channelName: "eng",
            messageId: "w-skipped",
            askers: ["u-joao"],
            since: at,
            after: { count: 0, names: [] },
            state: "queued",
            title: null,
            mayStop: true,
          },
        ],
        hidden: 0,
        mayStopAll: true,
        closed: [
          {
            runId: "r-w-skipped",
            channelId: ENG_ID,
            threadId: null,
            channelKind: "channel",
            channelName: "eng",
            messageId: "w-skipped",
            closed: closed as never,
            continuedRunId: null,
            mayAnswer: true,
          },
        ],
      },
    };
    await open(state);
    const row = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("Não respondi: Nina já cuidou disso.")) as HTMLElement;
    await click(within(row).getByRole("button", { name: "Ver fila" }));
    const dialog = await screen().findByRole("dialog");
    expect(
      within(dialog)
        .getByRole("radio", { name: /Puladas/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(dialog.textContent).toContain("Nina já cuidou disso");
  });

  test("back at work, the note offers nothing to cancel", async () => {
    const state = seedState();
    state.messages.push(note("w-back", { ended: true }));
    await open(state);
    const row = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("Respondo assim que ele renovar")) as HTMLElement;
    expect(within(row).queryByRole("button", { name: "Não rodar" })).toBeNull();
  });

  test("a member who doesn't own the agent sees who waits, a still square, and only Ver fila behind the ⋯", async () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.role = "member";
    state.messages.push(note("w-theirs", {}));
    await open(state);
    const pill = screen().getByRole("group", { name: "Atlas volta quando o plano renovar" });
    expect(pill.querySelector(".rq-wait--still")).not.toBeNull();
    expect(menuItems(await pillMenu(pill))).toEqual(["Ver fila"]);
  });

  test("a long-work pause's card: Continuar agora on the line, Não rodar behind its ⋯; canceled, it says so", async () => {
    const state = seedState();
    const usageCard = (id: string, over: Record<string, unknown>, minute = 0): Message => ({
      ...card(id, {}, minute),
      body: "Atlas paused this work: server text",
      meta: {
        bodyCode: "usage_paused",
        bodyParams: { agent: "Atlas", plan: "Claude", percent: "96", window: "five_hour" },
        actionCard: {
          kind: "usage_paused",
          state: "paused",
          runId: `r-${id}`,
          waitId: "w1",
          agentId: ATLAS_ID,
          forUserId: "u-walter",
          source: "plan",
          percent: 96,
          window: "five_hour",
          plan: "Claude",
          continuedByUserId: null,
          continuedAt: null,
          ...over,
        },
      },
    });
    state.messages.push(usageCard("u-open", {}), usageCard("u-done", { state: "canceled" }, 1));
    await open(state);
    const cards = screen()
      .getAllByRole("article")
      .filter((a) => a.querySelector(".rq-open, .rq-done"));
    const paused = cards.find((a) => within(a).queryByRole("button", { name: "Continuar agora" })) as HTMLElement;
    await pillMenu(paused);
    await click(screen().getByRole("menuitem", { name: "Não rodar" }));
    expect(state.calls.some((c) => c.method === "agents.cancelRun" && c.args[1] === "r-u-open")).toBe(true);
    expect(cards.some((a) => a.textContent?.includes("Cancelado. Não vai rodar quando o limite voltar."))).toBe(true);
    cleanup();

    const held = createFakeApi(state);
    held.agents.cancelRun = () => new Promise(() => {});
    state.messages.push(usageCard("u-held", {}, 2));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: held });
    await settle(5);
    const waiting = screen()
      .getAllByRole("article")
      .find((a) => a.querySelector(".rq-open") && within(a).queryByRole("button", { name: "Continuar agora" }));
    await pillMenu(waiting as HTMLElement);
    await click(screen().getByRole("menuitem", { name: "Não rodar" }));
    const go = within(waiting as HTMLElement).getByRole("button", { name: "Continuar agora" });
    expect(go.closest("fieldset[disabled]")).not.toBeNull();
  });
});

describe("an agent's card to install or update a skill", () => {
  const offer = (id: string, kind: string, params: Record<string, unknown>): Message => ({
    ...card(id, {}),
    body: "server text",
    meta: { bodyCode: "action_install_skill", actionCard: { kind, forUserId: "u-walter", params } },
  });

  test("Instalar opens Instalar skill on the link, its skills read to pick, and its box turns them on for the agent", async () => {
    const state = seedState();
    const link = "https://github.com/acme/skills/tree/main/deploy";
    state.messages.push(offer("c-skill", "install_skill", { url: link, why: "Faz deploys." }));
    await open(state);
    const row = cardRow("Instalar uma skill");
    expect(row.textContent).toContain("Faz deploys.");
    expect(row.textContent).toContain(link);
    await click(within(row).getByRole("button", { name: "Instalar" }), 8);
    const install = dialog("Instalar skill") as HTMLElement;
    expect((within(install).getByRole("textbox", { name: "Link do GitHub" }) as HTMLInputElement).value).toBe(link);
    // Reading the link installs nothing, so it names no agent.
    expect(state.calls.filter((c) => c.method === "skills.import").map((c) => c.args[1])).toEqual([
      { url: link, list: true },
    ]);
    const box = within(install).getByRole("checkbox", { name: "Fica ligada para Atlas" });
    expect(box.getAttribute("aria-checked")).toBe("true");
    // Kept for the way back from connecting GitHub on its site.
    expect(JSON.parse(sessionStorage.getItem("agentes.skills.installFor") ?? "null")).toEqual({
      url: link,
      agentId: ATLAS_ID,
    });
    await click(within(install).getByRole("checkbox", { name: /deploy/ }));
    await click(within(install).getByRole("button", { name: "Instalar" }));
    await settle(6);
    expect(state.calls.find((c) => c.method === "skills.importPicked")?.args.slice(1)).toEqual([
      link,
      ["skills/deploy"],
      ATLAS_ID,
    ]);
  });

  test("a .zip sent in the conversation: Instalar reads it from Drive, its one skill picked, and installs it on for the agent", async () => {
    const state = seedState();
    const kit = { file: "f-kit", name: "kit-main.zip", skills: ["deploy"], why: "Faz deploys." };
    state.messages.push(offer("c-zip", "install_skill", kit));
    await open(state);
    const row = cardRow("Instalar uma skill");
    expect(row.textContent).toContain("Faz deploys.");
    expect(row.textContent).toContain("kit-main.zip");
    await click(within(row).getByRole("button", { name: "Instalar" }), 8);
    const install = dialog("Instalar skill") as HTMLElement;
    expect(install.textContent).toContain("kit-main.zip");
    // Read on the server by its Drive id, nothing installed yet; no GitHub link kept for the way back.
    expect(state.calls.filter((c) => c.method === "skills.import").map((c) => c.args[1])).toEqual([
      { fileId: "f-kit", list: true },
    ]);
    expect(sessionStorage.getItem("agentes.skills.installFor")).toBeNull();
    expect(
      within(install)
        .getByRole("checkbox", { name: /deploy/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(install).getByRole("checkbox", { name: "Fica ligada para Atlas" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await click(within(install).getByRole("button", { name: "Instalar" }));
    await settle(6);
    expect(state.calls.find((c) => c.method === "skills.importPickedFile")?.args.slice(1)).toEqual([
      "f-kit",
      ["skills/deploy"],
      ATLAS_ID,
    ]);
    // Done once the library has every skill its .zip names.
    await settle(8);
    expect(cardRow("Instalada")?.textContent).toContain("Instalada: kit-main.zip");
  });

  test("unchecked, or on a link typed over the card's, what installs goes on for nobody; a same name says it replaces", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    await api.skills.create(ORG_ID, { name: "deploy", description: "O deploy de hoje.", body: "# Deploy" });
    const link = "https://github.com/acme/skills/tree/main/deploy";
    state.messages.push(offer("c-skill", "install_skill", { url: link, why: "Faz deploys." }));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    await click(within(cardRow("Instalar uma skill")).getByRole("button", { name: "Instalar" }), 8);
    const install = () => within(dialog("Instalar skill") as HTMLElement);
    expect(dialog("Instalar skill")?.textContent).toContain("Substitui a skill deploy já instalada");
    const retype = async (value: string) => {
      await act(async () =>
        fireEvent.change(install().getByRole("textbox", { name: "Link do GitHub" }), { target: { value } }),
      );
      await settle(3);
    };
    await retype("https://github.com/acme/other");
    expect(install().queryByRole("checkbox", { name: /Fica ligada/ })).toBeNull();
    await retype(link);
    await click(install().getByRole("checkbox", { name: "Fica ligada para Atlas" }));
    // Back on the card's link, unchecked: the link installs at once, for nobody.
    await click(install().getByRole("button", { name: "Instalar" }), 8);
    expect(state.calls.filter((c) => c.method === "skills.import").map((c) => c.args[1])).toEqual([
      { url: link, list: true },
      { url: link },
    ]);
  });

  test("reopened, the dialog reads the card's link again; a pick named like a removed skill says it replaces it", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const old = await api.skills.create(ORG_ID, { name: "deploy", description: "O deploy antigo.", body: "# Deploy" });
    await api.skills.remove(ORG_ID, old.id);
    const link = "https://github.com/acme/skills/tree/main/deploy";
    state.messages.push(offer("c-skill", "install_skill", { url: link, why: "Faz deploys." }));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    const openIt = () => click(within(cardRow("Instalar uma skill")).getByRole("button", { name: "Instalar" }), 8);
    await openIt();
    expect(dialog("Instalar skill")?.textContent).toContain("Substitui a skill deploy removida");
    await click(within(dialog("Instalar skill") as HTMLElement).getByRole("button", { name: "Cancelar" }), 4);
    await openIt();
    expect(dialog("Instalar skill")?.textContent).toContain("Substitui a skill deploy removida");
    expect(state.calls.filter((c) => c.method === "skills.import").map((c) => c.args[1])).toEqual([
      { url: link, list: true },
      { url: link, list: true },
    ]);
  });

  test("a card by an agent archived since shows no box and turns nothing on", async () => {
    const link = "https://github.com/acme/skills/tree/main/deploy";
    const installFrom = async (state: ReturnType<typeof seedState>, author: string) => {
      state.messages.push({
        ...offer("c-skill", "install_skill", { url: link, why: "Faz deploys." }),
        author: { type: "agent", id: author },
      });
      await open(state);
      await click(within(cardRow("Instalar uma skill")).getByRole("button", { name: "Instalar" }), 8);
      const install = within(dialog("Instalar skill") as HTMLElement);
      expect(install.queryByRole("checkbox", { name: /Fica ligada/ })).toBeNull();
      await click(install.getByRole("checkbox", { name: /deploy/ }));
      await click(install.getByRole("button", { name: "Instalar" }));
      await settle(6);
      expect(state.calls.find((c) => c.method === "skills.importPicked")?.args.slice(1)).toEqual([
        link,
        ["skills/deploy"],
      ]);
      cleanup();
    };
    const archived = seedState();
    const atlas = archived.agents.find((a) => a.id === ATLAS_ID);
    archived.agents = archived.agents.filter((a) => a.id !== ATLAS_ID);
    archived.former = [
      { id: ATLAS_ID, name: atlas?.name ?? "Atlas", role: atlas?.role ?? "", appearance: null, deleted: false },
    ];
    await installFrom(archived, ATLAS_ID);
  });

  test("a link typed over the card's, or a repository picked from the connected GitHub, installs for nobody", async () => {
    const link = "https://github.com/acme/skills/tree/main/deploy";
    const picked = (state: ReturnType<typeof seedState>) =>
      state.calls.filter((c) => c.method === "skills.importPicked").map((c) => c.args.slice(1));
    const typedOver = seedState();
    typedOver.messages.push(offer("c-skill", "install_skill", { url: link, why: "Faz deploys." }));
    await open(typedOver);
    await click(within(cardRow("Instalar uma skill")).getByRole("button", { name: "Instalar" }), 8);
    const install = () => within(dialog("Instalar skill") as HTMLElement);
    const other = "https://github.com/acme/other";
    await act(async () =>
      fireEvent.change(install().getByRole("textbox", { name: "Link do GitHub" }), { target: { value: other } }),
    );
    await click(install().getByRole("button", { name: "Instalar" }), 8);
    await click(install().getByRole("checkbox", { name: /deploy/ }));
    await click(install().getByRole("button", { name: "Instalar" }));
    await settle(6);
    expect(typedOver.calls.filter((c) => c.method === "skills.import").map((c) => c.args[1])).toEqual([
      { url: link, list: true },
      { url: other },
    ]);
    expect(picked(typedOver)).toEqual([[other, ["skills/deploy"]]]);
    cleanup();

    const fromGithub = seedState();
    const contoso = "https://github.com/contoso/skills";
    fromGithub.githubRepos = {
      connected: true,
      accounts: [
        {
          login: "contoso",
          type: "Organization",
          repositories: [
            { fullName: "contoso/skills", owner: "contoso", name: "skills", private: true, updatedAt: null },
          ],
        },
      ],
      truncated: false,
    };
    fromGithub.messages.push(offer("c-skill", "install_skill", { url: link, why: "Faz deploys." }));
    await open(fromGithub);
    await click(within(cardRow("Instalar uma skill")).getByRole("button", { name: "Instalar" }), 8);
    // The card's link read lists its skill; cleared, the connected GitHub's repositories are offered.
    await act(async () =>
      fireEvent.change(install().getByRole("textbox", { name: "Link do GitHub" }), { target: { value: "" } }),
    );
    await settle(3);
    await click(install().getByRole("button", { name: "Escolher do GitHub conectado" }), 4);
    const repo = install()
      .getAllByRole("button")
      .find((b) => b.classList.contains("ac-row") && b.textContent?.startsWith("contoso/skills"));
    await click(repo as HTMLElement);
    expect(install().queryByRole("checkbox", { name: /Fica ligada/ })).toBeNull();
    await click(install().getByRole("checkbox", { name: /deploy/ }));
    await click(install().getByRole("button", { name: "Instalar" }));
    await settle(6);
    expect(picked(fromGithub)).toEqual([[contoso, ["skills/deploy"]]]);
  });

  test("connecting GitHub from the card's dialog goes straight to GitHub and comes back to Skills with the agent, for its box", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const state = seedState();
    state.connections = [];
    const link = "https://github.com/contoso/skills";
    state.messages.push(offer("c-skill", "install_skill", { url: link, why: "Lê o repositório privado." }));
    await open(state);
    await click(within(cardRow("Instalar uma skill")).getByRole("button", { name: "Instalar" }), 8);
    await click(within(dialog("Instalar skill") as HTMLElement).getByRole("button", { name: "Conectar o GitHub" }), 6);
    expect(dialog("Conectar GitHub")).toBeNull();
    expect(state.calls.find((c) => c.method === "connectors.startOAuth")?.args[2]).toEqual({
      returnTo: `/org/${ORG_ID}/skills?install=${encodeURIComponent(link)}&agent=${ATLAS_ID}`,
      serverUrl: undefined,
    });
    expect(left[0]).toStartWith("https://github.com/login/oauth/authorize");
  });

  test("a member who doesn't manage agents installs it as their own personal skill", async () => {
    const state = seedState();
    meWithRole(state, []);
    const link = "https://github.com/acme/skills/tree/main/deploy";
    state.messages.push(offer("c-skill", "install_skill", { url: link, why: "Faz deploys." }));
    await open(state);
    await click(within(cardRow("Instalar uma skill")).getByRole("button", { name: "Instalar" }), 8);
    const install = dialog("Instalar skill") as HTMLElement;
    const audience = within(within(install).getByRole("radiogroup", { name: "Para quem" }));
    expect(audience.getByRole("radio", { name: "Pessoal", checked: true })).toBeTruthy();
    expect(audience.getByRole("radio", { name: "Equipe" }).hasAttribute("disabled")).toBe(true);
    expect(install.textContent).toContain(ptBR.skills.personal.teamLocked);
    expect(state.calls.filter((c) => c.method === "skills.import").map((c) => c.args[1])).toEqual([
      { url: link, list: true, personal: true },
    ]);
  });

  test("done for everyone once the library has it, a member who doesn't manage agents too", async () => {
    const state = seedState();
    meWithRole(state, []);
    const link = "https://github.com/acme/skills/tree/main/pr-review";
    state.messages.push(offer("c-have", "install_skill", { url: link, why: "Revisa PRs." }));
    await open(state);
    const row = cardRow("Instalada");
    expect(row.querySelector(".rq-done")).not.toBeNull();
    expect(row.textContent).toContain(`Instalada: ${link}`);
    expect(within(row).queryByRole("button", { name: "Instalar" })).toBeNull();
  });

  test("an update waiting on its scripts: Review opens the skill's page, where it is applied", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const [review] = await api.skills.list(ORG_ID);
    if (!review) throw new Error("no skill");
    const pendingUpdate = { scripts: ["scripts/lint.sh"], at: NOW.toISOString(), dismissed: false };
    await api.skills.update(ORG_ID, review.id, { pendingUpdate } as never);
    state.messages.push(offer("c-up", "update_skills", { skillIds: [review.id], why: "Script novo." }));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    const row = cardRow("Atualizar uma skill");
    await click(within(row).getByRole("button", { name: "Revisar" }), 8);
    const page = document.querySelector(".sk-one") as HTMLElement;
    expect(page.textContent).toContain("A atualização do link muda arquivos que rodam: scripts/lint.sh");
    await click(within(page).getByRole("button", { name: "Aplicar atualização" }), 8);
    expect(state.calls.some((c) => c.method === "skills.approveUpdate")).toBe(true);
  });
});

describe("an agent's event proposal", () => {
  const proposalCard = (
    status: "pending" | "confirmed" | "dismissed",
    requesterUserId = "u-walter",
    participants: Actor[] = [{ type: "person", id: "u-joao" }],
  ): Message => ({
    id: "m-cal",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Event proposal: Revisão do PR",
    mentionedAgentIds: [],
    agentRunId: "r-cal",
    meta: {
      bodyCode: "calendar_proposal",
      bodyParams: { title: "Revisão do PR" },
      calendarProposalId: "p-cal",
      calendarProposal: {
        id: "p-cal",
        agentId: ADA_ID,
        requesterUserId,
        title: "Revisão do PR",
        start: new Date(NOW.getTime() + 86_400_000).toISOString(),
        end: new Date(NOW.getTime() + 86_400_000 + 1_800_000).toISOString(),
        participants,
        note: null,
        status,
      },
    },
    createdAt: NOW.toISOString(),
  });

  test("a request card in the conversation: Confirmar e convidar makes the event; then it says what was decided", async () => {
    const state = seedState();
    state.messages.push(proposalCard("pending"));
    const api = createFakeApi(state);
    const confirmed: string[] = [];
    api.calendar.confirmProposal = async (_org, id) => {
      confirmed.push(id);
      return {} as never;
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    const row = cardRow("Revisão do PR");
    // The chat's request card (ADR 0273, addendum of 2026-12-14, second round): the event on its first line, with no
    // mark before it, when and who under it, the decision. What it is stays its name.
    const card = row.querySelector('.rq[data-ask-kind="event"]') as HTMLElement;
    expect(card.getAttribute("aria-label")).toContain("Revisão do PR");
    expect(card.querySelector(".rq__top .rq__mark")).toBeNull();
    expect(card.querySelector(".rq__top-words")?.textContent).toBe("Revisão do PR");
    expect(card.textContent).toContain("João");
    expect([...card.querySelectorAll(".rq__foot button")].map((b) => b.textContent)).toEqual([
      "Confirmar e convidar",
      "Outro horário",
    ]);
    await click(within(row).getByRole("button", { name: "Confirmar e convidar" }));
    expect(confirmed).toEqual(["p-cal"]);
    expect(cardRow("Revisão do PR").textContent).toContain("Evento criado");
    expect(within(cardRow("Revisão do PR")).queryByRole("button", { name: "Confirmar e convidar" })).toBeNull();
  });

  test("with requests over the composer: it waits there, and its message keeps a stub that says what", async () => {
    const state = withChatPrefs(seedState(), { dockRequests: true });
    state.approvals = [];
    state.messages.push(proposalCard("pending"));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    const card = document.querySelector('.rq[data-ask-kind="event"]') as HTMLElement;
    expect(card.closest(".rq-dock")).not.toBeNull();
    const stub = document.querySelector(".rq-stub") as HTMLElement;
    expect(stub.closest("article")).not.toBeNull();
    expect(stub.querySelector(".rq-stub__what")?.textContent).toBe("Revisão do PR");
  });

  test("one that invites nobody: it only confirms, its time alone under the title, and says no invitations went", async () => {
    const state = seedState();
    // The reader asked and makes the event: naming nobody else, it invites nobody.
    state.messages.push(proposalCard("pending", "u-walter", []));
    const api = createFakeApi(state);
    api.calendar.confirmProposal = async () => ({}) as never;
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(5);
    const card = cardRow("Revisão do PR").querySelector('.rq[data-ask-kind="event"]') as HTMLElement;
    expect([...card.querySelectorAll(".rq__foot button")].map((b) => b.textContent)).toEqual([
      "Confirmar",
      "Outro horário",
    ]);
    expect(card.querySelector(".rq__where")?.textContent).not.toContain("·");
    await click(within(cardRow("Revisão do PR")).getByRole("button", { name: "Confirmar" }));
    expect(cardRow("Revisão do PR").textContent).toContain("Evento criado.");
    expect(cardRow("Revisão do PR").textContent).not.toContain("convites");
  });

  test("someone else's, for a member: it says who confirms, with no buttons", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    state.messages.push(proposalCard("pending", "u-joao"));
    await open(state);
    const row = cardRow("Revisão do PR");
    expect(row.textContent).toContain("Esperando João");
    expect(within(row).queryByRole("button", { name: "Confirmar e convidar" })).toBeNull();
  });
});
