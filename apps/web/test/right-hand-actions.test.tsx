import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError, type Message, type WorkspaceActionCard } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ADA_ID,
  ADMIN_ROLE_ID,
  createFakeApi,
  type FakeState,
  LODI_ID,
  meWithRole,
  ORG_ID,
  seedDm,
  seedState,
  withRightHand,
} from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

/** The right hand's cards for the rest of the app (ADR 0137 §4): approvals, people, and any screen. */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const DM = `dm-${LODI_ID}`;

/** A card of Lodi's in its DM, `ago` ms old. A second card joins the same DM: Lodi and the DM are seeded once. */
const withLodiCard = (
  state: FakeState,
  actionCard: Record<string, unknown> | WorkspaceActionCard,
  id = "m-card",
  ago = 60_000,
) => {
  if (!state.agents.some((a) => a.id === LODI_ID)) {
    withRightHand(state);
    seedDm(state, { type: "agent", id: LODI_ID });
  }
  const message: Message = {
    id,
    channelId: DM,
    threadId: null,
    author: { type: "agent", id: LODI_ID },
    body: "",
    mentionedAgentIds: [],
    agentRunId: `r-${id}`,
    meta: { actionCard },
    createdAt: new Date(Date.now() - ago).toISOString(),
  };
  state.messages.push(message);
  return state;
};

const go = async (state: FakeState) => {
  const r = await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = async (el: HTMLElement, rounds = 6) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};

describe("approvals waiting for you", () => {
  test("each approval as the conversation shows it; the click decides it, sent with the card for the audit", async () => {
    const state = withLodiCard(seedState(), {
      kind: "approvals",
      forUserId: "u-walter",
      params: { approvalIds: ["ap-merge"], why: "O merge da Ada espera você." },
    });
    await go(state);
    const group = screen().getByRole("group", { name: "Aprovações esperando você" });
    expect(group.textContent).toContain("O merge da Ada espera você.");
    expect(group.textContent).toContain("Fazer um merge");
    await click(within(group).getByRole("button", { name: "Aprovar merge" }));
    expect(state.calls.find((c) => c.method === "approvals.approve")?.args.slice(0, 2)).toEqual([ORG_ID, "ap-merge"]);
    expect(state.calls.find((c) => c.method === "via")?.args).toEqual(["m-card"]);
    expect(screen().getByRole("group", { name: "Aprovações esperando você" }).textContent).toContain(
      "Aprovado por você",
    );
  });
});

describe("changing people", () => {
  const card = {
    kind: "member_changes",
    forUserId: "u-walter",
    params: {
      rows: [
        { userId: "u-joao", name: "João", role: "owner" },
        { userId: "u-joao", name: "João", remove: true },
      ],
      why: "O João assume a conta.",
    },
  };

  test("a row per change, applied with the members' own calls; removing asks as the members screen does", async () => {
    const state = withLodiCard(seedState(), card);
    await go(state);
    const c = screen().getByRole("group", { name: "Mudar pessoas" });
    expect(c.textContent).toContain("O João assume a conta.");
    expect(c.textContent).toContain("Ganha Dono");
    expect(c.textContent).toContain("Remover do workspace");
    await click(within(c).getByRole("button", { name: "Aplicar" }));
    expect(state.calls.find((x) => x.method === "orgs.changeRole")?.args).toEqual([ORG_ID, "u-joao", "owner"]);
    expect(state.calls.filter((x) => x.method === "via").map((x) => x.args[0])).toEqual(["m-card"]);
    // Nothing goes before the members screen's confirmation.
    await click(
      within(screen().getByRole("group", { name: "Mudar pessoas" })).getByRole("button", {
        name: "Remover do workspace",
      }),
    );
    expect(state.calls.some((x) => x.method === "orgs.removeMember")).toBe(false);
    const dialog = screen().getByRole("dialog");
    await click(within(dialog).getByRole("button", { name: "Remover João" }));
    expect(state.calls.find((x) => x.method === "orgs.removeMember")?.args).toEqual([ORG_ID, "u-joao"]);
    // Every row done: the same card, each row saying so, nothing left to press.
    const over = screen().getByRole("group", { name: "Mudar pessoas" });
    expect(over.classList.contains("rq--ended")).toBe(true);
    expect([...over.querySelectorAll(".proposal-row__status")].map((s) => s.textContent)).toEqual(["Feito", "Feito"]);
    expect(within(over).queryByRole("button")).toBeNull();
  });

  test("a member reads that only owners change who is an owner, with no button", async () => {
    const state = withLodiCard(seedState(), {
      ...card,
      params: { ...card.params, rows: [{ userId: "u-joao", name: "João", role: "owner" }] },
    });
    meWithRole(state, []);
    await go(state);
    const c = screen().getByRole("group", { name: "Mudar pessoas" });
    expect(c.textContent).toContain("Só donos mudam quem é dono");
    expect(within(c).queryByRole("button", { name: "Aplicar" })).toBeNull();
  });

  test("roles given and taken read their names", async () => {
    const state = withLodiCard(seedState(), {
      ...card,
      params: {
        ...card.params,
        rows: [{ userId: "u-joao", name: "João", addRoleIds: [], removeRoleIds: [ADMIN_ROLE_ID] }],
      },
    });
    await go(state);
    const c = screen().getByRole("group", { name: "Mudar pessoas" });
    expect(c.textContent).toMatch(/Perde Admin/);
    await click(within(c).getByRole("button", { name: "Aplicar" }));
    expect(state.calls.find((x) => x.method === "roles.setFor")?.args).toEqual([ORG_ID, "u-joao", []]);
  });
});

