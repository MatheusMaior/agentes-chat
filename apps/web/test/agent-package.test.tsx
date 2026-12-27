import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { PackageCard, PluginInstall, PluginInstallInput } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { setNavigateAway } from "@/lib/navigate";
import {
  bundle,
  heygenOn,
  installedStudio,
  installedVideo,
  largerStudio,
  longNames,
  packageStory,
  studioApps,
  studioVideo,
} from "../stories/chat/agent-package";
import { openMenu, toastAction, whoCheck } from "./catalog";
import { createFakeApi, LODI_ID, meWithRole, ORG_ID, seedDm, seedState, withRightHand } from "./fake-api";
import { pick } from "./new-agent-flow";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  setNavigateAway(() => {});
  sessionStorage.clear();
});
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};

test("the Lodi package shows its avatars, reviews everything with a box and an edit, and installs as chosen", async () => {
  const state = withRightHand(seedState({ agents: [] }));
  const channelId = seedDm(state, { type: "agent", id: LODI_ID }, { ago: 10, body: "Oi" });
  const card: PackageCard = {
    kind: "agent_package",
    forUserId: "u-walter",
    state: "pending",
    sourceMessageId: "m1",
    fileId: "f1",
    version: 1,
    digest: "c".repeat(64),
    name: "Estúdio Maré",
    description: "Vídeos de verão",
    agents: [
      {
        name: "Luma",
        handle: "luma",
        role: "Direção criativa",
        appearance: { color: "violet", eyes: "happy" },
        skills: ["ritmo"],
      },
      {
        name: "Cadu",
        handle: "cadu",
        role: "Edição de vídeo",
        appearance: { color: "teal", eyes: "wide" },
        skills: ["ritmo"],
      },
    ],
    totals: { skills: 1, pages: 1, columns: 2, tasks: 1, routines: 1, scripts: 0 },
    schedules: [
      { name: "Revisão semanal", time: "09:00", weekdays: ["MO"], timezone: "America/Sao_Paulo", agent: "luma" },
    ],
  };
  state.messages.push({
    channelId,
    threadId: null,
    id: "m2",
    author: { type: "agent", id: LODI_ID },
    body: ".agentes",
    agentRunId: null,
    mentionedAgentIds: [],
    meta: { actionCard: card },
    createdAt: new Date().toISOString(),
  });
  const api = createFakeApi(state);
  const decisions: unknown[] = [];
  api.agentPackages = {
    review: async () => ({
      agents: card.agents.map((agent, i) => ({
        ...agent,
        instructions: i ? "Revise as legendas." : "Siga o guia e peça o corte ao @cadu.",
      })),
      wiki: [{ title: "Manual", folder: "Produção", body: "<b>conteúdo</b>" }],
      skills: [{ name: "ritmo", description: "O tempo de cada corte.", body: "Compare as cenas.", files: [] }],
      board: {
        name: "Vídeos",
        columns: [
          { name: "Pautas", stage: "todo" },
          { name: "Montagem", stage: "in_progress" },
        ],
        tasks: [{ title: "Reel de verão", description: "", column: "Montagem", agent: "cadu" }],
      },
      routines: [
        {
          name: "Revisão semanal",
          agent: "luma",
          prompt: "Resuma a semana.",
          time: "09:00",
          timezone: "America/Sao_Paulo",
          weekdays: ["MO"],
        },
      ],
    }),
    decide: async (...args) => {
      decisions.push(args);
      return { channelId, card: { ...card, state: "installed" } };
    },
  };
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
  await settle(10);
  const group = () => within(screen().getByRole("group", { name: "Pacote de agentes" }));
  expect(group().getByText("Luma")).toBeTruthy();
  expect(group().getByText("Cadu")).toBeTruthy();
  // Totals describe the whole package. They belong below its contents, away from the selected portrait.
  expect(group().queryByRole("term")).toBeNull();
  const install = group().getByRole("button", { name: "Instalar pacote" });
  expect(install.matches(".ac-btn--primary")).toBe(true);
  expect(group().getByRole("button", { name: "Mais opções" })).toBeTruthy();
  const portrait = (name: string) => group().getByRole("button", { name });
  expect(portrait("Luma").getAttribute("aria-pressed")).toBe("true");
  await click(portrait("Cadu"));
  expect(portrait("Cadu").getAttribute("aria-pressed")).toBe("true");
  expect(group().queryByRole("definition")).toBeNull();
  expect(group().getByText("ritmo")).toBeTruthy();
  expect(group().getByText("Edição de vídeo")).toBeTruthy();
  await click(portrait("Anteriores"));
  expect(group().getByText("Direção criativa")).toBeTruthy();
  expect(decisions).toHaveLength(0);
  // Its routines' schedules are not on the card: they come with the routines once installed.
  expect(group().queryByText(/09:00/)).toBeNull();
  await click(group().getByRole("button", { name: "Conferir conteúdo" }));
  const dialog = screen().getByRole("dialog", { name: "Estúdio Maré" });
  const review = within(dialog);
  expect(review.getByText("Desmarque o que não quiser e edite os agentes antes de instalar.")).toBeTruthy();
  // A part per kind, each with how many, and every item in.
  expect(review.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "Agentes2",
    "Skills1",
    "Wiki1",
    "Quadro",
    "Tarefas1",
    "Rotinas1",
  ]);
  expect(review.getAllByRole("checkbox").every((box) => box.getAttribute("aria-checked") === "true")).toBe(true);
  // A page's words open in place as words, never as markup.
  expect(review.queryByText("<b>conteúdo</b>")).toBeNull();
  await click(review.getByRole("button", { name: "Ver o texto de Manual" }));
  expect(review.getByText("<b>conteúdo</b>")).toBeTruthy();
  // Testing Library reads a no-break space as a space: the day and its time stay together all the same.
  expect(review.getByText("@luma · seg. 09:00 · horário de Brasília").textContent).toContain("seg.\u00a009:00");
  await click(review.getByRole("checkbox", { name: "Incluir Manual" }));
  // Cadu renamed where he stands: his @ follows his name, in his task's line and in Luma's instructions too.
  await click(review.getAllByRole("button", { name: "Editar" })[1] as HTMLElement);
  await act(async () => fireEvent.change(review.getByLabelText("Nome"), { target: { value: "Beto" } }));
  await settle(2);
  expect(review.getByText("Montagem · @beto")).toBeTruthy();
  await click(review.getByRole("button", { name: "Ver o texto de Luma" }));
  expect(review.getByText("Siga o guia e peça o corte ao @beto.")).toBeTruthy();
  // With Luma out, Beto is the last one in: his line says why his box can't be unchecked.
  const luma = review.getByRole("checkbox", { name: "Incluir Luma" });
  await click(luma);
  const items = () => [...document.querySelectorAll(".agent-package__item")].map((item) => item.textContent ?? "");
  expect(items().filter((item) => item.includes("Um pacote precisa de ao menos um agente"))).toEqual([
    expect.stringContaining("Beto"),
  ]);
  await click(luma);
  expect(items().join()).not.toContain("ao menos um agente");
  expect(decisions).toHaveLength(0);
  await click(review.getByRole("button", { name: "Fechar" }));
  // The card shows the package as chosen, and its button installs it so.
  expect(group().getByRole("button", { name: "Beto" })).toBeTruthy();
  await click(group().getByRole("button", { name: "Instalar pacote" }));
  expect(decisions).toEqual([
    [ORG_ID, "m2", "install", card.digest, { edits: { cadu: { name: "Beto", handle: "beto" } }, pages: [0] }],
  ]);
  expect(document.body.textContent).toContain("Estúdio Maré instalado");
});

