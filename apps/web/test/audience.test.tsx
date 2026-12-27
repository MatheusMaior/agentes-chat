import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Agent, OrgSummary } from "@agenteschat/client";
import {
  audienceNotice,
  audienceSummary,
  canEditAudience,
  canTalk,
  listsAgent,
} from "@agenteschat/client/lib/audience";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createI18n } from "@/i18n";
import {
  ADA_ID,
  ADMIN_ROLE_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  ORG_ID,
  seedDm,
  seedRoles,
  seedState,
} from "./fake-api";
import { hintOf, shownText } from "./hint";
import { pick, proceed, startAs } from "./new-agent-flow";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const typeIn = (el: HTMLTextAreaElement, value: string) =>
  act(async () => {
    fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
  });
let router: Awaited<ReturnType<typeof renderApp>>["router"];
const go = async (path: string, state = seedState()) => {
  ({ router } = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) }));
  await settle(8);
  return state;
};
/** Ada answers only her owner (João); I am Walter. */
const onlyOwner = () => {
  const state = seedState();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.audience = { mode: "owner", userIds: [] };
  return state;
};

describe("Quem pode falar com a Ada", () => {
  test("Configurações: everyone by default; Só algumas pessoas → pick → Salvar sends the audience", async () => {
    const state = await go(`agents/${ADA_ID}?tab=settings&sec=audience`);
    const section = screen().getByRole("region", { name: "Quem pode falar com a Ada" });
    const group = within(section).getByRole("radiogroup", { name: "Quem pode falar com a Ada" });
    expect(
      within(group)
        .getByRole("radio", { name: /^Todos do workspace/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await click(within(group).getByRole("radio", { name: /^Só algumas pessoas ou cargos/ }));
    // Nobody picked yet: only the owner (João), who isn't in the list and always can.
    expect(section.textContent).toContain("Só João, por enquanto");
    await click(within(section).getAllByLabelText(/Walter/)[0] as HTMLElement);
    expect(section.textContent).toContain("João sempre pode, como responsável.");
    await click(
      within(screen().getByRole("region", { name: "Alterações não salvas" })).getByRole("button", { name: /^Salvar/ }),
    );
    await settle(4);
    expect(state.calls.find((c) => c.method === "agents.update")?.args[2]).toEqual({
      audience: { mode: "people", userIds: ["u-walter"], roleIds: [], consultable: true },
    });
  });

  test("Só algumas pessoas ou cargos: roles first with their icon and people, one search for both, sent as roleIds", async () => {
    const state = seedState();
    state.roles = seedRoles().map((r) => (r.kind === "custom" ? { ...r, name: "Suporte" } : r));
    await go(`agents/${ADA_ID}?tab=settings&sec=audience`, state);
    const section = screen().getByRole("region", { name: "Quem pode falar com a Ada" });
    await click(within(section).getByRole("radio", { name: /^Só algumas pessoas ou cargos/ }));
    const results = within(section).getByRole("region", { name: "Buscar cargos e pessoas" });
    // "Todos" is the first choice, never a role to pick.
    expect(results.textContent).not.toContain("everyone");
    const text = results.textContent ?? "";
    expect(text.indexOf("Cargos")).toBeLessThan(text.indexOf("Pessoas"));
    // Each section's heading is the kit's picker heading: what a role grants is behind its label's ⓘ.
    expect([...results.querySelectorAll(".ac-picker-head")].map((h) => h.textContent)).toEqual([
      "CargosQuem tem o cargo pode falar, inclusive quem entrar nele depois.",
      "Pessoas",
    ]);
    expect(within(results).getByRole("button", { name: "Sobre Cargos" })).toBeTruthy();
    expect(
      within(results)
        .getByLabelText(/Suporte/)
        .closest("label")?.textContent,
    ).toMatch(/^Suporte\d+ pessoas?$/);
    expect(results.querySelector(".ac-rolemark")).toBeTruthy();
    // A role's mark is a person's face's size, so both lists' names start on one edge.
    const mark = results.querySelector<HTMLElement>(".scope-row .ac-rolemark");
    const face = results.querySelector<HTMLElement>(".scope-row .ac-avatar");
    expect(mark?.style.width).toBe("24px");
    expect(face?.classList.contains("ac-avatar--sm")).toBe(true);
    const search = within(section).getByRole("searchbox", { name: "Buscar cargos e pessoas" });
    await act(async () => fireEvent.change(search, { target: { value: "sup" } }));
    expect(results.textContent).toContain("Suporte");
    expect(results.textContent).not.toContain("Walter");
    await act(async () => fireEvent.change(search, { target: { value: "walt" } }));
    expect(results.textContent).not.toContain("Suporte");
    expect(results.textContent).toContain("Walter");
    await act(async () => fireEvent.change(search, { target: { value: "" } }));
    await click(within(results).getByLabelText(/Suporte/));
    await click(
      within(screen().getByRole("region", { name: "Alterações não salvas" })).getByRole("button", { name: /^Salvar/ }),
    );
    await settle(4);
    expect(state.calls.find((c) => c.method === "agents.update")?.args[2]).toEqual({
      audience: { mode: "people", userIds: [], roleIds: [ADMIN_ROLE_ID], consultable: true },
    });
  });

  test("Outros agentes podem consultar: on by default when it leaves someone out, turned off and sent with the audience", async () => {
    const state = await go(`agents/${ADA_ID}?tab=settings&sec=audience`);
    const section = screen().getByRole("region", { name: "Quem pode falar com a Ada" });
    expect(within(section).queryByRole("switch", { name: "Outros agentes podem consultar a Ada" })).toBeNull();
    await click(within(section).getByRole("radio", { name: /^Só o responsável/ }));
    const toggle = within(section).getByRole("switch", { name: "Outros agentes podem consultar a Ada" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(section.textContent).toContain("ela responde só ao agente que perguntou, nunca direto à pessoa");
    // Whether it holds for agents too, said plainly under the choice.
    expect(shownText(section)).toContain("Quem não está na lista não recebe resposta. Vale só para pessoas.");
    expect(shownText(section)).not.toContain("Outros agentes ainda podem consultar");
    expect(hintOf("Quem pode falar com a Ada", section).text).toBe(
      "Vale só para pessoas. Outros agentes ainda podem consultar a Ada por quem não está na lista.",
    );
    await click(toggle);
    expect(shownText(section)).toContain("Quem não está na lista não recebe resposta. Vale para agentes também.");
    expect(hintOf("Quem pode falar com a Ada", section).text).toBe(
      "Vale para agentes também. Nenhum outro agente consegue falar com a Ada por quem não está na lista.",
    );
    await click(
      within(screen().getByRole("region", { name: "Alterações não salvas" })).getByRole("button", { name: /^Salvar/ }),
    );
    await settle(4);
    expect(state.calls.find((c) => c.method === "agents.update")?.args[2]).toEqual({
      audience: { mode: "owner", userIds: [], roleIds: [], consultable: false },
    });
  });

  test("on a plan answering only its owner the switch isn't offered: nobody else is answered, consulted or not", async () => {
    const state = onlyOwner();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.brain = { kind: "claude_code", model: "Sonnet" };
    await go(`agents/${ADA_ID}?tab=settings&sec=audience`, state);
    const section = screen().getByRole("region", { name: "Quem pode falar com a Ada" });
    expect(within(section).queryByRole("switch", { name: "Outros agentes podem consultar a Ada" })).toBeNull();
    expect(section.textContent).toContain("Vale para agentes também. A Ada usa o plano de IA do responsável");
  });

  test("an agent that doesn't answer me wrote me: whose it is, no @ suggestion, the way to its owner in its DM", async () => {
    const withDm = onlyOwner();
    seedDm(withDm, { type: "agent", id: ADA_ID });
    await go(`c/${ENG_ID}`, withDm);
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    const sidebarAda = within(nav).getByRole("link", { name: /^Ada/ });
    // In the sidebar: whose she is in place of her role, no lock.
    expect(sidebarAda.querySelector(".sidebar__kind")?.textContent).toBe("de João");
    expect(sidebarAda.querySelector(".ac-icon")).toBeNull();
    const box = screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;
    await typeIn(box, "oi @a");
    const list = screen().getByRole("listbox", { name: "Pessoas e agentes" });
    const names = within(list)
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(names.some((n) => n.includes("Ada"))).toBe(false);
    expect(names.some((n) => n.includes("Atlas"))).toBe(true);
    cleanup();
    // In her DM: no "Pessoal", and in place of the composer whose she is and the way to João.
    await go(`dm/agent/${ADA_ID}`, onlyOwner());
    expect(screen().getByRole("heading", { level: 1, name: /^Ada/ }).textContent).toBe("Ada");
    expect(screen().queryByRole("combobox", { name: /Mensagem para Ada/ })).toBeNull();
    const note = screen().getByRole("note");
    expect(note.textContent).toContain("A Ada trabalha só para João. Para responder, fale com João.");
    await click(within(note).getByRole("button", { name: "Abrir conversa com João" }));
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/person/u-joao`);
  });

  test("my roles don't write to agents in DMs: the history stays, the cause and its channel replace the composer", async () => {
    const state = seedState();
    seedDm(state, { type: "agent", id: ADA_ID }, { body: "Aviso: deploy às 18h." });
    const org = state.me?.organizations[0];
    if (org) Object.assign(org, { role: "member", permissions: ["read", "post", "talk_to_agents"] });
    await go(`dm/agent/${ADA_ID}`, state);
    expect(screen().getByText("Aviso: deploy às 18h.", { selector: "p" })).toBeTruthy();
    expect(screen().queryByRole("combobox", { name: /Mensagem para Ada/ })).toBeNull();
    const note = screen().getByRole("note");
    expect(note.textContent).toContain(
      "Seus cargos não incluem conversa direta com agentes. Chame a Ada num canal, onde o time acompanha.",
    );
    await click(within(note).getByRole("button", { name: "Ir para #eng" }));
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("kept from every agent by my roles or by the channel: my message still says why once it is read again", async () => {
    const asked = (permissions: string[], callAgents: boolean) => {
      const state = seedState();
      const org = state.me?.organizations[0];
      if (org) Object.assign(org, { role: "member", permissions });
      const channel = state.channels.find((c) => c.id === ENG_ID);
      if (channel) channel.can = { post: true, callAgents, manage: false };
      state.messages.push({
        id: "m-refused",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person", id: "u-walter" },
        body: "@ada @atlas podem revisar?",
        mentionedAgentIds: [ADA_ID, ATLAS_ID],
        agentRunId: null,
        meta: {},
        receipts: { seenBy: [], pickedBy: [], handled: [], blocked: [ADA_ID, ATLAS_ID] },
        createdAt: new Date().toISOString(),
      });
      return state;
    };
    const said = () => document.querySelector('[data-message-id="m-refused"]')?.textContent ?? "";
    await go(`c/${ENG_ID}`, asked(["read", "post"], true));
    expect(said().split("Seus cargos não incluem").length).toBe(2);
    cleanup();
    await go(`c/${ENG_ID}`, asked(["read", "post", "talk_to_agents"], false));
    expect(said().split("Você não pode chamar agentes neste canal").length).toBe(2);
    expect(within(document.body).queryByRole("button", { name: "Pedir para falar" })).toBeNull();
  });

  test("Criar agente: only its owner by default, and everyone once picked, sent with the new agent", async () => {
    const state = await go("agents/new");
    await startAs("PM");
    await proceed(3);
    const group = screen().getByRole("radiogroup", { name: "Quem pode falar com o Theo" });
    expect(
      within(group)
        .getByRole("radio", { name: /Só o responsável/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(document.body.textContent).toContain("Só Walter fala com o Theo.");
    // No other agent consults it for anyone else, either.
    expect(
      screen()
        .getByRole("switch", { name: /Outros agentes podem consultar/ })
        .getAttribute("aria-checked"),
    ).toBe("false");
    await click(within(group).getByRole("radio", { name: /Todos do workspace/ }));
    await proceed(2);
    await click(screen().getByRole("button", { name: "Criar Theo" }));
    await settle(6);
    expect(
      (state.calls.find((c) => c.method === "agents.create")?.args[1] as { audience?: unknown } | undefined)?.audience,
    ).toEqual({ mode: "everyone", userIds: [], roleIds: [], consultable: false });
  });

  test("the new agent's dialog: only me until I pick everyone or someone right there", async () => {
    const make = async (choose?: (who: HTMLElement, dialog: HTMLElement) => Promise<void>) => {
      const state = await go("team");
      await click(screen().getAllByRole("button", { name: "Criar agente" })[0] as HTMLElement);
      await settle(8);
      const dialog = screen().getByRole("dialog", { name: "Criar agente" });
      await click(within(dialog).getByRole("option", { name: /^Iris/ }));
      await click(within(dialog).getByRole("button", { name: /^Continuar/ }));
      const who = within(dialog).getByRole("combobox", { name: "Quem pode falar" });
      expect(who.textContent).toBe("Só você, por enquanto");
      await choose?.(who, dialog);
      await click(within(dialog).getByRole("button", { name: /^Criar Iris/ }));
      await settle(8);
      cleanup();
      return (state.calls.find((c) => c.method === "agents.create")?.args[1] as { audience?: unknown } | undefined)
        ?.audience;
    };
    const none = { userIds: [], roleIds: [], consultable: false };
    expect(await make()).toEqual({ mode: "owner", ...none });
    expect(await make((who) => pick(who, "Todos do workspace"))).toEqual({ mode: "everyone", ...none });
    expect(
      await make(async (who, dialog) => {
        await pick(who, "Só algumas pessoas ou cargos");
        await click(within(dialog).getByRole("checkbox", { name: /João/ }));
      }),
    ).toEqual({ mode: "people", ...none, userIds: ["u-joao"] });
  });

  test("Criar agente: Só algumas pessoas with nobody picked says only me for now and is sent restricted", async () => {
    const state = await go("agents/new");
    await startAs("PM");
    await proceed(3);
    const group = screen().getByRole("radiogroup", { name: "Quem pode falar com o Theo" });
    await click(within(group).getByRole("radio", { name: /Só algumas pessoas/ }));
    expect(document.body.textContent).toContain("Só você, por enquanto");
    expect(document.body.textContent).not.toContain("sempre pode, como responsável");
    await proceed(2);
    await click(screen().getByRole("button", { name: "Criar Theo" }));
    await settle(6);
    expect(
      (state.calls.find((c) => c.method === "agents.create")?.args[1] as { audience?: unknown } | undefined)?.audience,
    ).toEqual({ mode: "people", userIds: [], roleIds: [], consultable: false });
  });
});

describe("audience rules", () => {
  const i18n = createI18n("pt-BR");
  const t = i18n.t.bind(i18n);
  const theo = (over: Partial<Agent>): Agent => ({
    id: "a",
    name: "Theo",
    handle: "theo",
    role: "",
    instructions: "",
    model: "m",
    ownerUserId: "u1",
    hasCredential: false,
    monthlyBudgetUsd: null,
    createdAt: "",
    ...over,
  });
  const names: Record<string, string> = { u1: "Walter", u2: "Ana", u3: "Bia", u4: "Caio" };
  const nameOf = (id: string) => names[id];

  test("notice and summary", () => {
    expect(audienceNotice(t, theo({}), nameOf)).toBe("");
    expect(audienceNotice(t, theo({ audience: { mode: "owner", userIds: [] } }), nameOf)).toBe(
      "O Theo só responde a Walter.",
    );
    expect(audienceNotice(t, theo({ audience: { mode: "people", userIds: ["u2"] } }), nameOf)).toBe(
      "O Theo só responde a Walter e Ana.",
    );
    // From the directory list (no user ids): "algumas pessoas".
    expect(audienceNotice(t, theo({ audienceMode: "people", canTalk: false }), nameOf)).toBe(
      "O Theo só responde a algumas pessoas.",
    );
    expect(audienceSummary(t, theo({ audience: { mode: "owner", userIds: [] } }), nameOf)).toBe("Só Walter");
    expect(audienceSummary(t, theo({ audience: { mode: "people", userIds: ["u2", "u3", "u4"] } }), nameOf)).toBe(
      "Walter, Ana e mais 2 pessoas",
    );
    // Roles first, the people after them counted.
    const roleName = (id: string) => ({ r1: "Suporte", r2: "Tecnologia" })[id];
    const both = theo({ audience: { mode: "people", userIds: ["u2", "u3"], roleIds: ["r1", "r2"] } });
    expect(audienceSummary(t, both, nameOf, roleName)).toBe("Suporte, Tecnologia e mais 3 pessoas");
    expect(audienceNotice(t, both, nameOf, roleName)).toBe(
      "O Theo só responde a Suporte, Tecnologia, Walter, Ana e Bia.",
    );
    expect(
      audienceSummary(t, theo({ audience: { mode: "people", userIds: [], roleIds: ["r1"] } }), nameOf, roleName),
    ).toBe("Suporte e Walter");
  });

  test("who can talk and who can edit", () => {
    expect(canTalk(theo({}))).toBe(true);
    expect(canTalk(theo({ canTalk: false }))).toBe(false);
    const member: OrgSummary = { id: ORG_ID, name: "Acme", role: "member", permissions: ["read", "post"] };
    const admin: OrgSummary = { ...member, permissions: ["read", "post", "manage_agents"] };
    expect(canEditAudience(member, theo({}), "u1")).toBe(true);
    expect(canEditAudience(member, theo({}), "u2")).toBe(false);
    // Who manages it, as the server says (`canManage`, ADR 0085 addendum of 2026-11-17): the key alone isn't enough.
    expect(canEditAudience(admin, theo({ canManage: true }), "u2")).toBe(true);
    expect(canEditAudience(admin, theo({}), "u2")).toBe(false);
  });

  test("whose lists show it: anyone's while it answers them, they manage it or they edit it; never the key alone", () => {
    const member: OrgSummary = { id: ORG_ID, name: "Acme", role: "member", permissions: ["read", "talk_to_agents"] };
    const manager: OrgSummary = { ...member, permissions: ["read", "talk_to_agents", "manage_agents"] };
    const locked = theo({ canTalk: false });
    expect(listsAgent(member, theo({}))).toBe(true);
    expect(listsAgent(member, locked)).toBe(false);
    // "Edit agents" where it reaches the agent (`canManage`, ADR 0085 addendum of 2026-11-17), not someone's private one.
    expect(listsAgent(manager, locked)).toBe(false);
    expect(listsAgent(manager, { ...locked, canManage: true })).toBe(true);
    // Named in its "Who can edit": listed though it doesn't answer them.
    expect(listsAgent(member, { ...locked, canEdit: true })).toBe(true);
    // An older server says nothing: it answers everyone.
    expect(listsAgent(member, theo({ canTalk: undefined }))).toBe(true);
  });

  test("agent.unavailable: the notice shows for me and the 'pensando…' goes away", async () => {
    const { createStreamsStore } = await import("@/realtime/context");
    const store = createStreamsStore();
    store.expect("c1", "m1", ["a"]);
    expect(Object.keys(store.get().streams.runs)).toHaveLength(1);
    store.unavailable({
      type: "agent.unavailable",
      agentId: "a",
      channelId: "c1",
      threadId: null,
      messageId: "m1",
      text: "Theo only replies to Ana.",
      code: "audience.only",
      params: { agentName: "Theo", names: ["Ana"] },
    });
    expect(Object.keys(store.get().streams.runs)).toHaveLength(0);
    // What words it, never the server's English.
    expect(store.get().notices.c1?.map((n) => [n.code, n.params?.names])).toEqual([["audience.only", ["Ana"]]]);
  });
});
