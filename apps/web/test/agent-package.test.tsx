import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { PackageCard } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { setNavigateAway } from "@/lib/navigate";
import { installedStudio, largerStudio, packageStory, studioApps } from "../stories/chat/agent-package";
import { toastAction, whoCheck } from "./catalog";
import { createFakeApi, LODI_ID, ORG_ID, seedDm, seedState, withRightHand } from "./fake-api";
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

test("the Lodi package shows its avatars, reviews the contents as plain text, and installs with one click", async () => {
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
      agents: card.agents.map((agent) => ({ ...agent, instructions: "Siga o guia." })),
      wiki: [{ title: "Manual", folder: "Produção", body: "<b>conteúdo</b>" }],
      skills: [],
      routines: [],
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
  expect(install.matches(".ac-btn--primary.ac-btn--block")).toBe(true);
  expect(group().getByRole("button", { name: "Descartar" })).toBeTruthy();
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
  const review = within(screen().getByRole("dialog", { name: "Estúdio Maré" }));
  const lastSection = review.getByText("<b>conteúdo</b>");
  const terms = review.getAllByRole("term");
  expect(terms.map((row) => row.textContent)).toEqual(["Skills", "Wiki", "Colunas", "Tarefas", "Rotinas"]);
  expect(review.getAllByRole("definition").map((row) => row.textContent)).toEqual(["1", "1", "2", "1", "1"]);
  expect(lastSection.compareDocumentPosition(terms[0] as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(review.getByRole("link", { name: "Como criar um arquivo .agentes" }).getAttribute("href")).toBe(
    "https://agentes.chat/pt/docs/agent-packages#skill",
  );
  expect(decisions).toHaveLength(0);
  await click(review.getByRole("button", { name: "Fechar" }));
  await click(group().getByRole("button", { name: "Instalar pacote" }));
  expect(decisions).toEqual([[ORG_ID, "m2", "install", card.digest]]);
  expect(document.body.textContent).toContain("Estúdio Maré instalado");
});

const show = async (card: PackageCard) => {
  const story = packageStory(card);
  const state = story.state(seedState());
  const api = createFakeApi(state);
  story.prepare(api);
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
  await settle(12);
  return { api, calls: () => state.calls.filter((call) => call.method === "customConnectors.connect") };
};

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
  await click(card.getByRole("button", { name: "Descartar" }));
  expect(screen().getByText(/Pacote descartado/)).toBeTruthy();
  expect(screen().queryByRole("button", { name: "Instalar pacote" })).toBeNull();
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