const show = async (
  card: PackageCard,
  { installs = [], member = false }: { installs?: PluginInstall[]; member?: boolean } = {},
) => {
  const story = packageStory(card, installs);
  const state = story.state(seedState());
  // A member who talks to agents, and neither manages them nor the workspace's connectors.
  if (member) meWithRole(state, ["talk_to_agents", "dm_agents"]);
  const api = createFakeApi(state);
  story.prepare(api);
  // What the card decides, as it asks the server.
  const decided: unknown[][] = [];
  const packages = api.agentPackages;
  if (packages) {
    const decide = packages.decide;
    packages.decide = (...args) => {
      decided.push(structuredClone(args));
      return decide(...args);
    };
  }
  // What the card asks the server to install, as it asks.
  const installed: PluginInstallInput[] = [];
  const plugins = api.plugins;
  if (plugins) {
    const install = plugins.install;
    plugins.install = (orgId, input) => {
      installed.push(structuredClone(input));
      return install(orgId, input);
    };
  }
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
  await settle(12);
  return {
    api,
    installed,
    decided,
    calls: () => state.calls.filter((call) => call.method === "customConnectors.connect"),
  };
};

test("a package's agents answer only the sender, until they pick everyone on the card or in the review", async () => {
  const { decided } = await show(bundle);
  const card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  const who = card.getByRole("combobox", { name: "Quem pode falar" });
  expect(who.textContent).toBe("Só você, por enquanto");
  await click(card.getByRole("button", { name: "Conferir conteúdo" }));
  const review = within(screen().getByRole("dialog", { name: "Video studio" }));
  await pick(review.getByRole("combobox", { name: "Quem pode falar" }), "Todos do workspace");
  expect(who.textContent).toBe("Todos do workspace");
  await click(review.getByRole("button", { name: "Instalar pacote" }));
  expect(decided[0]?.at(-1)).toEqual({
    audience: { mode: "everyone", userIds: [], roleIds: [], consultable: false },
  });
});

