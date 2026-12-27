import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { LearnedSkill, PlanUsage, Run } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  agentSearch,
  changedKeys,
  channelsAfter,
  isRoutineRun,
  lineChanges,
  revertKey,
  runMatches,
  type Saved,
} from "@/lib/agent-edit";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, LODI_ID, NOW, ORG_ID, seedState, withRightHand } from "./fake-api";
import { giveAdaApps } from "./fakes/agent-apps";
import { hintOf, shownText } from "./hint";
import { addAgentApp, agentAppRow, openAgentApp, renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const DESIGN_ID = "00000000-0000-4000-8000-0000000000c9";

const go = async (query = "", state = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}${query}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(2);
};
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
/** Radix tabs activate on mouse down; the tabs not in the bar are in its "More" menu (opened on pointer down). */
const openTab = async (name: RegExp) => {
  const tabs = screen().getByRole("tablist", { name: "Seções da Ada" });
  const tab = within(tabs).queryByRole("tab", { name });
  if (tab) {
    await act(async () => fireEvent.mouseDown(tab, { button: 0 }));
    await settle(4);
    return;
  }
  await act(async () =>
    fireEvent.pointerDown(within(tabs).getByRole("button", { name: /^Mais/ }), { button: 0, ctrlKey: false }),
  );
  await settle(2);
  // Named by its button: "Mais", or "Mais 2" while those tabs hold unsaved changes.
  await click(within(screen().getByRole("menu", { name: /^Mais/ })).getByRole("menuitem", { name }));
  await settle(2);
};
const saveBar = () => screen().queryByRole("region", { name: "Alterações não salvas" });
/** The hidden text of the ⓘ named `About <label>`. */
const hintText = (inside: HTMLElement, label: string) => {
  const about = within(inside).getByRole("button", { name: `Sobre ${label}` });
  return document.getElementById(about.getAttribute("aria-describedby") ?? "")?.textContent;
};
const CONTEXT_RULE =
  "O contexto da Acme (o que a empresa faz, regras da casa) entra antes destas instruções em toda conversa: escreva aqui só o que é da Ada.";
const asMember = (state = seedState()) => {
  if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
  return state;
};
/** I (Walter) am a member and Ada's owner. */
const asOwner = () => {
  const state = asMember();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.ownerUserId = "u-walter";
  return state;
};
const updates = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "agents.update").map((c) => c.args[2]);

describe("agent page: tabs and the URL", () => {
  test("every tab in the bar, in one order; the chosen one goes to ?tab=; a link opens a tab", async () => {
    const { router } = await go();
    const tabs = screen().getByRole("tablist", { name: "Seções da Ada" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual([
      "Visão geral",
      "Aplicativos",
      "Instruções",
      "Skills",
      "Memória",
      "Atividade",
      "Arquivos",
      "Uso",
      "Configurações",
    ]);
    await openTab(/^Uso/);
    expect(router.state.location.search).toMatchObject({ tab: "usage" });
    expect(screen().getByRole("heading", { level: 1, name: "Ada" })).toBeTruthy();
    await openTab(/^Atividade/);
    expect(router.state.location.search).toMatchObject({ tab: "activity" });
    expect(screen().getByRole("searchbox", { name: "Buscar execuções" })).toBeTruthy();
    // Under the runs, in the fold: runs per day in pixels, the numbers as its legend (from the server's counts).
    const month = screen().getByRole("region", { name: /^O mês de / });
    expect(within(month).getByRole("img", { name: /^142 execuções em / })).toBeTruthy();
    expect(month.querySelector("canvas.ac-month-runs")).toBeTruthy();
    expect(month.querySelector(".agp-month__legend")?.textContent).toContain("142");
    cleanup();
    await go("?tab=memory");
    expect(
      within(screen().getByRole("tablist", { name: "Seções da Ada" }))
        .getByRole("tab", { name: /^Memória/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen().getByRole("article", { name: "Atualizar as instruções da Ada" })).toBeTruthy();
  });

  test("Activity ends on what the agent did in the audit log, for who may read it", async () => {
    const link = () => screen().queryByRole("link", { name: "Ver o que a Ada fez" });
    await go("?tab=activity");
    expect(link()?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings/audit?agent=${ADA_ID}`);
    cleanup();
    await go("?tab=activity", asOwner());
    expect(screen().getByRole("searchbox", { name: "Buscar execuções" })).toBeTruthy();
    expect(link()).toBeNull();
  });

  test("the cover with its actions; the face on its edge with the name and @ beside it; Como trabalha in the overview", async () => {
    await go();
    const hero = document.querySelector(".agp-hero") as HTMLElement;
    const cover = hero.querySelector(".agp-cover") as HTMLElement;
    // No status pill.
    expect(hero.textContent).not.toContain("Esperando aprovação");
    expect(hero.querySelector(".agp-face")).toBeTruthy();
    // How it works is a card of the overview, never under the name; its budget row says the money.
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    expect(hero.contains(work)).toBe(false);
    expect(work.closest(".agp-overview")).toBeTruthy();
    expect(hero.querySelector(".agp-idrow .agp-face + .agp-ident")).toBeTruthy();
    expect(work.textContent).toContain("US$\u00a012,30");
    expect(work.textContent).toContain("de US$\u00a040");
    expect(within(cover).getByRole("link", { name: "Conversar" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/dm/agent/${ADA_ID}`,
    );
    expect(within(cover).getByRole("button", { name: "Mais ações" })).toBeTruthy();
    expect(screen().getByRole("heading", { level: 1 }).textContent).toBe("Ada");
    expect(hero.querySelector(".agp-handle")?.textContent).toContain("@ada");
    // Who thinks: its model chosen right there, and the key it thinks with on the account's row, which opens the rest.
    expect(within(work).getByRole("combobox", { name: "Modelo" }).textContent).toContain("Claude Sonnet 5.5");
    expect(within(work).getByRole("button", { name: /^Conta/ }).textContent).toContain("Claude da Acme");
  });
});

describe("agent page: Configurações", () => {
  test("one section at a time, the first until one is chosen; Arquivar is a plain button, only Apagar is red", async () => {
    await go("?tab=settings");
    const nav = screen().getByRole("navigation", { name: "Seções das configurações" });
    const current = () =>
      within(nav)
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-current") === "true");
    const shown = () =>
      [...document.querySelectorAll(".agp-col--cfg [id^='agp-sec-']")].map((x) => x.id.replace("agp-sec-", ""));
    expect(current().map((b) => b.textContent)).toEqual(["Identidade e jeito"]);
    expect(shown()).toEqual(["identity"]);
    // The face beside its name and @handle only: who it reports to goes under them, the card's width.
    const id = document.getElementById("agp-sec-identity") as HTMLElement;
    expect(id.querySelector(".agp-id__fields")?.textContent).not.toContain("Responde a");
    expect(id.querySelector(".agp-id__more")?.textContent).toContain("Responde a");
    await click(within(nav).getByRole("button", { name: "Arquivar ou apagar" }));
    expect(current().map((b) => b.textContent)).toEqual(["Arquivar ou apagar"]);
    expect(shown()).toEqual(["danger"]);
    const danger = document.getElementById("agp-sec-danger") as HTMLElement;
    expect(within(danger).getByRole("button", { name: "Arquivar" }).className).not.toContain("danger");
    expect(within(danger).getByRole("button", { name: "Apagar" }).className).toContain("danger");
    // What editing covers is the card's ⓘ, not a paragraph under its choices.
    await click(within(nav).getByRole("button", { name: "Quem pode editar" }));
    const editors = document.getElementById("agp-sec-editors") as HTMLElement;
    expect(hintText(editors, "Quem pode editar a Ada")).toContain("Editar é mudar as instruções");
    expect(editors.querySelector(".stack-4 > .small.muted")).toBeNull();
    // What it may start by itself has a place in the list too.
    await click(within(nav).getByRole("button", { name: "Trabalho que ninguém pediu" }));
    expect(screen().getByRole("region", { name: "Trabalho que ninguém pediu" })).toBeTruthy();
  });

  test("a change waits while another section shows: the list marks it, the bar names it and Salvar goes to what stops it", async () => {
    const { router } = await go("?tab=settings&sec=budget");
    await type(screen().getByRole("textbox", { name: /^Orçamento mensal/ }), "55");
    const nav = screen().getByRole("navigation", { name: "Seções das configurações" });
    await click(within(nav).getByRole("button", { name: "Canais" }));
    expect(within(nav).getByRole("button", { name: /^Orçamento.*1 alteração/ })).toBeTruthy();
    expect(saveBar()?.querySelector(".agp-savebar__where")?.textContent).toBe("Orçamento");
    await click(within(nav).getByRole("button", { name: /^Orçamento/ }));
    const budget = screen().getByRole("textbox", { name: /^Orçamento mensal/ }) as HTMLInputElement;
    expect(budget.value).toBe("55");
    await type(budget, "0");
    await click(within(nav).getByRole("button", { name: "Canais" }));
    await click(within(saveBar() as HTMLElement).getByRole("button", { name: /^Salvar/ }));
    expect(router.state.location.search).toMatchObject({ sec: "budget" });
    expect(screen().getByRole("textbox", { name: /^Orçamento mensal/ })).toBeTruthy();
  });
});

describe("agent page: what it does", () => {
  test("what it does and how it works: the workspace context rule is the title's ⓘ, not a line or a note", async () => {
    await go();
    const does = screen().getByRole("region", { name: "O que a Ada faz" });
    expect(hintText(does, "O que a Ada faz")).toBe(CONTEXT_RULE);
    expect(does.querySelector(".ac-card__foot")).toBeNull();
    cleanup();
    await go("?tab=instructions");
    const how = screen().getByRole("region", { name: "O que a Ada faz" });
    expect(hintText(how, "O que a Ada faz")).toBe(CONTEXT_RULE);
    // Under the field, only the character count (and its words, for a screen reader); beside it, no note.
    expect(how.querySelectorAll(".newag__ta-meta > :not(.ac-visually-hidden)")).toHaveLength(1);
    expect(document.querySelector(".newag__note")).toBeNull();
  });

  test("someone who can't edit reads the instructions drawn as Markdown, never its marks", async () => {
    const state = asMember();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada)
      ada.instructions = [
        "## Papel",
        "Revisa PRs, **sempre** com teste.",
        "Responde em português.",
        "",
        "- Investiga primeiro",
        "- Abre PRs pequenos",
        "",
        // The worst case a pasted file brings: an unbroken address, another script, an emoji.
        `Docs: https://example.com/${"a".repeat(240)} · 日本語のメモ 🙂`,
      ].join("\n");
    await go("?tab=instructions", state);
    const how = screen().getByRole("region", { name: "O que a Ada faz" });
    expect(within(how).queryByRole("textbox")).toBeNull();
    expect(how.textContent).not.toMatch(/##|\*\*|- Investiga/);
    expect([...how.querySelectorAll("strong")].map((b) => b.textContent)).toContain("sempre");
    expect([...how.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Investiga primeiro",
      "Abre PRs pequenos",
    ]);
    // Its own lines stay lines, as written.
    expect(how.querySelector(".md p:not(.md__h)")?.textContent).toBe(
      "Revisa PRs, sempre com teste.\nResponde em português.",
    );
    expect(how.textContent).toContain("日本語のメモ 🙂");
  });

  test("the start of its instructions in whole sentences, never a full stop before the ellipsis", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada)
      ada.instructions =
        "Investiga primeiro: lê o código e as tarefas e erros relacionados antes de responder, e volta com o que achou e uma proposta concreta de PR com teste.\nTrabalha em branches e abre PRs pequenos; para mudanças grandes, abre o PR como rascunho e explica o plano ali.\nNunca faz merge sozinho: pede revisão a uma pessoa.";
    await go("", state);
    const does = screen().getByRole("region", { name: "O que a Ada faz" });
    const text = does.querySelector(".agp-prose")?.textContent ?? "";
    expect(text).toEndWith("explica o plano ali.");
    expect(text).not.toContain("…");
    expect(text).not.toContain("Nunca faz merge");
  });

  test("instructions in Markdown (an imported agent's) read as plain words, in three lines at most", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada)
      ada.instructions = [
        "# SOUL.md - Quem você é",
        "",
        "_Você não é um chatbot. Você está se tornando alguém._",
        "",
        "## Verdades",
        "",
        "- **Ajude de verdade.** Pule o “Ótima pergunta!” e ajude.",
        "- Tenha opiniões.",
        "- Seja cuidadosa com o que é dos outros.",
        "- Lembre do que importa.",
      ].join("\n");
    await go("", state);
    const does = screen().getByRole("region", { name: "O que a Ada faz" });
    expect(does.querySelector(".agp-prose")?.textContent).toBe(
      "Você não é um chatbot. Você está se tornando alguém.\nAjude de verdade. Pule o “Ótima pergunta!” e ajude.\nTenha opiniões.",
    );
  });
});

