import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type WikiGitConflictDetail, type WikiGitSync } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, meWithRole, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());
const click = async (element: Element) => {
  await act(async () => fireEvent.click(element));
  await settle(4);
};
const enter = async (element: HTMLElement) => {
  element.focus();
  await act(async () => {
    fireEvent.keyDown(element, { key: "Enter" });
    fireEvent.keyUp(element, { key: "Enter" });
  });
  await settle(4);
};
const dialog = () => within(screen().getByRole("dialog"));
const menuItem = (name: string) => within(screen().getByRole("menu")).getByRole("menuitem", { name });
const header = () => within(document.querySelector(".ac-pagehead") as HTMLElement);
const open = async () => {
  await enter(header().getByRole("button", { name: "Mais opções" }));
  await click(menuItem("Sincronização com Git"));
  await settle(5);
};
const account = {
  login: "acme",
  host: "github",
  type: "Organization",
  repositories: ["handbook", "engineering"].map((name) => ({
    name,
    owner: "acme",
    fullName: `acme/${name}`,
    private: true,
    updatedAt: null,
  })),
};
const configured: WikiGitSync = {
  id: "sync",
  connectionId: "conn-gh",
  host: "github",
  repoPath: "acme/handbook",
  branch: "main",
  directory: "wiki",
  intervalMinutes: 5,
  enabled: true,
  running: false,
  lastError: null,
  lastCommit: "abcdef123",
  lastSyncedAt: "2026-10-14T13:41:00Z",
  pendingCount: 0,
  pending: [],
  conflicts: [],
};
const conflict: WikiGitConflictDetail = {
  id: "conflict",
  pageId: "guide",
  path: "guide.md",
  kind: "content",
  at: "2026-10-14T13:43:00Z",
  revision: "b".repeat(64),
  wikiBody: "From the wiki",
  gitBody: "From Git",
  baseBody: "Base",
};
async function setup(sync: WikiGitSync | null = null, admin = true, withGitServer = false, appAlone = false) {
  const state = seedState({
    gitSync: sync,
    gitConflict: conflict,
    githubRepos: { connected: true, truncated: false, accounts: [account] },
  });
  const github = state.connections.find((c) => c.connector === "github");
  if (appAlone && github) github.authType = "github_app";
  if (withGitServer) {
    state.connections.push({
      id: "conn-git",
      connector: "git",
      label: "Git",
      accountLabel: "acme",
      serverUrl: "https://git.example.com",
      authType: "api_key",
      revokedAt: null,
      createdAt: "2026-10-01T00:00:00Z",
      tokenExpiresAt: null,
    });
  }
  if (!admin) meWithRole(state, ["edit_wiki"]);
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/wiki`, { api });
  await settle(6);
  return { state, api, calls: (method: string) => state.calls.filter((row) => row.method === `wiki.${method}`) };
}

test("an existing wiki remains disconnected until a manager chooses a repository and explicitly syncs", async () => {
  const { calls } = await setup();
  expect(calls("configureGitSync")).toHaveLength(0);
  expect(calls("runGitSync")).toHaveLength(0);
  await open();
  const connect = dialog().getByRole("button", { name: "Conectar e sincronizar" });
  expect(connect.hasAttribute("disabled")).toBe(true);
  await click(dialog().getByRole("combobox", { name: "Repositório" }));
  expect(screen().getAllByRole("option")).toHaveLength(2);
  const search = screen().getByRole("combobox", { name: "Buscar repositório" });
  await act(async () => fireEvent.change(search, { target: { value: "hand" } }));
  expect(screen().getAllByRole("option")).toHaveLength(1);
  await click(screen().getByRole("option", { name: "acme/handbook" }));
  await click(connect);
  expect(calls("configureGitSync")[0]?.args).toEqual([
    ORG_ID,
    {
      connectionId: "conn-gh",
      repoPath: "acme/handbook",
      branch: "main",
      directory: "wiki",
      intervalMinutes: 5,
      enabled: true,
    },
  ]);
  expect(calls("runGitSync")).toHaveLength(1);
  expect(dialog().getByRole("button", { name: "Sincronizar agora" })).toBeTruthy();
  expect(dialog().queryByRole("combobox")).toBeNull();
  expect(dialog().queryByRole("button", { name: "Salvar" })).toBeNull();
}, 20_000);

test("GitHub through the app alone: the setup says why a repository is missing, for GitHub's account only", async () => {
  await setup(null, true, true, true);
  await open();
  const connect = () => dialog().queryByRole("button", { name: "Conectar uma conta do GitHub" });
  const selectAccount = async (name: string) => {
    await enter(dialog().getByRole("combobox", { name: "Conta Git" }));
    await click(screen().getByRole("option", { name }));
  };
  await selectAccount("GitHub · acme");
  expect(connect()).toBeTruthy();
  await selectAccount("Git · acme");
  expect(connect()).toBeNull();
}, 20_000);

test("switching Git hosts clears the previous repository and allows manual paths and manual-only sync", async () => {
  const { calls } = await setup(null, true, true);
  await open();
  const connect = () => dialog().getByRole("button", { name: "Conectar e sincronizar" });
  const selectAccount = async (name: string) => {
    await enter(dialog().getByRole("combobox", { name: "Conta Git" }));
    await click(screen().getByRole("option", { name }));
  };
  expect(dialog().getByRole("textbox", { name: "Repositório" }).hasAttribute("disabled")).toBe(true);
  await selectAccount("GitHub · acme");
  await click(dialog().getByRole("combobox", { name: "Repositório" }));
  await click(screen().getByRole("option", { name: "acme/handbook" }));
  expect(connect().hasAttribute("disabled")).toBe(false);
  await selectAccount("Git · acme");
  expect(connect().hasAttribute("disabled")).toBe(true);
  const path = dialog().getByRole("textbox", { name: "Repositório" }) as HTMLInputElement;
  expect(path.value).toBe("");
  await act(async () => fireEvent.change(path, { target: { value: "docs/team.git" } }));
  await enter(dialog().getByRole("combobox", { name: "Sincronização automática" }));
  await click(screen().getByRole("option", { name: "Somente manual" }));
  await click(connect());
  expect(calls("configureGitSync")[0]?.args[1]).toMatchObject({
    connectionId: "conn-git",
    repoPath: "docs/team.git",
    enabled: false,
  });
  expect(calls("runGitSync")).toHaveLength(1);
  expect(dialog().getByText("Automática pausada")).toBeTruthy();
}, 20_000);

test("the panel explains a scheduled push failure and clears the warning after a successful retry", async () => {
  const { calls } = await setup({ ...configured, lastError: "wiki.git_push_failed" });
  await open();
  expect(dialog().getByText(/O Git recusou o envio/)).toBeTruthy();
  await click(dialog().getByRole("button", { name: "Sincronizar agora" }));
  expect(calls("runGitSync")).toHaveLength(1);
  expect(dialog().queryByText(/O Git recusou o envio/)).toBeNull();
}, 20_000);

test("the connected panel keeps manual sync available while paused and confirms disconnect", async () => {
  const { calls } = await setup(configured);
  await open();
  expect(dialog().queryByText("Desconectar repositório")).toBeNull();
  await enter(dialog().getByRole("button", { name: "Mais opções" }));
  await click(menuItem("Pausar sincronização automática"));
  expect(dialog().getByText("Automática pausada")).toBeTruthy();
  await click(dialog().getByRole("button", { name: "Sincronizar agora" }));
  expect(calls("runGitSync")).toHaveLength(1);
  await enter(dialog().getByRole("button", { name: "Mais opções" }));
  await click(menuItem("Desconectar repositório"));
  expect(calls("removeGitSync")).toHaveLength(0);
  await click(dialog().getByRole("button", { name: "Cancelar" }));
  expect(calls("removeGitSync")).toHaveLength(0);
  await enter(dialog().getByRole("button", { name: "Mais opções" }));
  await click(menuItem("Desconectar repositório"));
  await click(dialog().getByRole("button", { name: "Desconectar repositório" }));
  expect(calls("removeGitSync")).toHaveLength(1);
  expect(dialog().getByRole("button", { name: "Conectar e sincronizar" })).toBeTruthy();
}, 20_000);

test("review loads a single conflict on demand and sends the reviewed revision with the edited Markdown", async () => {
  const { calls } = await setup({ ...configured, conflicts: [conflict] });
  await open();
  expect(calls("gitConflict")).toHaveLength(0);
  await click(dialog().getByRole("button", { name: "guide.md" }));
  expect(calls("gitConflict")).toHaveLength(1);
  expect(dialog().getByText("From the wiki")).toBeTruthy();
  expect(dialog().getByText("From Git")).toBeTruthy();
  await enter(dialog().getByRole("combobox", { name: "Como resolver" }));
  await click(screen().getByRole("option", { name: "Combinar e editar" }));
  const edit = dialog().getByRole("textbox", { name: "Texto final em Markdown" });
  await act(async () => fireEvent.change(edit, { target: { value: "Combined Markdown" } }));
  await click(dialog().getByRole("button", { name: "Cancelar" }));
  await click(dialog().getByRole("button", { name: "Continuar editando" }));
  expect((dialog().getByRole("textbox", { name: "Texto final em Markdown" }) as HTMLTextAreaElement).value).toBe(
    "Combined Markdown",
  );
  await click(dialog().getByRole("button", { name: "Resolver conflito" }));
  expect(calls("resolveGitConflict")[0]?.args).toEqual([
    ORG_ID,
    "conflict",
    { choice: "merge", body: "Combined Markdown", revision: conflict.revision },
  ]);
  expect(calls("runGitSync")).toHaveLength(1);
  expect(dialog().queryByText("guide.md")).toBeNull();
}, 20_000);

test("a newer deletion never inherits a decision to keep a repository edit", async () => {
  const { api, calls } = await setup({ ...configured, conflicts: [conflict] });
  await open();
  await click(dialog().getByRole("button", { name: "guide.md" }));
  await enter(dialog().getByRole("combobox", { name: "Como resolver" }));
  await click(screen().getByRole("option", { name: "Manter a versão do repositório" }));
  api.wiki.gitConflict = async () => ({ ...conflict, kind: "deleted", gitBody: "", revision: "d".repeat(64) });
  api.wiki.resolveGitConflict = async () => {
    throw new ApiError(409, "wiki.git_conflict_changed", "Review the latest version");
  };
  await click(dialog().getByRole("button", { name: "Resolver conflito" }));
  await settle(5);
  expect(dialog().getByText("Escolha uma versão")).toBeTruthy();
  expect(dialog().queryByRole("button", { name: "Mover página para a lixeira" })).toBeNull();
  expect(dialog().getByRole("button", { name: "Resolver conflito" }).hasAttribute("disabled")).toBe(true);
  expect(calls("runGitSync")).toHaveLength(0);
}, 20_000);

test("a wiki editor who cannot manage connectors sees no Git actions and makes no sync requests", async () => {
  const { calls } = await setup(configured, false);
  await enter(header().getByRole("button", { name: "Mais opções" }));
  expect(menuItem("Importar")).toBeTruthy();
  expect(screen().queryByRole("menuitem", { name: "Sincronização com Git" })).toBeNull();
  expect(calls("gitSync")).toHaveLength(0);
}, 20_000);