test("an agent left out fades on the card, takes its routine, leaves its task to no one, and the last one stays", async () => {
  const { decided } = await show(bundle);
  const card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  await click(card.getByRole("button", { name: "Conferir conteúdo" }));
  const review = within(screen().getByRole("dialog", { name: "Video studio" }));
  await click(review.getByRole("checkbox", { name: "Incluir Luma" }));
  expect(card.getByRole("button", { name: "Luma" }).closest("[data-off]")).toBeTruthy();
  expect(card.getByRole("button", { name: "Cadu" }).closest("[data-off]")).toBeNull();
  // A package installs at least one agent: Cadu's box can't go.
  expect(review.getByRole("checkbox", { name: "Incluir Cadu" }).hasAttribute("disabled")).toBe(true);
  expect(review.getByRole("checkbox", { name: "Incluir Weekly review" }).hasAttribute("disabled")).toBe(true);
  expect(review.getByText("Só vem com Luma")).toBeTruthy();
  expect(review.getByText("Script · Sem responsável")).toBeTruthy();
  // Without the board its tasks stay out too.
  await click(review.getByRole("checkbox", { name: "Incluir Studio projects" }));
  expect(review.getAllByText("Vem com o quadro")).toHaveLength(2);
  expect(review.getByRole("checkbox", { name: "Incluir Summer reel" }).getAttribute("aria-checked")).toBe("false");
  await click(review.getByRole("button", { name: "Instalar pacote" }));
  expect(decided).toEqual([[ORG_ID, "m-card", "install", bundle.digest, { skip: ["luma"], noBoard: true }]]);
  expect(screen().queryByRole("dialog", { name: "Video studio" })).toBeNull();
});

test("a larger package keeps the position with the arrows as the selected agent changes", async () => {
  await show(largerStudio);
  const card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  const previous = card.getByRole("button", { name: "Anteriores" });
  expect(previous.nextElementSibling?.textContent).toBe("1 / 5");
  expect(card.getByText("pacing")).toBeTruthy();
  await click(previous);
  expect(previous.nextElementSibling?.textContent).toBe("5 / 5");
  expect(card.getByText("Copywriting")).toBeTruthy();
  expect(card.queryByText("pacing")).toBeNull();
  expect(card.queryByRole("term")).toBeNull();
  await openMenu("Mais opções", screen().getByRole("group", { name: "Pacote de agentes" }));
  await click(screen().getByRole("menuitem", { name: "Agora não" }));
  expect(screen().getByText(/Pacote descartado/)).toBeTruthy();
  expect(screen().queryByRole("button", { name: "Instalar pacote" })).toBeNull();
});

test("names as long as a role stay whole on their cards, each a press that picks its agent", async () => {
  // The screen the geometry check lays out at 1280, 390 and 320: a name broken inside itself there is a `midword`.
  await show(longNames);
  const card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  for (const name of ["Screenwriter", "Researcher", "Customer Success Lead"])
    expect(card.getByRole("button", { name }).textContent).toBe(name);
  await click(card.getByRole("button", { name: "Customer Success Lead" }));
  expect(card.getByRole("button", { name: "Customer Success Lead" }).getAttribute("aria-pressed")).toBe("true");
  expect(card.getByText("Onboarding")).toBeTruthy();
});