describe("agent page: its files", () => {
  test("Arquivos lists the Drive files it made or changed, filters by kind, and opens one", async () => {
    await go("?tab=files");
    const card = screen().getByRole("region", { name: "Arquivos da Ada" });
    expect(card.textContent).toContain("Corrige o checkout com carrinho vazio");
    // Another agent's file isn't here.
    expect(card.textContent).not.toContain("Organograma do time");
    // The title alone: no line under it, no ⓘ.
    expect(card.querySelector(".ac-hint")).toBeNull();
    expect(within(card).getByRole("radiogroup", { name: "Tipo" })).toBeTruthy();
  });

  test("a private file shows a lock, as the Drive does, in place of where it lives", async () => {
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (!eng) throw new Error("#eng expected");
    eng.visibility = "private";
    await go("?tab=files", state);
    const card = screen().getByRole("region", { name: "Arquivos da Ada" });
    const line = card.querySelector(".agp-file .small.muted") as HTMLElement;
    // Who sees it is the lock's hint, never words on the line; the channel isn't named in its place either.
    const lock = within(line).getByRole("button", { name: "Quem vê" });
    expect(document.getElementById(lock.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Membros de #eng");
    expect(line.textContent).not.toContain("· #eng");
  });
});

describe("agent page: its usage (ADR 0063)", () => {
  test("Uso: the month by account, the account it thinks with now with its part, and by account", async () => {
    await go("?tab=usage");
    const month = screen().getByRole("region", { name: "Uso da Ada" });
    // The MacBook's own sign-in, the viewer's: the account their agents share, as the Connect cards name it.
    expect([...month.querySelectorAll(".plan-legend__item")].map((x) => x.textContent)).toEqual([
      "97% na conta que os seus agentes dividem",
      "2,6% pela API",
    ]);
    // The plan has no price; what the API key charged is with its account, below.
    expect(month.textContent).not.toContain("US$");
    expect(within(month).getByRole("img", { name: /^Tokens por dia em / })).toBeTruthy();
    const now = screen().getByRole("region", { name: "Agora" });
    expect(now.textContent).toContain("A conta que os seus agentes dividem");
    expect(now.textContent).toContain("divide com Atlas");
    // Its part of each window in full ink, and in words; the estimate says so.
    const week = within(now).getByRole("meter", { name: "Semana" });
    expect(week.getAttribute("aria-valuenow")).toBe("41");
    expect(week.querySelector(".ac-meter__part")?.getAttribute("style")).toContain("width: 30%");
    expect(now.textContent).toContain("Parte da Ada: ≈ 30%");
    expect(shownText(now)).toContain("Estimativa.");
    expect(shownText(now)).not.toContain("é uma estimativa");
    expect(hintOf("Agora", now).text).toContain("a parte de cada agente é uma estimativa");
    // It informs: changing the account is "Quem pensa"'s. Its one button is the ⓘ.
    expect(within(now).getAllByRole("button")).toEqual([hintOf("Agora", now).button]);
    const sources = screen().getByRole("region", { name: "Por conta, este mês" });
    expect(sources.textContent).toContain("97% do mês");
    expect(sources.textContent).toContain("US$\u00a00,80 pagos");
  });

  test("Agora lists the plan's models at a limit of their own under the account's windows", async () => {
    const api = createFakeApi(seedState());
    const seeded = api.agents.planUsage;
    const at = new Date().toISOString();
    api.agents.planUsage = async (...args) => {
      const view = await seeded(...args);
      const current = view.current?.usage && {
        ...view.current,
        provider: "opencode",
        usage: {
          ...view.current.usage,
          models: { "glm-5.3": { at, until: "2099-01-01T15:40:00.000Z" }, "minimax-m3": { at, off: true as const } },
        },
      };
      return { ...view, current: current ?? null };
    };
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=usage`, { api });
    await settle(8);
    const now = screen().getByRole("region", { name: "Agora" });
    const rows = [...now.querySelectorAll(".plan-model")].map((r) => r.textContent);
    expect(rows).toEqual(["MiniMax M3Desligado", expect.stringMatching(/^GLM-5\.3Sem cota · renova /)]);
  });

  test("a member sees the tokens and the percentages, never money", async () => {
    await go("?tab=usage", asMember());
    const month = screen().getByRole("region", { name: "Uso da Ada" });
    expect(month.textContent).toContain("97% na conta que os seus agentes dividem");
    expect(screen().getByRole("region", { name: "Por conta, este mês" }).textContent).toContain("2% do orçamento");
    const shown = ["Uso da Ada", "Agora", "Por conta, este mês"].map(
      (name) => screen().getByRole("region", { name }).textContent,
    );
    expect(shown.join(" ")).not.toContain("US$");
  });
});

describe("agent page: the budget on the overview", () => {
  test("the budget row of Como trabalha opens Orçamento in a dialog: Save saves it, Cancel puts it back", async () => {
    const { state } = await go("?tab=overview");
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    await click(within(work).getByRole("button", { name: /^Orçamento/ }));
    const dialog = screen().getByRole("dialog", { name: "Orçamento" });
    await type(within(dialog).getByRole("textbox", { name: /^Orçamento mensal/ }), "55,5");
    await click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(screen().queryByRole("dialog", { name: "Orçamento" })).toBeNull();
    expect(saveBar()).toBeNull();
    await click(within(work).getByRole("button", { name: /^Orçamento/ }));
    const again = screen().getByRole("dialog", { name: "Orçamento" });
    await type(within(again).getByRole("textbox", { name: /^Orçamento mensal/ }), "55,5");
    await click(within(again).getByRole("button", { name: "Salvar" }));
    await settle(6);
    expect(updates(state)).toEqual([{ monthlyBudgetUsd: 55.5 }]);
    expect(screen().queryByRole("dialog", { name: "Orçamento" })).toBeNull();
  });

  test("Com quem's rows open their dialogs: who answers, who may talk, its channels", async () => {
    await go("?tab=overview");
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    const team = screen().getByRole("region", { name: "Com quem a Ada trabalha" });
    // Its channels are names as written, at the row's end.
    const channels = within(team).getByRole("button", { name: /^Canais/ });
    expect(channels.querySelector(".ac-setrow__value")?.textContent).toMatch(/^#/);
    for (const [row, title] of [
      [/^Responsável/, "Responsável"],
      [/^Quem pode falar/, "Quem pode falar com a Ada"],
      [/^Canais/, "Canais"],
    ] as const) {
      await click(within(team).getByRole("button", { name: row }));
      const dialog = screen().getByRole("dialog", { name: title });
      await click(within(dialog).getByRole("button", { name: "Cancelar" }));
      expect(screen().queryByRole("dialog", { name: title })).toBeNull();
    }
    // What it may use is a card of its own: no row of Como trabalha says it.
    expect(within(work).queryByRole("button", { name: /^Pode usar/ })).toBeNull();
    expect(screen().getByRole("region", { name: "Aplicativos" })).toBeTruthy();
  });

  test("a member reads who thinks from the agent (no computer)", async () => {
    const state = asMember();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.brain = { kind: "claude_code", model: "Sonnet" };
    await go("", state);
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    // The plan that pays for it in the title, the model as its value; nothing to pick.
    expect(work.textContent).toContain("Pensa com ClaudeSonnet");
    expect(within(work).queryByRole("combobox")).toBeNull();
    // A member doesn't see where it works or its browser.
    expect(work.textContent).not.toContain("Trabalha");
    expect(work.textContent).not.toContain("Navegador");
  });
});

describe("agent page: quick edits on the overview", () => {
  /** The chosen option of a segmented control. */
  const chosen = (group: HTMLElement) =>
    within(group)
      .getAllByRole("radio")
      .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;
  const writes = (state: ReturnType<typeof seedState>) => state.calls.filter((c) => c.method === "access.set");
  /** Ada at "Ler e escrever" in GitHub, the page open on its overview. */
  const withGitHub = async (state = seedState()) => {
    const api = createFakeApi(state);
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: { "conn-gh": true },
      scopes: [{ connectionId: null, scope: "memory:write" }],
      tools: { allow: [], deny: [] },
    });
    state.calls.length = 0;
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(8);
    return state;
  };

  const level = (name: string) => agentAppRow(name)?.querySelector(".ac-setrow__value")?.textContent;
  /** That app's dialog put at `choice`, and closed. */
  const setLevel = async (dialog: HTMLElement, choice: string) => {
    await click(within(dialog).getByRole("radio", { name: choice }));
    await click(within(dialog).getByRole("button", { name: "Pronto" }));
  };
  const saveChanges = async () => {
    await click(within(saveBar() as HTMLElement).getByRole("button", { name: /^Salvar/ }));
    await settle(8);
  };

  test("Aplicativos: the Apps tab's own rows, in its order, then the built-in tools", async () => {
    const api = createFakeApi(seedState());
    await giveAdaApps(api, "normal");
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(10);
    const rows = () =>
      [...screen().getByRole("region", { name: "Aplicativos" }).querySelectorAll(".ac-setrow--mark")].map(
        (r) => r.textContent,
      );
    const overview = rows();
    expect(within(screen().getByRole("region", { name: "Aplicativos" })).queryByRole("radiogroup")).toBeNull();
    await openTab(/^Aplicativos/);
    await settle(4);
    expect(rows().length).toBeGreaterThan(4);
    expect(overview).toEqual([...rows(), agentAppRow("Ferramentas nativas")?.textContent ?? ""]);
  });

  test("Aplicativos: a level picked in the app's dialog waits for the page's save bar, on either tab", async () => {
    const state = await withGitHub();
    expect(level("GitHub")).toBe("Ler e escrever");
    await setLevel(await openAgentApp("GitHub"), "Ler");
    expect(agentAppRow("GitHub")?.textContent).toBe("GitHubAntes: Ler e escreverLer");
    expect(writes(state)).toHaveLength(0);
    expect(saveBar()?.textContent).toContain("1 alteração");
    // One draft: the Apps tab shows the same change.
    await openTab(/^Aplicativos/);
    expect(level("GitHub")).toBe("Ler");
    await openTab(/^Visão geral/);
    await saveChanges();
    expect(writes(state)).toHaveLength(1);
    expect(saveBar()).toBeNull();
    expect(level("GitHub")).toBe("Ler");
  });

  test("an app whose tools were picked one by one reads Personalizado, and its dialog has the four choices", async () => {
    const api = createFakeApi(seedState());
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: { "conn-gh": true },
      scopes: [],
      tools: { allow: [], deny: [{ connectionId: "conn-gh", name: "github_merge_pull_request" }] },
    });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(8);
    expect(level("GitHub")).toBe("Personalizado");
    const github = await openAgentApp("GitHub");
    expect(
      within(github)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Sem acesso", "Ler", "Ler e escrever", "Personalizado"]);
  });

  test("GitHub's repositories are chosen without leaving the overview", async () => {
    await withGitHub();
    const github = await openAgentApp("GitHub");
    await click(within(github).getAllByRole("button", { name: "Escolher" })[0] as HTMLElement);
    await settle(4);
    expect(screen().getAllByRole("dialog", { hidden: true })).toHaveLength(2);
    expect(document.querySelector(".agp-overview")).toBeTruthy();
  });

  test("an app taken off stays in the list, saying what it was, until it is saved", async () => {
    await withGitHub();
    await setLevel(await openAgentApp("GitHub"), "Sem acesso");
    expect(agentAppRow("GitHub")?.textContent).toBe("GitHubAntes: Ler e escreverSem acesso");
    await saveChanges();
    expect(agentAppRow("GitHub")).toBeNull();
  });

  test("no app yet: one way in, Adicionar app, with the workspace's apps and then the store", async () => {
    const { state } = await go();
    const apps = screen().getByRole("region", { name: "Aplicativos" });
    expect(apps.textContent).toContain("A Ada ainda não usa nenhum app");
    const add = within(apps).getAllByRole("button", { name: "Adicionar app" });
    expect(add).toHaveLength(1);
    await act(async () => fireEvent.pointerDown(add[0] as HTMLElement, { button: 0, ctrlKey: false }));
    await settle(2);
    const menu = screen().getByRole("menu", { name: "Adicionar app" });
    expect(menu.textContent).toContain("No workspace");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.at(-1)?.textContent).toContain("Adicionar app");
    // It starts at its first level, reading, with its dialog open on it.
    await click(within(menu).getByRole("menuitem", { name: "GitHub" }));
    await settle(6);
    await click(within(screen().getByRole("dialog", { name: "GitHub" })).getByRole("button", { name: "Pronto" }));
    expect(level("GitHub")).toBe("Ler");
    // With an app in the list, Adicionar app is the card's quiet action.
    expect(within(apps).getByRole("button", { name: "Adicionar app" }).closest(".ac-card__action")).toBeTruthy();
    expect(writes(state)).toHaveLength(0);
    await saveChanges();
    expect(writes(state)).toHaveLength(1);
  });

  test("Nativos: one level per area in a dialog, saved together with Salvar, and Desfazer", async () => {
    const { state } = await go();
    expect(agentAppRow("Ferramentas nativas")?.textContent).toMatch(/^Ferramentas nativas\d+ de \d+ ligados?$/);
    const dialog = await openAgentApp("Ferramentas nativas");
    expect(within(dialog).getByRole("button", { name: "Salvar" }).hasAttribute("disabled")).toBe(true);
    const drive = within(dialog).getByRole("radiogroup", { name: "Nível em Drive" });
    const other = within(drive)
      .getAllByRole("radio")
      .find((r) => r.getAttribute("aria-checked") !== "true") as HTMLElement;
    await click(other);
    // Nothing is saved before Salvar.
    expect(writes(state)).toHaveLength(0);
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(6);
    expect(writes(state)).toHaveLength(1);
    expect(screen().queryByRole("dialog", { name: "Ferramentas nativas" })).toBeNull();
    expect(document.body.textContent).toContain("Nativos da Ada salvos.");
    await click(screen().getByRole("button", { name: "Desfazer" }));
    await settle(6);
    expect(writes(state)).toHaveLength(2);
  });

  test("Perguntar antes de agir: a choice saves at once, Nunca's exception behind the ⓘ, and Desfazer", async () => {
    const { state } = await go();
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    const asks = () => within(work).getByRole("radiogroup", { name: "Perguntar antes de agir" });
    expect(chosen(asks())).toBe("Só o arriscado");
    expect(within(work).queryByRole("button", { name: "Sobre Perguntar antes de agir" })).toBeNull();
    await click(within(asks()).getByRole("radio", { name: "Nunca" }));
    await settle(6);
    expect(updates(state)).toEqual([{ approvalsLevel: "never" }]);
    expect(chosen(asks())).toBe("Nunca");
    expect(work.textContent).toContain("Não pergunta nada, nem em merge, deploy e pagamentos.");
    expect(hintText(work, "Perguntar antes de agir")).toStartWith("Exceção:");
    expect(document.body.textContent).toContain("Ada agora: Nunca perguntar.");
    await click(screen().getByRole("button", { name: "Desfazer" }));
    await settle(6);
    expect(updates(state)).toHaveLength(2);
    expect(chosen(asks())).toBe("Só o arriscado");
  });

  test("O que faz: Editar opens the instructions right there; Cancelar puts them back, Salvar saves them", async () => {
    const { state } = await go();
    const does = screen().getByRole("region", { name: "O que a Ada faz" });
    await click(within(does).getByRole("button", { name: "Editar" }));
    await type(within(does).getByRole("textbox", { name: "Instruções" }), "Revisa PRs pequenos.");
    await click(within(does).getByRole("button", { name: "Cancelar" }));
    expect(within(does).queryByRole("textbox")).toBeNull();
    expect(saveBar()).toBeNull();
    await click(within(does).getByRole("button", { name: "Editar" }));
    await type(within(does).getByRole("textbox", { name: "Instruções" }), "Revisa PRs pequenos.");
    await click(within(does).getByRole("button", { name: "Salvar" }));
    await settle(6);
    expect(updates(state)).toEqual([{ instructions: "Revisa PRs pequenos." }]);
    expect(within(does).queryByRole("textbox")).toBeNull();
    expect(does.textContent).toContain("Revisa PRs pequenos.");
  });

  test("the worst case: long names and three apps, every name whole with its own levels", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) {
      ada.name = "Ada Beatriz Albuquerque Nogueira";
      ada.role = "Engenheira de plataforma, confiabilidade e segurança da informação";
    }
    const joao = state.members.find((m) => m.userId === "u-joao");
    if (joao) joao.name = "João Pedro de Alcântara Figueiredo";
    const api = createFakeApi(state);
    const names = [
      "Base de conhecimento do Customer Success para contas Enterprise",
      "Manuais de operação e runbooks de plantão",
    ];
    const ids: string[] = [];
    for (const [n, label] of names.entries()) {
      const made = await api.customConnectors.connect(ORG_ID, {
        serverUrl: `https://mcp-${n}.example.com/mcp`,
        label,
        apiKey: "key",
        returnTo: `/org/${ORG_ID}/agents/${ADA_ID}`,
        personal: false,
        initialAgentIds: [],
      });
      if (made.status === "connected") ids.push(made.server.id);
    }
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: { "conn-gh": true, ...Object.fromEntries(ids.map((id) => [id, true])) },
      scopes: [{ connectionId: null, scope: "memory:write" }],
      tools: { allow: [], deny: [] },
    });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(8);
    for (const name of ["GitHub", ...names]) expect(level(name)).toBe("Ler e escrever");
    expect(screen().getByRole("region", { name: "O que a Ada Beatriz Albuquerque Nogueira faz" })).toBeTruthy();
    expect(
      screen().getByRole("region", { name: "Com quem a Ada Beatriz Albuquerque Nogueira trabalha" }).textContent,
    ).toContain("João Pedro de Alcântara Figueiredo");
  });

  test("a member reads every level: no choices, no Adicionar app, no Editar", async () => {
    await withGitHub(asMember());
    const apps = screen().getByRole("region", { name: "Aplicativos" });
    expect(within(apps).queryByRole("button", { name: "Adicionar app" })).toBeNull();
    expect(level("GitHub")).toBe("Ler e escrever");
    const github = await openAgentApp("GitHub");
    expect(within(github).queryByRole("radiogroup")).toBeNull();
    expect(github.textContent).toContain("Ler e escrever");
    await click(within(github).getByRole("button", { name: "Pronto" }));
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    expect(within(work).queryByRole("radiogroup")).toBeNull();
    expect(work.textContent).toContain("Só o arriscado");
    const does = screen().getByRole("region", { name: "O que a Ada faz" });
    expect(within(does).queryByRole("button", { name: "Editar" })).toBeNull();
  });
});