describe("opening a screen", () => {
  /** Lodi's Open card in its row: one of its messages, never the conversation's centred line. */
  const offerIn = (messageId: string) => {
    const row = document.querySelector(`[data-message-id="${messageId}"]`);
    const offer = row?.querySelector<HTMLElement>('[role="group"][aria-label="Abrir uma tela"]');
    if (!row || !offer) throw new Error(`no Open card in ${messageId}`);
    expect(row.querySelector(".ac-eventpill")).toBeNull();
    return offer;
  };

  test("it leads with the step the person takes there, then a button that names the screen and goes there", async () => {
    const why = "Para apagar o workspace, confirme o código que chega no seu e-mail.";
    const state = withLodiCard(seedState(), {
      kind: "open_page",
      forUserId: "u-walter",
      params: { page: "delete_workspace", why },
    });
    withLodiCard(
      state,
      {
        kind: "open_page",
        forUserId: "u-walter",
        params: { page: "agent", agentId: ADA_ID, why: "Revise as instruções dela." },
      },
      "m-ada",
      // A minute older than the delete card: by a clock alone the two can fall in the same millisecond or not.
      120_000,
    );
    const { router } = await go(state);
    const del = offerIn("m-card");
    const words = del.textContent ?? "";
    expect(words.indexOf(why)).toBe(0);
    // A screen whose name is a verb reads as the screen it opens, never as a click that deletes.
    const button = within(del).getByRole("button", { name: "Abrir “Apagar workspace”" });
    expect(words.indexOf("Abrir “Apagar workspace”")).toBeGreaterThan(why.length - 1);
    // An agent's page by its name, in its gender.
    expect(offerIn("m-ada").textContent).toContain("Revise as instruções dela.");
    expect(within(offerIn("m-ada")).getByRole("button", { name: "Abrir a página da Ada" })).toBeTruthy();
    await click(button);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/general`);
    expect(router.state.location.search).toMatchObject({ delete: 1 });
  });

  test("Linked accounts opens for who has something there: with neither an outside app nor Google, it says it can't", async () => {
    for (const available of [true, false]) {
      const state = withLodiCard(seedState(), {
        kind: "open_page",
        forUserId: "u-walter",
        params: { page: "linked_accounts", why: "Conecte sua conta do Google." },
      });
      state.meetingGoogle = { available, signsIn: false, email: null, offer: available };
      const { router } = await go(state);
      const button = within(offerIn("m-card")).queryByRole("button", { name: /Contas vinculadas/ });
      if (available) {
        await click(button as HTMLElement);
        expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/links`);
      } else {
        expect(button).toBeNull();
        expect(offerIn("m-card").textContent).toContain("Peça a um admin para abrir “Contas vinculadas”.");
      }
      cleanup();
    }
  });

  test("an existing Agent improvements card opens the history in the inbox", async () => {
    const state = withLodiCard(seedState(), {
      kind: "open_page",
      forUserId: "u-walter",
      params: { page: "proposals", why: "Veja o que mudou." },
    });
    const { router } = await go(state);
    await click(within(offerIn("m-card")).getByRole("button", { name: "Abrir “Melhorias dos agentes”" }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/notifications`);
    expect(router.state.location.search).toEqual({ filter: "proposals" });
    expect(screen().getByRole("navigation", { name: "Melhorias" })).toBeTruthy();
  });

  test("with no reason the button says it alone", async () => {
    const state = withLodiCard(seedState(), {
      kind: "open_page",
      forUserId: "u-walter",
      params: { page: "vault", why: "" },
    });
    const card = state.messages.at(-1);
    if (!card) throw new Error("no card");
    card.body = "Open vault: ";
    card.meta = { ...card.meta, bodyCode: "action_open_page" };
    await go(state);
    const offer = offerIn("m-card");
    expect(offer.querySelector(".rq__lead")).toBeNull();
    expect(within(offer).getByRole("button", { name: "Abrir “Cofre”" })).toBeTruthy();
  });

  test("why an agent gave no answer: the message's words lead the card, said once", async () => {
    const state = withLodiCard(seedState(), {
      kind: "open_page",
      forUserId: "u-walter",
      params: { page: "agent", agentId: ADA_ID, why: "" },
    });
    const card = state.messages.at(-1);
    if (!card) throw new Error("no card");
    card.body = "Your messages got no answer today.";
    card.meta = { ...card.meta, bodyCode: "no_reply_budget", bodyParams: { agent: "Ada", channel: "suporte" } };
    await go(state);
    const said =
      "Suas mensagens em #suporte ficaram sem resposta hoje. Ada, responsável pelo canal, usou todo o orçamento do mês.";
    expect(offerIn("m-card").textContent).toContain(said);
    expect(document.querySelector('[data-message-id="m-card"]')?.textContent?.split(said).length).toBe(2);
    expect(screen().getByRole("button", { name: "Abrir a página da Ada" })).toBeTruthy();
  });

  test("an Open card with its own line shows only the card, never its fallback text too", async () => {
    const state = withLodiCard(seedState(), {
      kind: "open_page",
      forUserId: "u-walter",
      params: { page: "roles", why: "Os cargos." },
    });
    const card = state.messages.at(-1);
    if (!card) throw new Error("no card");
    card.body = "Open roles: Os cargos.";
    card.meta = { ...card.meta, bodyCode: "action_open_page" };
    await go(state);
    const row = document.querySelector('[data-message-id="m-card"]')?.textContent;
    expect(row).toContain("Os cargos.");
    expect(row).not.toContain("Abrir uma tela");
  });

  test("the longest name the server takes wraps in the button, and an address in the reason breaks, never cut", async () => {
    const name = "Assistente de Faturamento e Cobrança Internacional da América Latina e Caribe";
    const why = `Cole https://github.com/acme/${"infraestrutura-".repeat(6)}confiabilidade/settings/secrets nas instruções.`;
    const state = withLodiCard(seedState(), {
      kind: "open_page",
      forUserId: "u-walter",
      params: { page: "agent", agentId: ADA_ID, why },
    });
    for (const a of state.agents) if (a.id === ADA_ID) a.name = name;
    await go(state);
    const offer = offerIn("m-card");
    expect(offer.textContent).toContain(why);
    const button = within(offer).getByRole("button", { name: `Abrir a página do ${name}` });
    expect(button.classList.contains("ac-btn--wrap")).toBe(true);
  });

  test("who can't use the screen reads who can open it, with no button", async () => {
    const state = withLodiCard(seedState(), {
      kind: "open_page",
      forUserId: "u-walter",
      params: { page: "roles", why: "Os cargos." },
    });
    meWithRole(state, []);
    await go(state);
    const offer = offerIn("m-card");
    expect(offer.textContent).toContain("Peça a um admin para abrir “Cargos”.");
    expect(within(offer).queryByRole("button", { name: "Abrir “Cargos”" })).toBeNull();
  });
});