test("a broken archive offers the guide without offering installation or sign-in", async () => {
  const { calls } = await show({ ...studioApps, state: "invalid", agents: [], problem: "manifest" });
  const card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  const link = card.getByRole("link", { name: "Como criar um arquivo .agentes" });
  expect(link.getAttribute("href")).toBe("https://agentes.chat/pt/docs/agent-packages");
  expect(link.getAttribute("rel")).toContain("noreferrer");
  expect(card.queryByRole("button", { name: /Instalar|Conectar/ })).toBeNull();
  expect(calls()).toHaveLength(0);
});

test("the preview names each MCP, purpose and agent but exposes no sign-in before approval", async () => {
  const { calls } = await show(studioApps);
  const card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  expect(card.getByText("Read briefs and storyboards.")).toBeTruthy();
  // The app's address is no help in deciding: not on the card.
  expect(card.queryByText("https://studio.example.com/mcp")).toBeNull();
  expect(card.getByText("@luma · @cadu")).toBeTruthy();
  expect(card.queryByRole("button", { name: /Conectar/ })).toBeNull();
  expect(calls()).toHaveLength(0);
});

test("the personal sign-in starts only from the confirmation dialog and grants the named agents", async () => {
  const { api, calls } = await show(installedStudio);
  expect(calls()).toHaveLength(0);
  await click(screen().getByRole("button", { name: "Conectar · Notion" }));
  const dialog = within(screen().getByRole("dialog", { name: "Conectar Notion" }));
  expect(dialog.getByText(/leitura e escrita para @luma/)).toBeTruthy();
  expect(dialog.queryByText(/@cadu/)).toBeNull();
  expect(calls()).toHaveLength(0);
  await click(dialog.getByRole("button", { name: "Conectar" }));
  expect(calls()[0]?.args[1]).toMatchObject({
    serverUrl: "https://mcp.notion.com/mcp",
    personal: true,
    initialAgentIds: ["a-luma"],
  });
  const field = dialog.getByLabelText("Chave de API");
  expect(field.getAttribute("type")).toBe("password");
  await act(async () => fireEvent.change(field, { target: { value: "example-credential" } }));
  await click(dialog.getByRole("button", { name: "Conectar" }));
  expect(calls()).toHaveLength(2);
  expect(JSON.stringify(calls())).not.toContain("example-credential");
  expect((await api.customConnectors.list(ORG_ID)).find((s) => s.label === "Notion")?.agentIds).toEqual(["a-luma"]);
  expect(screen().getByRole("button", { name: "Conectado · Notion" })).toBeTruthy();
  expect(screen().getByText("1 de 2")).toBeTruthy();
  await click(screen().getByRole("button", { name: "Conectar · studio.example.com" }));
  const custom = within(screen().getByRole("dialog", { name: "Conectar studio.example.com" }));
  expect(custom.getByText(/leitura e escrita para @luma · @cadu/)).toBeTruthy();
  expect(custom.getByText("https://studio.example.com/mcp")).toBeTruthy();
  await click(custom.getByRole("button", { name: "Fechar" }));
  // The receipt stays mounted behind the account dialogs. It must follow revocations without a page reload.
  await click(screen().getByRole("button", { name: "Conectado · Notion" }));
  await click(screen().getByRole("button", { name: "Escolher agentes" }));
  expect(whoCheck("a-luma").getAttribute("aria-checked")).toBe("true");
  await click(whoCheck("a-luma"));
  expect(screen().getByText("0 de 2")).toBeTruthy();
  expect(screen().getByText("Revisar acesso")).toBeTruthy();
  await click(whoCheck("a-luma"));
  expect(screen().getByText("1 de 2")).toBeTruthy();
  expect(calls()).toHaveLength(2);
});