describe("agent page: a plan's limits where the budget was (ADR 0063 §5)", () => {
  const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const LIMITS: PlanUsage = {
    windows: [
      { kind: "five_hour", usedPercent: 12, resetsAt: hours(2) },
      { kind: "seven_day", usedPercent: 40, resetsAt: hours(72) },
    ],
    source: "probe",
    at: new Date().toISOString(),
  };
  /** Ada thinks with Claude Team; `spent`: what she spent through the API this month. */
  const onPlan = (spent: number, usage: PlanUsage | null = LIMITS) => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) {
      ada.brain = {
        kind: "claude_code",
        model: "Sonnet",
        account: "Claude Team",
        ...(usage ? { usage } : {}),
      };
    }
    state.spentUsd = { [ADA_ID]: spent };
    return state;
  };
  const line = (el: Element) => el.querySelector(".ac-planmeter__line")?.textContent;

  test("on a plan: its account's tightest windows and one bar, and no budget while it spent nothing through the API", async () => {
    const { router } = await go("", onPlan(0));
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    expect(line(work)).toBe("Claude Team · semana 40% · 5h 12% usado");
    expect(within(work).getByRole("meter", { name: "Semana" }).getAttribute("aria-valuenow")).toBe("40");
    expect(work.textContent).not.toMatch(/orçamento|US\$/);
    // Its row's dialog: the same line, nothing called a budget, and the rest in Uso.
    expect(within(work).queryByRole("button", { name: /^Orçamento/ })).toBeNull();
    await click(within(work).getByRole("button", { name: /^Uso/ }));
    const card = screen().getByRole("dialog", { name: "Uso" });
    expect(line(card)).toBe("Claude Team · semana 40% · 5h 12% usado");
    expect(card.textContent).not.toMatch(/orçamento|US\$/);
    await click(within(card).getByRole("button", { name: "Ver tudo" }));
    expect(router.state.location.search).toMatchObject({ tab: "usage" });
  });

  test("on a plan that also spent through the API: the plan's limits first, the budget after them", async () => {
    await go("", onPlan(12.3));
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    const text = work.textContent ?? "";
    expect(text.indexOf("Claude Team · semana 40%")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Claude Team · semana 40%")).toBeLessThan(text.indexOf("US$\u00a012,30 de US$\u00a040"));
    await click(within(work).getByRole("button", { name: /^Uso/ }));
    const card = screen().getByRole("dialog", { name: "Uso" });
    expect(card.textContent).toMatch(/Claude Team · semana 40% · 5h 12% usado.*US\$\u00a012,30 de US\$\u00a040 em /);
  });

  test("on the API: the budget as before, and no plan line", async () => {
    await go();
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    expect(work.querySelector(".ac-planmeter")).toBeNull();
    expect(work.textContent).toContain("US$\u00a012,30");
    expect(within(work).getByRole("button", { name: /^Orçamento/ })).toBeTruthy();
    expect(within(work).queryByRole("button", { name: /^Uso/ })).toBeNull();
  });

  test("a plan whose windows aren't known yet shows nothing rather than 0%", async () => {
    await go("", onPlan(0, null));
    const work = screen().getByRole("region", { name: "Como a Ada trabalha" });
    expect(work.querySelector(".ac-planmeter")).toBeNull();
    expect(work.textContent).not.toMatch(/orçamento|US\$/);
    expect(within(work).queryByRole("button", { name: /^Uso/ })).toBeNull();
    expect(within(work).queryByRole("button", { name: /^Orçamento/ })).toBeNull();
  });

  test("near the limit it says when the window renews", async () => {
    const almost: PlanUsage = {
      ...LIMITS,
      windows: [{ kind: "five_hour", usedPercent: 92, resetsAt: new Date(Date.now() + 90 * 60_000).toISOString() }],
    };
    await go("", onPlan(0, almost));
    await click(
      within(screen().getByRole("region", { name: "Como a Ada trabalha" })).getByRole("button", { name: /^Uso/ }),
    );
    const card = screen().getByRole("dialog", { name: "Uso" });
    expect(line(card)).toBe("Claude Team · 5h 92% usado");
    expect(card.querySelector(".ac-planmeter__state")?.textContent).toMatch(
      /^Quase no limite · renova (\S+ )?às \d\d:\d\d$/,
    );
  });

  test("Atividade: the month's numbers leave the money out until it spends through the API", async () => {
    const legend = () =>
      screen()
        .getByRole("region", { name: /^O mês de / })
        .querySelector(".agp-month__legend")?.textContent ?? "";
    await go("?tab=activity", onPlan(0));
    expect(legend()).toContain("142");
    expect(legend()).not.toMatch(/Gasto|Orçamento|US\$/);
    cleanup();
    await go("?tab=activity", onPlan(12.3));
    expect(legend()).toContain("Gasto");
    expect(legend()).toContain("US$\u00a012,30");
  });
});