describe("a change in the workspace that names all it does", () => {
  const invite = (words: Record<string, string> = {}): WorkspaceActionCard => ({
    kind: "workspace_action",
    forUserId: "u-walter",
    params: {
      action: "invite_people",
      input: { emails: ["ana@example.com", "bia@example.com"], roleIds: ["r-vendas"], roleNames: ["Vendas"] },
      words: { emails: "ana@example.com, bia@example.com", roles: "Vendas", ...words },
      needs: "invite_people",
      why: "As duas novas vendedoras.",
    },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  });
  const removeKey: WorkspaceActionCard = {
    ...invite(),
    params: {
      action: "remove_ai_key",
      input: { credentialId: "k-old", name: "Chave antiga" },
      words: { name: "Chave antiga", provider: "DeepSeek" },
      needs: "manage_credentials",
      why: "Ninguém usa mais.",
    },
  };

  /** The app over a server whose card routes answer `applied` (what the click got back). */
  const goWith = async (state: FakeState, applied: WorkspaceActionCard) => {
    const api: ApiClient = {
      ...createFakeApi(state),
      actionCards: {
        get: async (_orgId, messageId) => ({ messageId, channelId: DM, threadId: null, card: applied }),
        decide: async (...args) => {
          state.calls.push({ method: "actionCards.decide", args });
          return { card: applied };
        },
      },
    };
    await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
    await settle(8);
  };
  const cardGroup = () => screen().getByRole("group", { name: "Mudança no workspace" });

  test("a department shows who leads it, its color and its mark before the tap", async () => {
    const department: WorkspaceActionCard = {
      ...invite(),
      params: {
        action: "department",
        input: { op: "create", name: "Suporte", leadUserId: "u-joao", color: "rose", icon: "code" },
        words: { name: "Suporte", variant: "create", lead: "João", color: "rose", icon: "code" },
        needs: "manage_agents",
        why: "",
      },
    };
    await goWith(withLodiCard(seedState(), department), department);
    expect(cardGroup().querySelector(".rq__wt small")?.textContent).toBe("Responsável: João · Cor: Rosa");
    expect(cardGroup().querySelector(".rq__logo .ac-rolemark")).not.toBeNull();
  });

  test("an invite reads every address and role before the tap; applied, who was left out and why", async () => {
    const state = withLodiCard(seedState(), invite());
    await goWith(state, {
      ...invite({ invited: "ana@example.com", already_invited: "bia@example.com", already_member: "" }),
      state: "applied",
      decidedByUserId: "u-walter",
      decidedAt: new Date().toISOString(),
    });
    const c = cardGroup();
    expect(c.textContent).toContain("As duas novas vendedoras.");
    expect(c.querySelector(".rq__wt b")?.textContent).toBe(
      "Convidar ana@example.com, bia@example.com para o workspace.",
    );
    // Its role is said in words, and the card says it proposes a change while it still does.
    expect(c.querySelector(".rq__wt small")?.textContent).toBe("Com o cargo Vendas.");
    expect(c.querySelector(".rq__top-words")?.textContent).toBe("Proposta de mudança");
    // Nothing is sent before the tap, and the tap says which action this app showed.
    expect(state.calls.some((x) => x.method === "actionCards.decide")).toBe(false);
    await click(within(c).getByRole("button", { name: "Aplicar" }));
    expect(state.calls.find((x) => x.method === "actionCards.decide")?.args).toEqual([
      ORG_ID,
      "m-card",
      "apply",
      "invite_people",
    ]);
    const over = cardGroup();
    expect(over.textContent).toContain("Aplicado por você");
    // Applied, the card says what happened, and the address left out is a line of its own that points to no button.
    expect(over.querySelector(".rq__wt b")?.textContent).toBe("Convite enviado para ana@example.com.");
    expect(over.querySelector(".rq__wt small")?.textContent).toBe(
      "Com o cargo Vendas.\nbia@example.com já tinha um convite pendente.",
    );
    expect(within(over).queryByRole("button", { name: "Aplicar" })).toBeNull();
    // Its sentence says what was done: nothing over it still says it proposes a change.
    expect(over.querySelector(".rq__top")).toBeNull();
  });

  test("who was already invited is read from the answer to their own tap, and stays when the card everyone reads arrives", async () => {
    const state = withLodiCard(seedState(), invite());
    const done = { state: "applied", decidedByUserId: "u-walter", decidedAt: new Date().toISOString() } as const;
    const api: ApiClient = {
      ...createFakeApi(state),
      actionCards: {
        get: async (_orgId, messageId) => ({ messageId, channelId: DM, threadId: null, card: invite() }),
        decide: async () => ({
          card: { ...invite({ invited: "ana@example.com", already_invited: "bia@example.com" }), ...done },
        }),
      },
    };
    const { sockets } = await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
    await settle(8);
    const socket = sockets.last();
    await act(async () => socket.open());
    await settle(2);
    await click(within(cardGroup()).getByRole("button", { name: "Aplicar" }));
    // The card as the server stores and announces it: who was invited, and no word of the open invitation.
    await act(async () =>
      socket.push({
        type: "event",
        channelId: DM,
        event: {
          type: "action_card.updated",
          channelId: DM,
          threadId: null,
          messageId: "m-card",
          card: { ...invite({ invited: "ana@example.com" }), ...done },
        },
      }),
    );
    await settle(2);
    expect(cardGroup().textContent).toContain("Aplicado por você");
    expect(cardGroup().querySelector(".rq__wt small")?.textContent).toBe(
      "Com o cargo Vendas.\nbia@example.com já tinha um convite pendente.",
    );
  });

  test("a tap the server refuses says why on the card, in the reader's words; one already done ends as nothing to change", async () => {
    const channelCard: WorkspaceActionCard = {
      ...invite(),
      params: {
        action: "update_channel",
        input: { channelId: "c-vendas", audienceRoleIds: ["r-vendas"] },
        words: { channel: "vendas" },
        needs: "manage_channels",
        why: "Só o time de vendas lê o canal.",
      },
    };
    const state = withLodiCard(seedState(), channelCard);
    let tries = 0;
    const api: ApiClient = {
      ...createFakeApi(state),
      actionCards: {
        get: async (_orgId, messageId) => ({ messageId, channelId: DM, threadId: null, card: channelCard }),
        decide: async () => {
          tries++;
          if (tries === 1)
            throw new ApiError(400, "channel.roles_private", "Only a private channel is limited to roles");
          return {
            card: {
              ...channelCard,
              params: { ...channelCard.params, stale: true },
              state: "dismissed",
              decidedByUserId: "u-walter",
              decidedAt: new Date().toISOString(),
            },
          };
        },
      },
    };
    await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
    await settle(8);
    await click(within(cardGroup()).getByRole("button", { name: "Aplicar" }));
    expect(within(cardGroup()).getByRole("alert").textContent).toBe(
      "Só um canal privado pode ser limitado a funções. Torne o canal privado primeiro.",
    );
    // Said once, on the card: no toast repeats it.
    expect(document.querySelector(".ac-toast")).toBeNull();
    await click(within(cardGroup()).getByRole("button", { name: "Aplicar" }));
    expect(cardGroup().textContent).toContain("Já estava assim, nada a mudar");
    expect(within(cardGroup()).queryByRole("alert")).toBeNull();
  });

  test("removing an API key names the key and its provider, on a danger button", async () => {
    const state = withLodiCard(seedState(), removeKey);
    await goWith(state, removeKey);
    const c = cardGroup();
    expect(c.querySelector(".rq__wt b")?.textContent).toBe("Apagar a chave de API «Chave antiga».");
    expect(c.querySelector(".rq__wt small")?.textContent).toBe("DeepSeek");
    // The button says what it does, never "Aplicar".
    expect(within(c).queryByRole("button", { name: "Aplicar" })).toBeNull();
    const apply = within(c).getByRole("button", { name: "Apagar" });
    await click(apply);
    expect(state.calls.find((x) => x.method === "actionCards.decide")?.args.slice(2)).toEqual([
      "apply",
      "remove_ai_key",
    ]);
  });

  test("the workspace's approvals from the chat: the level by its name on the agent's page, what it means, Aplicar", async () => {
    const level: WorkspaceActionCard = {
      ...invite(),
      params: {
        action: "set_approvals_level",
        input: { level: "never", every: false },
        words: { level: "never" },
        needs: "administrator",
        why: "Você pediu para aprovar tudo daqui pra frente.",
      },
    };
    const state = withLodiCard(seedState(), level);
    await goWith(state, level);
    const c = cardGroup();
    expect(c.querySelector(".rq__wt b")?.textContent).toBe("Mudar as aprovações do workspace para Nunca perguntar");
    expect(c.querySelector(".rq__wt small")?.textContent).toBe(
      "Não pergunta nada, nem em merge, deploy e pagamentos. Exceção: numa execução iniciada pelo webhook de uma rotina ou por uma integração, não roda comandos no computador nem muda apps conectados além das ações da rotina, a menos que o webhook venha de um sistema nosso.",
    );
    await click(within(c).getByRole("button", { name: "Aplicar" }));
    expect(state.calls.find((x) => x.method === "actionCards.decide")?.args.slice(2)).toEqual([
      "apply",
      "set_approvals_level",
    ]);
  });

  test("someone else's card says who asked; who can't apply it reads who may, with no button", async () => {
    const state = withLodiCard(seedState(), { ...invite(), forUserId: "u-joao" });
    await goWith(state, invite());
    expect(cardGroup().querySelector(".rq__source")?.textContent).toBe(" · pedido por João");
    expect(within(cardGroup()).getByRole("button", { name: "Aplicar" })).toBeTruthy();
    cleanup();
    const member = withLodiCard(seedState(), { ...invite(), forUserId: "u-joao" });
    meWithRole(member, []);
    await goWith(member, invite());
    expect(cardGroup().textContent).toContain("Só quem pode fazer essa mudança aplica");
    expect(within(cardGroup()).queryByRole("button")).toBeNull();
  });

  test("in the inbox, a tap refused because a role was renamed shows the role as it is now before a second tap", async () => {
    const state = seedState();
    withRightHand(state);
    state.notifications = [
      notification({
        id: "n-invite",
        kind: "change_request",
        waiting: true,
        actors: [{ type: "user", id: "u-joao" }],
        source: { action: "invite_people", messageId: "m-card", agentId: LODI_ID, label: "ana@example.com" },
        latest: { text: "ana@example.com" },
      }),
    ];
    // The server's card: the first tap is refused and rewrites it, as the engine does when a role it names moved.
    let now: WorkspaceActionCard = { ...invite(), forUserId: "u-joao" };
    const api: ApiClient = {
      ...createFakeApi(state),
      actionCards: {
        get: async (_orgId, messageId) => {
          state.calls.push({ method: "actionCards.get", args: [messageId] });
          return { messageId, channelId: "dm-of-joao", threadId: null, card: now };
        },
        decide: async (...args) => {
          state.calls.push({ method: "actionCards.decide", args });
          if (now.params.words.roles === "Vendas") {
            const renamed = invite({ roles: "Diretoria" });
            now = {
              ...renamed,
              forUserId: "u-joao",
              params: { ...renamed.params, input: { ...renamed.params.input, roleNames: ["Diretoria"] } },
            };
            throw new ApiError(409, "action_card.changed", "What this card names changed since it was written.");
          }
          now = { ...now, state: "applied", decidedByUserId: "u-walter", decidedAt: new Date().toISOString() };
          return { card: now };
        },
      },
    };
    await renderApp(`/org/${ORG_ID}/notifications`, { api });
    await settle(8);
    // The list's row opens the item beside it (ADR 0218): the card is read and decided there.
    await click(document.querySelector('.ib-list [data-n="n-invite"]') as HTMLElement);
    const row = () => document.querySelector(".ib-read") as HTMLElement;
    expect(row().querySelector(".rq__wt small")?.textContent).toBe("Com o cargo Vendas.");
    // The card leads with the reason, so the item doesn't say it a second time over it.
    expect(row().querySelector(".ib-read__say")).toBeNull();
    await click(within(row()).getByRole("button", { name: "Aplicar" }));
    // Refused, and the card is read again from the server: it names the role it would now give.
    expect(row().querySelector(".rq__wt small")?.textContent).toBe("Com o cargo Diretoria.");
    expect(state.calls.filter((x) => x.method.startsWith("actionCards.")).map((x) => x.method)).toEqual([
      "actionCards.get",
      "actionCards.decide",
      "actionCards.get",
    ]);
    await click(within(row()).getByRole("button", { name: "Aplicar" }));
    expect(row().textContent).toContain("Aplicado por você");
  });

  // Laid out by the geometry check at 1280, 390 and 320: twenty addresses that never break on their own.
  test("who may do one thing, everyone and the roles at once: the permission, who has it after, and the tap says it read it", async () => {
    const holders: WorkspaceActionCard = {
      ...invite(),
      params: {
        action: "set_permission_holders",
        input: {
          row: "create_channels",
          everyone: 0,
          roles: [
            { id: "r-fin", name: "Financeiro", level: 1 },
            { id: "r-sup", name: "Suporte", level: 1 },
          ],
        },
        words: { permission: "create_channels" },
        needs: "manage_roles",
        why: "Só o Financeiro e o Suporte criam canais.",
      },
    };
    const state = withLodiCard(seedState(), holders);
    await goWith(state, holders);
    const c = cardGroup();
    expect(c.querySelector(".rq__wt b")?.textContent).toBe("Mudar quem pode criar canais");
    expect(c.querySelector(".rq__wt small")?.textContent).toBe("Financeiro e Suporte");
    await click(within(c).getByRole("button", { name: "Aplicar" }));
    expect(state.calls.find((x) => x.method === "actionCards.decide")?.args.slice(2)).toEqual([
      "apply",
      "set_permission_holders",
    ]);
  });

  test("the computers' ladder: a line per role with its step, long names and many roles inside the card", async () => {
    const long = "Coordenação de vendas e pós-venda da filial";
    const roles = Array.from({ length: 12 }, (_, i) => ({ id: `r-${i}`, name: `${long} ${i}`, level: (i % 4) + 1 }));
    const ladder: WorkspaceActionCard = {
      ...invite(),
      params: {
        action: "set_permission_holders",
        input: { row: "computers", everyone: 1, roles },
        words: { permission: "computers", variant: "computers" },
        needs: "manage_roles",
        why: "",
      },
    };
    const state = withLodiCard(seedState(), ladder);
    await goWith(state, ladder);
    const c = cardGroup();
    expect(c.querySelector(".rq__wt b")?.textContent).toBe("Mudar quem usa os computadores dos agentes");
    const lines = (c.querySelector(".rq__wt small")?.textContent ?? "").split("\n");
    expect(lines).toHaveLength(13);
    expect(lines[0]).toBe("Todos: usar o navegador dos próprios agentes");
    expect(lines[4]).toBe(`${long} 3: assumir a tela`);
  });

  test("twenty long addresses and long role names stay inside the card", async () => {
    const emails = Array.from(
      { length: 20 },
      (_, i) => `contas-a-receber.filial-norte-sul-leste-${i}@comercial-distribuidora.example.com`,
    );
    const roleNames = ["Coordenação de vendas e pós-venda", "Financeiro e contas a receber"];
    const worst = invite();
    worst.params.input = { emails, roleIds: ["r-1", "r-2"], roleNames };
    worst.params.words = { emails: emails.join(", "), roles: roleNames.join(", ") };
    const state = withLodiCard(seedState(), worst);
    await goWith(state, worst);
    const c = cardGroup();
    expect(c.querySelector(".rq__wt b")?.textContent).toContain(emails[19] ?? "");
    expect(c.querySelector(".rq__wt small")?.textContent).toBe(`Com os cargos ${roleNames.join(" e ")}.`);
  });
});