test("retrying a package sign-in through the computer still asks for just the named agents", async () => {
  const { api } = await show(installedStudio);
  const asked: unknown[] = [];
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  api.customConnectors.connect = async (_orgId, input) => {
    asked.push(input);
    return { status: "oauth", authorizeUrl: "https://auth.example.com/authorize" };
  };
  await click(screen().getByRole("button", { name: "Conectar · Notion" }));
  const connect = () => within(screen().getByRole("dialog")).getByRole("button", { name: "Conectar" });
  await click(connect());
  expect(left).toHaveLength(1);
  cleanup();
  await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  await toastAction("Conectar pelo computador");
  await settle(4);
  expect(asked).toHaveLength(1);
  expect(screen().getByRole("dialog").textContent).toContain("leitura e escrita para @luma");
  await click(connect());
  const access = { serverUrl: "https://mcp.notion.com/mcp", personal: true, initialAgentIds: ["a-luma"] };
  expect(asked).toMatchObject([access, { ...access, viaComputer: true }]);
});

test("someone else reading a shared receipt cannot authorize apps for its sender", async () => {
  const { calls } = await show({ ...installedStudio, forUserId: "u-joao" });
  expect(screen().queryByRole("button", { name: "Conectar · Notion" })).toBeNull();
  expect(calls()).toHaveLength(0);
});

test("a plugin the package asks for shows its agent and why, and its sender installs it from the card once the package is in", async () => {
  // Before it is in: what it asks and for whom, nothing to press, nothing sent.
  const before = await show(studioVideo);
  let card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  const row = card
    .getByText("Record the weekly video with Luma's avatar.")
    .closest(".agent-package__app") as HTMLElement;
  expect(row.querySelector(".ac-mediarow__head")?.textContent).toBe("HeyGen@luma");
  expect(card.queryByRole("button", { name: /HeyGen/ })).toBeNull();
  expect(card.queryByText("Instalar um plugin liga Rodar código no agente.")).toBeNull();
  expect(before.installed).toHaveLength(0);
  cleanup();

  // In: Install, what it also does, then the plugin's own flow, sent with the card it came from.
  const after = await show(installedVideo);
  card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  expect(card.getByText("0 de 1")).toBeTruthy();
  expect(card.getByText("Instalar um plugin liga Rodar código no agente.")).toBeTruthy();
  await click(card.getByRole("button", { name: "Instalar · HeyGen · @luma" }));
  expect(after.installed).toEqual([{ plugin: "heygen", agentId: "a-luma", fromPackage: "m-card" }]);
  const flow = screen().getByRole("dialog", { name: "HeyGen na Luma" });
  expect(within(flow).getByRole("img", { name: "Código para digitar no HeyGen: WXYZ2345" })).toBeTruthy();
  await click(within(flow).getByRole("button", { name: "Fechar" }));
  // Under way: the card picks it up where it is.
  expect(card.getByRole("button", { name: "Continuar · HeyGen · @luma" })).toBeTruthy();
  cleanup();

  // Someone else's receipt, as with its apps: the sender's to install, so nothing of it here.
  const shared = await show({ ...installedVideo, forUserId: "u-joao" });
  expect(screen().queryByText("Record the weekly video with Luma's avatar.")).toBeNull();
  expect(screen().queryByRole("button", { name: /HeyGen/ })).toBeNull();
  expect(shared.installed).toHaveLength(0);
});

test("a package's plugin says who installs it to a sender who may not, starts again when it stopped, and shows it done", async () => {
  await show(installedVideo, { member: true });
  let card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  expect(card.getByText("Um admin instala")).toBeTruthy();
  expect(card.queryByRole("button", { name: /HeyGen/ })).toBeNull();
  expect(card.queryByText("Instalar um plugin liga Rodar código no agente.")).toBeNull();
  cleanup();

  const failed = await show(installedVideo, {
    installs: [heygenOn("a-luma", { status: "failed", step: "program", error: "program_failed", detail: {} })],
  });
  card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  await click(card.getByRole("button", { name: "Tentar de novo · HeyGen · @luma" }));
  expect(failed.installed).toEqual([{ plugin: "heygen", agentId: "a-luma", fromPackage: "m-card" }]);
  cleanup();

  await show(installedVideo, {
    installs: [heygenOn("a-luma", { status: "ready", step: null, account: "luma@example.com", detail: {} })],
  });
  card = within(screen().getByRole("group", { name: "Pacote de agentes" }));
  expect(card.getByText("1 de 1")).toBeTruthy();
  expect(card.queryByText("Instalar um plugin liga Rodar código no agente.")).toBeNull();
  await click(card.getByRole("button", { name: "Conectado · HeyGen · @luma" }));
  expect(screen().getByRole("dialog", { name: "HeyGen conectado" })).toBeTruthy();
});