describe("agent page: who edits what", () => {
  test("members read: values, not inputs; never money; no runs", async () => {
    await go("?tab=settings", asMember());
    expect(document.body.textContent).toContain("Você vê como a Ada trabalha.");
    expect(screen().queryByLabelText("Nome")).toBeNull();
    expect(screen().queryByRole("group", { name: "Cor" })).toBeNull();
    expect(screen().queryByRole("combobox", { name: "Responsável" })).toBeNull();
    expect(document.body.textContent).toContain("Só admins mudam");
    await click(screen().getByRole("button", { name: "Orçamento" }));
    expect(document.body.textContent).toContain("Só admins veem o gasto dos agentes e mudam o limite.");
    // The model says its cost as a tier, never in dollars.
    expect(document.body.textContent).not.toContain("US$");
    await openTab(/^Visão geral/);
    expect(document.body.textContent).not.toContain("US$");
    await openTab(/^Aplicativos/);
    expect(screen().queryByRole("radiogroup", { name: "Nível em GitHub" })).toBeNull();
    await openTab(/^Atividade/);
    // Who sees the runs is one quiet line, not a card holding one sentence.
    expect(screen().getByText("Só admins e João veem as execuções.").closest(".agp-readonly")).not.toBeNull();
    expect(screen().getByText("Só admins e João veem as execuções.").closest(".agp-card")).toBeNull();
    // The instructions' card says who changes them in its head: no note over the card says it again.
    await openTab(/^Instruções/);
    expect(document.querySelector(".agp-readonly")).toBeNull();
    expect(screen().getByRole("region", { name: "O que a Ada faz" }).textContent).toContain("João");
    expect(saveBar()).toBeNull();
  });

  test("the owner changes the instructions, look, audience and computer, not access; the save sends only what they may", async () => {
    const { state } = await go("?tab=settings", asOwner());
    expect(screen().queryByLabelText("Nome")).toBeNull();
    expect(document.body.textContent).toContain("Você é responsável da Ada");
    // The look is right on the page: colors, then the eyes and what it wears as sliding rows.
    await click(within(screen().getByRole("group", { name: "Cor" })).getByRole("button", { name: "Rosa" }));
    expect(saveBar()?.textContent).toContain("1 alteração");
    // Its owner edits how it works (ADR 0085 addendum of 2026-11-17): the instructions are theirs to change.
    await openTab(/^Instruções/);
    await type(screen().getByRole("textbox", { name: "Instruções" }), "Instruções de Ada.\nAbre PRs pequenos.");
    expect(saveBar()?.textContent).toContain("2 alterações");
    // Access is an admin's call, like the agent's scopes: the owner reads it.
    await openTab(/^Aplicativos/);
    expect(screen().queryByRole("radiogroup", { name: "Nível em GitHub" })).toBeNull();
    expect(document.body.textContent).toContain("Só admins dão ou tiram acessos e repositórios.");
    await openTab(/^Visão geral/);
    const apps = screen().getByRole("region", { name: "Aplicativos" });
    expect(apps.querySelector(".ac-card__action")?.textContent).toBe("Só admins mudam");
    await click(within(saveBar() as HTMLElement).getByRole("button", { name: /^Salvar/ }));
    await settle(6);
    expect(updates(state)).toEqual([
      {
        instructions: "Instruções de Ada.\nAbre PRs pequenos.",
        appearance: { color: "rose", eyes: "round", accessory: "none" },
      },
    ]);
  });

  test("the owner puts it in and takes it out of the channels they're in; the others show as they are", async () => {
    const state = asOwner();
    // An admin put Ada in #design, which I'm not in.
    state.channels.push({
      id: DESIGN_ID,
      name: "design",
      topic: "",
      visibility: "public",
      isMember: false,
      createdAt: NOW.toISOString(),
    });
    state.channelMembers[DESIGN_ID] = [{ type: "agent", id: ADA_ID }];
    await go("?tab=settings&sec=channels", state);
    const card = document.getElementById("agp-sec-channels") as HTMLElement;
    expect(within(card).queryByRole("checkbox", { name: "#design" })).toBeNull();
    expect(card.querySelector(".agp-chips")?.textContent).toBe("design");
    expect(hintText(card, "Canais")).toBe("Você muda só os canais em que está. Para mexer em outro, entre nele antes.");
    await click(within(card).getByRole("checkbox", { name: "#general" }));
    await click(within(card).getByRole("checkbox", { name: "#eng" }));
    await click(within(saveBar() as HTMLElement).getByRole("button", { name: /^Salvar/ }));
    await settle(8);
    expect(state.calls.find((c) => c.method === "agents.setChannels")?.args[2]).toEqual([
      { channelId: DESIGN_ID, autoReply: true },
      { channelId: GENERAL_ID },
    ]);
  });
});