describe("turning on voice messages", () => {
  const voiceCard = { kind: "voice_setup", forUserId: "u-walter", params: { why: "Para ouvir seus áudios." } };
  const local = {
    fit: "fits" as const,
    memoryBytes: 16 * 2 ** 30,
    freeDiskBytes: 100 * 2 ** 30,
    needDiskBytes: 2 * 2 ** 30,
    sizeBytes: 773369957,
    status: { state: "off" as const },
  };

  test("the server's owner downloads the model in one click, and the card then says voice is on", async () => {
    const state = withLodiCard(
      seedState({
        media: { speechState: "none", speechOwner: { userId: "u-walter", name: "Walter" } },
        speechKey: { provider: null, hint: null, state: "off", envProviders: [] },
        speechLocal: local,
      }),
      voiceCard,
    );
    await go(state);
    const card = screen().getByRole("group", { name: "Mensagens de voz" });
    expect(card.textContent).toContain("Para ouvir seus áudios.");
    await click(within(card).getByRole("button", { name: "Baixar 738 MB e ligar" }));
    await settle(4);
    expect(state.calls.some((c) => c.method === "system.installSpeechLocal")).toBe(true);
    expect(screen().getByText("As mensagens de voz estão ligadas: os agentes leem como texto.")).toBeTruthy();
  });

  test("anyone else asks the owner from it", async () => {
    const state = withLodiCard(
      seedState({ media: { speechState: "none", speechOwner: { userId: "u-joao", name: "João" } } }),
      voiceCard,
    );
    await go(state);
    await click(
      within(screen().getByRole("group", { name: "Mensagens de voz" })).getByRole("button", {
        name: "Pedir para João",
      }),
    );
    expect(state.calls.find((c) => c.method === "notifications.askAdmins")?.args).toEqual([ORG_ID, { what: "voice" }]);
  });
});