describe("agent page: inline editing and the save bar", () => {
  test("changes add up in one bar: count, names, Ver (old → new, Desfazer), Desfazer on the card, Descartar", async () => {
    await go("?tab=instructions");
    const box = screen().getByRole("textbox", { name: "Instruções" });
    // Nothing typed or pasted is cut: the limit shows near it, never a native cap.
    expect(box.getAttribute("maxlength")).toBeNull();
    await type(box, "Instruções de Ada.\nAbre PRs pequenos.");
    const card = box.closest("section") as HTMLElement;
    expect(card.getAttribute("data-changed")).toBe("true");
    // The card offers its Desfazer, with no "Alterado" beside it: the tab's count and the bar say it changed.
    expect(within(card).getByRole("button", { name: "Desfazer: Instruções" })).toBeTruthy();
    expect(card.textContent).not.toContain("Alterado");
    const see = within(card).getByRole("button", { name: "Ver o que mudou" });
    // In the card's head, beside Desfazer: the save bar floats over whatever is low on the screen.
    expect(see.closest(".ac-card__head")).not.toBeNull();
    await click(see);
    expect(within(card).getByRole("group", { name: "O que mudou nas instruções" }).textContent).toContain(
      "Abre PRs pequenos.",
    );
    expect(
      within(screen().getByRole("tablist", { name: "Seções da Ada" })).getByRole("tab", { name: /^Instruções/ })
        .textContent,
    ).toBe("Instruções1");
    await openTab(/^Configurações/);
    // The name edits in place: its button opens the field, Enter keeps what was typed.
    await click(screen().getByRole("button", { name: /^Editar nome/ }));
    await type(screen().getByLabelText("Nome"), "Ada Lovelace");
    await act(async () => fireEvent.keyDown(screen().getByLabelText("Nome"), { key: "Enter" }));
    const bar = saveBar() as HTMLElement;
    // A new name moves the @ too.
    expect(bar.textContent).toContain("3 alterações");
    expect(bar.textContent).toContain("Identidade e jeito e Instruções");
    await click(within(bar).getByRole("button", { name: "Ver" }));
    const list = screen().getByRole("dialog", { name: "O que mudou" });
    expect(list.textContent).toContain("1 linha nova");
    expect(list.textContent).toContain("Ada → Ada Lovelace");
    expect(list.textContent).toContain("@ada → @adalovelace");
    await click(within(list).getByRole("button", { name: "Desfazer: Nome" }));
    expect(document.getElementById("agp-name")?.textContent).toBe("Ada");
    expect(saveBar()?.textContent).toContain("1 alteração");
    await click(within(saveBar() as HTMLElement).getByRole("button", { name: "Descartar" }));
    expect(saveBar()).toBeNull();
  });

  test("Salvar: one PATCH, one access write for every level, the channels kept, then a toast", async () => {
    const { state } = await go("?tab=access");
    // An app added starts at "Ler", with its dialog open on it.
    const github = await addAgentApp("GitHub");
    expect(within(github).getByRole("radio", { name: "Ler" }).getAttribute("aria-checked")).toBe("true");
    await click(within(github).getByRole("radio", { name: "Ler e escrever" }));
    await click(within(github).getByRole("button", { name: "Pronto" }));
    expect(agentAppRow("GitHub")?.textContent).toBe("GitHubAntes: Sem acessoLer e escrever");
    await openTab(/^Configurações/);
    await click(screen().getByRole("button", { name: "Orçamento" }));
    await type(screen().getByRole("textbox", { name: /^Orçamento mensal/ }), "55,5");
    const sections = within(screen().getByRole("navigation", { name: "Seções das configurações" }));
    await click(sections.getByRole("button", { name: "Canais" }));
    await click(screen().getByRole("checkbox", { name: "#general" }));
    expect(saveBar()?.textContent).toContain("3 alterações");
    await click(within(saveBar() as HTMLElement).getByRole("button", { name: /^Salvar/ }));
    await settle(8);
    expect(updates(state)).toEqual([{ monthlyBudgetUsd: 55.5 }]);
    const writes = state.calls.filter((c) => c.method === "access.set");
    expect(writes).toHaveLength(1);
    expect((writes[0]?.args[2] as { connectors: Record<string, boolean> } | undefined)?.connectors).toEqual({
      "conn-gh": true,
    });
    expect(state.calls.find((c) => c.method === "agents.setChannels")?.args[2]).toEqual([
      { channelId: ENG_ID, autoReply: true },
      { channelId: GENERAL_ID },
    ]);
    expect(document.body.textContent).toContain("Alterações da Ada salvas.");
    expect(saveBar()).toBeNull();
  });

  test("Drive at 'Ler e escrever': its ⓘ says in plain words what she may do there, deleting files included", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: {},
      scopes: ["memory:write", "drive:write"].map((scope) => ({ connectionId: null, scope })),
      tools: { allow: [], deny: [] },
    });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(8);
    await openAgentApp("Ferramentas nativas");
    await click(screen().getByRole("button", { name: "Sobre Drive" }));
    expect(document.body.textContent).toContain("Lê, cria, edita, organiza e apaga arquivos do Drive.");
  });

  test("Conectores: 'Ler e escrever' gives every connector full access in one click, saved in one write", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    // A server Ada only reads, beside GitHub, which she doesn't use.
    const res = await api.customConnectors.connect(ORG_ID, {
      serverUrl: "https://oauth.suporte.example.com",
      label: "Suporte",
      returnTo: "/",
    });
    if (res.status !== "connected") throw new Error("expected connected");
    const server = res.server.id;
    await api.customConnectors.saveTools(ORG_ID, server, {
      label: "Suporte",
      tools: res.server.tools.map((x) => ({ name: x.name, access: x.sensitive ? "approval" : "read", label: x.name })),
    });
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: {},
      scopes: [
        { connectionId: null, scope: "memory:write" },
        { connectionId: server, scope: `custom:${server}:read` },
      ],
      tools: { allow: [], deny: [] },
    });
    state.calls.length = 0;
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(8);
    const level = (name: string) => agentAppRow(name)?.querySelector(".ac-setrow__value")?.textContent;
    expect([level("GitHub"), level("Suporte")]).toEqual([undefined, "Ler"]);
    // One quiet action over the list, in the card's head, with the rows' own words; the apps not used yet come with it.
    const all = screen().getByRole("button", { name: "Mudar todos" });
    expect(all.closest(".ac-card__action")).toBeTruthy();
    await act(async () => fireEvent.pointerDown(all, { button: 0, ctrlKey: false }));
    await settle(2);
    const menu = screen().getByRole("menu", { name: "Mudar todos" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((r) => r.textContent),
    ).toEqual(["Sem acesso", "Ler", "Ler e escrever"]);
    await click(within(menu).getByRole("menuitem", { name: "Ler e escrever" }));
    expect([level("GitHub"), level("Suporte")]).toEqual(["Ler e escrever", "Ler e escrever"]);
    expect(saveBar()?.textContent).toContain("2 alterações");
    await click(within(saveBar() as HTMLElement).getByRole("button", { name: /^Salvar/ }));
    await settle(8);
    const writes = state.calls.filter((c) => c.method === "access.set");
    expect(writes).toHaveLength(1);
    const input = writes[0]?.args[2] as { connectors: Record<string, boolean>; scopes: { scope: string }[] };
    expect(input.connectors).toEqual({ "conn-gh": true, [server]: true });
    expect(input.scopes.map((g) => g.scope)).toEqual(["memory:write"]);
  });

  test("Conectores: an agent that uses no app yet gets every one at once too", async () => {
    const api = createFakeApi(seedState());
    await giveAdaApps(api, "none");
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(8);
    expect(agentAppRow("Slack")).toBeNull();
    expect(screen().getAllByRole("button", { name: "Adicionar app" })).toHaveLength(1);
    const all = screen().getByRole("button", { name: "Mudar todos" });
    await act(async () => fireEvent.pointerDown(all, { button: 0, ctrlKey: false }));
    await settle(2);
    await click(screen().getByRole("menuitem", { name: "Ler" }));
    for (const name of ["GitHub", "Slack", "Linear", "Notion"])
      expect(agentAppRow(name)?.querySelector(".ac-setrow__value")?.textContent).toBe("Ler");
    expect(saveBar()?.textContent).toContain("4 alterações");
  });

  test("Conectores: two accounts of one service are two rows, each by its name and with its own level", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const connect = async () => {
      const res = await api.customConnectors.connect(ORG_ID, {
        serverUrl: "https://oauth.zapier.example/mcp",
        label: "Zapier",
        returnTo: "/",
      });
      if (res.status !== "connected") throw new Error("expected connected");
      await api.customConnectors.saveTools(ORG_ID, res.server.id, {
        label: res.server.label,
        tools: res.server.tools.map((x) => ({
          name: x.name,
          access: x.sensitive ? "approval" : "read",
          label: x.name,
        })),
      });
      return res.server.id;
    };
    const first = await connect();
    const second = await connect();
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: { [first]: true },
      scopes: [{ connectionId: second, scope: `custom:${second}:read` }],
      tools: { allow: [], deny: [] },
    });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(8);
    const level = (name: string) => agentAppRow(name)?.querySelector(".ac-setrow__value")?.textContent;
    expect([level("Zapier"), level("Zapier 2")]).toEqual(["Ler e escrever", "Ler"]);
  });

  test("⌘S saves; an invalid budget blocks it and says why", async () => {
    const { state } = await go("?tab=settings&sec=budget");
    const budget = screen().getByRole("textbox", { name: /^Orçamento mensal/ });
    await type(budget, "0");
    expect(saveBar()?.textContent).toContain("Use um valor maior que zero.");
    await act(async () => fireEvent.keyDown(document, { key: "s", metaKey: true }));
    await settle(4);
    expect(updates(state)).toEqual([]);
    await type(budget, "");
    await act(async () => fireEvent.keyDown(document, { key: "s", ctrlKey: true }));
    await settle(6);
    expect(updates(state)).toEqual([{ monthlyBudgetUsd: null }]);
  });

  test("leaving with unsaved changes asks first", async () => {
    const { router } = await go("?tab=instructions");
    await type(screen().getByRole("textbox", { name: "Instruções" }), "Outra coisa.");
    await act(async () => {
      router.history.push(`/org/${ORG_ID}/notifications`);
    });
    await settle(4);
    const ask = screen().getByRole("dialog", { name: "Sair sem salvar?" });
    expect(ask.textContent).toContain("Há 1 alteração não salva da Ada.");
    await click(within(ask).getByRole("button", { name: "Continuar editando" }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/${ADA_ID}`);
    expect(screen().getByRole("textbox", { name: "Instruções" })).toBeTruthy();
    await act(async () => {
      router.history.push(`/org/${ORG_ID}/notifications`);
    });
    await settle(4);
    await click(
      within(screen().getByRole("dialog", { name: "Sair sem salvar?" })).getByRole("button", {
        name: "Descartar e sair",
      }),
    );
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/notifications`);
  });
});

describe("the right hand's Memory tab (Q22)", () => {
  test("its learning switch and Forget all, and its memories as Only you and Everyone in #eng", async () => {
    const state = withRightHand(seedState());
    const base = state.memories[0];
    if (!base) throw new Error("no memory");
    state.memories.push(
      {
        ...base,
        id: "lodi-1",
        agentId: LODI_ID,
        kind: "fact",
        text: "A máquina do Walter é a kestrel.",
        source: "Anotado pelo agente · 12 out",
        origin: { by: "agent", name: null, channel: null, at: base.updatedAt },
        onlyYou: true,
        learned: true,
        pinned: false,
      },
      {
        ...base,
        id: "lodi-2",
        agentId: LODI_ID,
        kind: "fact",
        text: "O staging fica em staging.example.com.",
        onlyYou: false,
        learned: true,
        pinned: false,
        channelId: ENG_ID,
        origin: { by: "agent", name: null, channel: "eng", at: base.updatedAt },
      },
    );
    await renderApp(`/org/${ORG_ID}/agents/${LODI_ID}?tab=memory`, { api: createFakeApi(state) });
    await settle(8);
    const card = screen().getByRole("region", { name: "Como aprende" });
    const mine = within(card).getByRole("switch", { name: "Aprende com as suas conversas" });
    expect(mine.getAttribute("aria-checked")).toBe("true");
    expect(screen().getByRole("list", { name: "Só você" }).textContent).toContain("kestrel");
    expect(screen().getByRole("list", { name: "Todo mundo em #eng" }).textContent).toContain("staging");

    await click(mine);
    expect(state.calls.find((c) => c.method === "orgs.setTeamWeek")?.args[1]).toEqual({ learnOff: true });

    await click(within(card).getByRole("button", { name: "Esquecer" }));
    const dialog = screen().getByRole("dialog", { name: "Esquecer o que aprendeu com você?" });
    await click(within(dialog).getByRole("button", { name: "Esquecer tudo" }));
    expect(state.calls.some((c) => c.method === "memory.forgetRightHandLearned")).toBe(true);
  });
});

describe("agent page: memory and proposals", () => {
  /** Nobody decides a proposal any more (ADR 0219): none of the old decision's calls. */
  const decided = (state: ReturnType<typeof seedState>) =>
    state.calls.filter((c) => ["proposals.accept", "proposals.refuse", "proposals.ask"].includes(c.method));
  /** No Accept, Refuse or Edit on a card. */
  const noDecision = (card: HTMLElement) => {
    for (const name of [/^Aceitar/, /^Recusar/, /^Editar antes/])
      expect(within(card).queryByRole("button", { name })).toBeNull();
  };

  test("a change its review is weighing says so, with why and the change, and nothing to decide", async () => {
    const { state } = await go("?tab=memory");
    const card = screen().getByRole("article", { name: "Atualizar as instruções da Ada" });
    expect(card.querySelector(".agp-mem__state")?.textContent).toBe("A Ada está avaliando");
    expect(card.textContent).toContain("Por quê: O João corrigiu a Ada três vezes pelo mesmo motivo.");
    expect(card.querySelectorAll(".ac-diff__line--add").length).toBeGreaterThan(0);
    noDecision(card);
    expect(decided(state)).toEqual([]);
  });

  test("a skill it asked to change shows there too while its review weighs it", async () => {
    const state = seedState();
    const prop = state.proposals.find((p) => p.id === "prop-1");
    if (!prop) throw new Error("no proposal");
    prop.target = { type: "skill", agentId: prop.agentId, skillId: "sk-1", name: "relatorios" };
    await go("?tab=memory", state);
    const card = screen().getByRole("article", { name: "Corrigir a skill relatorios" });
    expect(card.textContent).toContain("está avaliando");
    noDecision(card);
  });

  test("a reason the server wrote reads in the person's language on the agent's page too", async () => {
    const state = seedState();
    const prop = state.proposals.find((p) => p.id === "prop-1");
    if (prop) Object.assign(prop, { why: "", whyCode: "seen" });
    await go("?tab=memory", state);
    const card = screen().getByRole("article", { name: "Atualizar as instruções da Ada" });
    expect(card.textContent).toContain("O agente notou isso mais de uma vez.");
  });

  test("once its review applied it, it leaves the list and counts among the improvements; left out, it doesn't", async () => {
    const stat = () =>
      [...document.querySelectorAll(".agp-memstat")]
        .find((p) => p.textContent?.includes("Melhorias"))
        ?.querySelector("b")?.textContent;
    const state = seedState();
    const prop = state.proposals.find((p) => p.id === "prop-1");
    if (!prop) throw new Error("no prop-1");
    Object.assign(prop, { status: "accepted", reviewed: true, decidedByAgent: { agentId: ADA_ID, name: "Ada" } });
    await go("?tab=memory", state);
    expect(screen().queryByRole("article", { name: "Atualizar as instruções da Ada" })).toBeNull();
    expect(stat()).toBe("1");
    cleanup();
    Object.assign(prop, { status: "refused" });
    await go("?tab=memory", state);
    expect(screen().queryByRole("article", { name: "Atualizar as instruções da Ada" })).toBeNull();
    expect(stat()).toBe("0");
  });

  test("one column, and under its cards one link to how memory works", async () => {
    await go("?tab=memory");
    const link = screen().getByRole("link", { name: "Como a memória funciona" });
    expect(link.getAttribute("href")).toBe("https://agentes.chat/pt/docs/memory");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.closest(".agp-cols")?.querySelectorAll(".agp-col")).toHaveLength(1);
    expect(link.closest(".page__note")?.textContent).toBe("Como a memória funciona");
    const card = screen().getByRole("article", { name: "Atualizar as instruções da Ada" });
    expect(card.closest(".agp-cols")).toBe(link.closest(".agp-cols"));
  });

  test("Caderno: the page every conversation of it reads, edited in place, and what it noted in my DM", async () => {
    const state = seedState();
    const page = (content: string, fromOutside = false) => ({
      content,
      fromOutside,
      updatedAt: NOW.toISOString(),
      by: { kind: "agent" as const },
    });
    state.notebooks = {
      [ADA_ID]: {
        shared: page("**Agora:** a migração do faturamento, passo 2 de 4.", true),
        mine: page("Prefere respostas curtas."),
      },
    };
    await go("?tab=memory", state);
    const card = screen().getByRole("region", { name: "Caderno" });
    expect(card.querySelector("strong")?.textContent).toBe("Agora:");
    expect(card.textContent).toContain("Escrito depois de ler conteúdo de fora");
    expect(card.textContent).toContain("Escrito pela Ada");
    expect(within(card).getByRole("heading", { name: "Da sua DM, só você vê" })).toBeTruthy();
    expect(card.textContent).toContain("Prefere respostas curtas.");
    await click(within(card).getAllByRole("button", { name: "Editar" })[0] as HTMLElement);
    const area = within(card).getByRole("textbox", { name: "Caderno" });
    await type(area, "Agora: o relatório do trimestre.");
    await click(within(card).getByRole("button", { name: "Salvar" }));
    expect(state.notebooks?.[ADA_ID]?.shared?.content).toBe("Agora: o relatório do trimestre.");
    expect(card.textContent).toContain("Editado por Ana");
    expect(card.textContent).not.toContain("Escrito depois de ler conteúdo de fora");
  });

  test("Caderno: a page nobody signed has no empty line under it", async () => {
    const state = seedState();
    const unsigned = { content: "Agora: o relatório do trimestre.", fromOutside: false, updatedAt: null, by: null };
    state.notebooks = { [ADA_ID]: { shared: unsigned, mine: { ...unsigned, content: "" } } };
    await go("?tab=memory", state);
    const card = screen().getByRole("region", { name: "Caderno" });
    expect(card.textContent).toContain("Agora: o relatório do trimestre.");
    expect(card.querySelector(".agp-mem__meta")).toBeNull();
  });

  test("no Caderno card when there is nothing it may show", async () => {
    const state = seedState();
    state.notebooks = {
      [ADA_ID]: { shared: null, mine: { content: "", fromOutside: false, updatedAt: null, by: null } },
    };
    await go("?tab=memory", state);
    expect(screen().queryByRole("region", { name: "Caderno" })).toBeNull();
  });

  test("what it knows: kinds and search", async () => {
    await go("?tab=memory");
    const kinds = screen().getByRole("radiogroup", { name: "Tipo" });
    expect(
      within(kinds)
        .getAllByRole("radio")
        // The count is a quiet number after the label: no text space between them.
        .map((r) => r.textContent?.replace(/(\D)(\d+)$/, "$1 $2")),
    ).toEqual(["Fatos e decisões 4", "Lições 2", "Aprendizados", "Arquivados 1"]);
    await type(screen().getByRole("searchbox", { name: "Buscar" }), "zzz-nada");
    expect(document.body.textContent).toContain("Nada encontrado com “zzz-nada”.");
  });

  test("what it learned: its own saves with where and how sure, and Esquecer archives one", async () => {
    const state = seedState();
    const mine = state.memories.find((m) => m.agentId === ADA_ID && !m.archived);
    if (!mine) throw new Error("no memory");
    Object.assign(mine, {
      learned: true,
      howTo: true,
      lowTrust: false,
      verified: false,
      text: "GET the models with the key.",
    });
    await go("?tab=memory", state);
    await click(
      within(screen().getByRole("radiogroup", { name: "Tipo" })).getByRole("radio", { name: /Aprendizados/ }),
    );
    const row = screen().getByText("GET the models with the key.").closest("li") as HTMLElement;
    expect(row.textContent).toContain("Como fazer");
    // Not verified is the lack of a chip; nobody is asked to confirm it (ADR 0219).
    expect(row.querySelector(".ac-chip")).toBeNull();
    expect(within(row).queryByRole("button", { name: "Confirmar" })).toBeNull();
    await click(within(row).getByRole("button", { name: "Esquecer" }));
    expect(state.memories.find((m) => m.id === mine.id)?.archived).toBe(true);
  });

  test("the skills it made are on its Skills tab, with the rest it knows: one line there", async () => {
    const made: LearnedSkill = {
      id: "sk-made",
      name: "relatorio-semanal",
      description: "Monta o relatório da semana",
      version: 1,
      source: "manual",
      sourceUrl: null,
      defaultForNewAgents: false,
      metadata: {},
      origin: "agent",
      ownerAgentId: ADA_ID,
      locked: false,
      useCount: 2,
      lastUsedAt: null,
      body: "# Relatório",
      archived: false,
      canChange: true,
      canRevert: false,
      createdAt: "2026-11-01T12:00:00.000Z",
      updatedAt: "2026-11-01T12:00:00.000Z",
    };
    const open = async (state: ReturnType<typeof seedState>) => {
      const api = createFakeApi(state);
      api.skills.learned = async () => [made];
      await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=memory`, { api });
      await settle(8);
      await click(
        within(screen().getByRole("radiogroup", { name: "Tipo" })).getByRole("radio", { name: /Aprendizados/ }),
      );
    };
    await open(seedState());
    expect(screen().getByText(/criou fica na aba Skills/)).toBeTruthy();
    expect(screen().getByRole("link", { name: "Ver skills" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/agents/${ADA_ID}?tab=skills`,
    );
    expect(screen().queryByRole("link", { name: "Dar a outros agentes" })).toBeNull();
  });

  test("its own how-tos sit under how it works: the plain summary first, the technical text folded", async () => {
    const state = seedState();
    const mine = state.memories.find((m) => m.agentId === ADA_ID && !m.archived);
    if (!mine) throw new Error("no memory");
    Object.assign(mine, {
      learned: true,
      howTo: true,
      playbook: true,
      summary: "Como gravar senhas no Supabase sem expô-las",
      text: "supabase secrets set KEY=… then read Deno.env.get in supabase/functions/_shared/env.ts",
    });
    await go("?tab=memory", state);
    await click(
      within(screen().getByRole("radiogroup", { name: "Tipo" })).getByRole("radio", { name: /Aprendizados/ }),
    );
    const list = screen().getByRole("list", { name: "Como a Ada trabalha" });
    // Its heading is the kit's list heading, the note behind the ⓘ beside it, not a sentence under it.
    const group = list.parentElement as HTMLElement;
    expect(group.querySelector(":scope > .ac-grouphead > h3 > .ac-hintline > :first-child")?.textContent).toBe(
      "Como a Ada trabalha",
    );
    expect(hintText(group, "Como a Ada trabalha")).toStartWith("Jeitos de trabalhar que guardou para si.");
    expect(group.querySelector(":scope > p")).toBeNull();
    const row = within(list).getByText("Como gravar senhas no Supabase sem expô-las").closest("li") as HTMLElement;
    const details = row.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("Detalhes técnicos");
    expect(details.textContent).toContain("supabase/functions/_shared/env.ts");
  });
});

describe("agent page: activity", () => {
  const extra = (over: Partial<Run>): Run => ({
    id: "run-x",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: "m-1",
    trigger: "mention",
    status: "done",
    error: null,
    what: "",
    turns: 1,
    inputTokens: 100,
    outputTokens: 10,
    createdAt: new Date().toISOString(),
    finishedAt: null,
    ...over,
  });

  test("Desempenho: the last 7 days against its usual, the measure far off it in words", async () => {
    await go("?tab=activity", seedState());
    const card = await screen().findByRole("region", { name: "Desempenho" });
    expect(card.textContent).toContain("23 execuções concluídas nos últimos 7 dias");
    // That line says the period: no "Últimos 7 dias" over it too.
    expect(card.textContent).not.toContain("Últimos 7 dias");
    const off = within(card).getByText("Pedidos para refazer").closest("li");
    // Each value at its row's end, one column of values: the row is not a face line (whose first child keeps its size).
    expect(off?.classList.contains("ac-faceline")).toBe(false);
    expect(off?.textContent).toContain("O normal é 1 por semana. Muito fora do normal");
    expect(off?.querySelector(".agp-li__tail")?.getAttribute("data-tone")).toBe("warn");
    expect(within(card).getByText("Tempo de uma execução típica").closest("li")?.textContent).toContain("2 min");
  });

  test("what started a run reads as words: no list or bold marks", async () => {
    const state = seedState();
    state.runs.push(extra({ id: "run-md", what: "- **Verificado:** o login\n- **Mudou:** nada" }));
    await go("?tab=activity", state);
    const runs = screen().getByRole("region", { name: "Execuções" });
    expect(runs.textContent).toContain("Verificado: o login");
    expect(runs.textContent).not.toContain("**");
    expect(runs.textContent).not.toContain("- Verificado");
  });

  test("by day, with tokens; filters for failures and waiting; search", async () => {
    const state = seedState();
    state.runs.push(
      extra({ id: "run-f", what: "roda a suíte de checkout", status: "failed", errorCode: "run.budget_exceeded" }),
      extra({
        id: "run-k",
        what: "resume o canal",
        status: "failed",
        errorCode: "run.missing_credential",
        errorParams: { provider: "Claude" },
      }),
      extra({ id: "run-w", what: "faz o merge do PR #42", status: "waiting_approval" }),
    );
    await go("?tab=activity", state);
    const runs = screen().getByRole("region", { name: "Execuções" });
    expect(runs.textContent).toContain("@ada o login está devolvendo 401");
    // New input, cached and output tokens per run (the 1.240 of the run, split), behind its ⓘ.
    expect(runs.textContent).not.toContain("entrada ·");
    expect(runs.textContent).toContain(
      "1.140 tokens novos de entrada, 0 relidos do cache (mais baratos), 100 de saída",
    );
    expect(within(runs).getByRole("region", { name: "Hoje" })).toBeTruthy();
    // Each day under the kit's list heading, the days 24 apart, as Auditoria's.
    expect(runs.querySelector(".ac-groups > section > .ac-grouphead")?.textContent).toBe("Hoje");
    const filters = within(runs).getByRole("radiogroup", { name: "Filtrar execuções" });
    await click(within(filters).getByRole("radio", { name: /^Falhas/ }));
    expect(runs.textContent).toContain("roda a suíte de checkout");
    expect(runs.textContent).toContain("O orçamento do mês acabou.");
    expect(runs.textContent).toContain("Falta uma chave Claude no workspace.");
    expect(runs.textContent).not.toContain("faz o merge");
    await click(within(filters).getByRole("radio", { name: /^Esperando/ }));
    expect(runs.textContent).toContain("faz o merge do PR #42");
    expect(runs.textContent).not.toContain("roda a suíte");
    await click(within(filters).getByRole("radio", { name: "Todas" }));
    await type(within(runs).getByRole("searchbox", { name: "Buscar execuções" }), "PR #39");
    expect(runs.textContent).toContain("Mostrando 1 de 1.");
    // Admins see what the month cost.
    expect(document.body.textContent).toContain("US$\u00a012,30");
  });
});

describe("agent page: Run code on a computer brain (ADR 0252 addendum)", () => {
  const LOCKED =
    "Desligado: pensa no computador, mas age só pelas ferramentas do agentes.chat, sem terminal nem arquivos.";
  const runCodeRow = () =>
    screen().getByRole("radiogroup", { name: "Nível em Rodar código" }).closest("li") as HTMLElement;
  /** The agent page with "Rodar código" in its tree, off. */
  const open = async (state = seedState()) => {
    const api = createFakeApi(state);
    const get = api.access.get;
    api.access.get = async (...args) => {
      const tree = await get(...args);
      const run = { name: "run_code", label: "Rodar código", description: "", connectionId: null };
      return {
        ...tree,
        builtins: [
          ...tree.builtins,
          {
            scope: "sandbox:run",
            label: "Rodar código",
            state: "off",
            tools: [{ ...run, scope: "sandbox:run", state: "off" }],
          },
        ],
      } as typeof tree;
    };
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(8);
    await openAgentApp("Ferramentas nativas");
  };

  test("an agent that thinks with a coding CLI says what turning Run code off does; a model agent doesn't", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.brain = { kind: "claude_code", model: "Sonnet" };
    await open(state);
    // The full explanation belongs below the level control, where it can use the whole row.
    expect(runCodeRow().querySelector(".ac-mediarow__body")?.textContent).toContain(LOCKED);
    cleanup();

    await open();
    expect(runCodeRow().textContent).not.toContain(LOCKED);
  });
});

describe("the secrets on its computer", () => {
  test("Remover asks first: a secret taken off can't be put back", async () => {
    const state = seedState();
    state.agentSecrets = {
      [ADA_ID]: [
        {
          name: "STAGING_KEY",
          label: "Chave de homologação",
          target: { kind: "env" },
          machineId: "machine_1",
          deliveredByUserId: "u-walter",
          deliveredAt: "2026-10-23T12:00:00.000Z",
        },
      ],
    };
    await go("?tab=settings&sec=computer", state);
    const removed = () => state.calls.filter((c) => c.method === "secrets.remove");
    await click(screen().getByRole("button", { name: "Remover Chave de homologação" }));
    const asked = screen().getByRole("dialog", { name: "Remover Chave de homologação?" });
    expect(removed()).toHaveLength(0);
    await click(within(asked).getByRole("button", { name: "Remover" }));
    expect(removed().map((c) => c.args)).toEqual([[ORG_ID, ADA_ID, "STAGING_KEY", "machine_1"]]);
  });
});

describe("agent page rules", () => {
  const saved: Saved = {
    name: "Ada",
    handle: "ada",
    role: "Dev",
    look: { color: "sky", eyes: "round", accessory: "none" },
    instructions: "a\nb",
    model: "m",
    owner: "u1",
    audience: { mode: "everyone", userIds: [] },
    editors: { mode: "owner", userIds: [], roleIds: [] },
    levels: { "connector:gh": "none", "area:skills": "read" },
    budget: null,
    channels: ["c1"],
  };

  test("only real differences count; undo removes one", () => {
    expect(changedKeys(saved, { name: "Ada", budget: "" })).toEqual([]);
    const edits = { name: "Ada L", levels: { "connector:gh": "write" as const, "area:skills": "read" as const } };
    // A new name moves the @ too (`handleAfterRename`).
    expect(changedKeys(saved, edits).map((c) => c.key)).toEqual(["name", "handle", "levels:connector:gh"]);
    expect(changedKeys(saved, revertKey(edits, "levels:connector:gh")).map((c) => c.key)).toEqual(["name", "handle"]);
    expect(changedKeys(saved, { budget: "40" }).map((c) => c.key)).toEqual(["budget"]);
    // "Who can edit": whom it names counts; the second choice with nobody picked names nobody, as the first.
    const someone = { editors: { mode: "people" as const, userIds: ["u2"], roleIds: [] } };
    expect(changedKeys(saved, someone).map((c) => c.key)).toEqual(["editors"]);
    expect(changedKeys(saved, revertKey(someone, "editors"))).toEqual([]);
    expect(changedKeys(saved, { editors: { mode: "people", userIds: [], roleIds: [] } })).toEqual([]);
    // Nothing saved to compare with (the page still loading it): no change.
    expect(changedKeys({ ...saved, editors: undefined }, someone)).toEqual([]);
    expect(changedKeys(saved, { audience: { mode: "people", userIds: [] } }).map((c) => c.key)).toEqual(["audience"]);
  });

  test("channels: the PUT keeps DMs, private channels and auto-reply", () => {
    const current = [
      { id: "c1", autoReply: false },
      { id: "dm", autoReply: true },
    ];
    expect(channelsAfter(current, ["c1"], ["c2"])).toEqual([{ channelId: "dm", autoReply: true }, { channelId: "c2" }]);
    expect(channelsAfter(current, ["c1"], ["c1", "c2"])).toEqual([
      { channelId: "c1", autoReply: false },
      { channelId: "dm", autoReply: true },
      { channelId: "c2" },
    ]);
  });

  test("routine runs, filters, line counts and the URL", () => {
    const r = { what: "@ada Resuma a semana do #eng" };
    expect(isRoutineRun(r, ["Resuma a semana do #eng"], "ada")).toBe(true);
    expect(isRoutineRun(r, [""], "ada")).toBe(false);
    // A run in a conversation the viewer isn't in has no text; the server's flag still marks it.
    expect(isRoutineRun({ what: "", routine: true }, [], "ada")).toBe(true);
    const run = { status: "failed", what: "x" } as Run;
    expect(runMatches(run, "failed", "", { where: "#eng", routine: false })).toBe(true);
    expect(runMatches(run, "routines", "", { where: "#eng", routine: false })).toBe(false);
    const asking = { ...run, status: "waiting_input" };
    expect(runMatches(asking, "waiting", "", { where: "#eng", routine: false })).toBe(true);
    expect(runMatches({ ...asking, paused: true }, "waiting", "", { where: "#eng", routine: false })).toBe(false);
    expect(runMatches(run, "all", "eng", { where: "#eng", routine: false })).toBe(true);
    expect(lineChanges("a\nb", "a\nc\nb")).toEqual({ changed: 0, added: 1, removed: 0 });
    // An edited line is one changed line, not one added and one removed.
    expect(lineChanges("Be brief.", "Be brief and kind.")).toEqual({ changed: 1, added: 0, removed: 0 });
    expect(lineChanges("a\nb", "x\ny\nz")).toEqual({ changed: 2, added: 1, removed: 0 });
    expect(lineChanges("a\nb\nc", "x")).toEqual({ changed: 1, added: 0, removed: 2 });
    expect(agentSearch({ tab: "memory", sec: "nope" })).toEqual({ tab: "memory", sec: undefined });
    // The old "Modelo e chave" anchor lands on "Quem pensa".
    expect(agentSearch({ tab: "settings", sec: "model" })).toEqual({ tab: "settings", sec: "brain" });
  });
});
