import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { codeSession, withCodeSessions } from "./code-session-fixture";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function codeApi() {
  const state = seedState();
  state.codeWork = true;
  const api = createFakeApi(state);
  api.code.start = async () => ({ agents: [{ agentId: ADA_ID, repos: ["acme/shop", "acme/docs"], any: true }] });
  return api;
}

async function showCode(api = codeApi()) {
  const page = await renderApp(`/org/${ORG_ID}/code`, { api });
  await settle(10);
  return page;
}

test("with no sessions the original composer loads and the retirement hint links to the selected agent", async () => {
  const {
    services: { i18n },
  } = await showCode();
  expect(screen().getByText(i18n.t("codeSessions.list.empty"))).toBeTruthy();
  expect(screen().getByRole("textbox", { name: "O que fazer" })).toBeTruthy();
  expect(screen().getByText(i18n.t("coding.retiring"))).toBeTruthy();
  const chat = screen().getByRole("link", { name: i18n.t("coding.chat") });
  expect(chat.getAttribute("href")).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
  expect(screen().queryByRole("dialog")).toBeNull();
});

test("a session can still be started from Code during the transition", async () => {
  const api = codeApi();
  const session = codeSession({ channelId: ENG_ID, repo: "acme/shop" });
  withCodeSessions(api, [session]);
  const requests: unknown[] = [];
  api.code.create = async (orgId, input) => {
    requests.push({ orgId, ...input });
    return session;
  };
  const { router } = await showCode(api);
  const field = screen().getByRole("textbox", { name: "O que fazer" });
  const text = "Corrigir o total do carrinho";
  await act(async () => fireEvent.change(field, { target: { value: text } }));
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Começar" })));
  await settle(10);
  expect(requests).toEqual([{ orgId: ORG_ID, agentId: ADA_ID, repo: "acme/shop", text }]);
  expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/code/${session.id}`);
});

test("a person without a coding agent can still reach their open sessions", async () => {
  const api = codeApi();
  const session = codeSession({ title: "Corrigir pagamento" });
  api.code.start = async () => ({ agents: [] });
  api.code.list = async () => [session];
  const {
    services: { i18n },
  } = await showCode(api);
  expect(screen().getByText(i18n.t("codeSessions.home.noAgents"))).toBeTruthy();
  expect(screen().queryByRole("link", { name: i18n.t("coding.chat") })).toBeNull();
  expect(
    screen()
      .getByRole("link", { name: /Corrigir pagamento/ })
      .getAttribute("href"),
  ).toContain(`/code/${session.id}`);
});

test("loading projects shows progress and a failed request can be retried without losing the list", async () => {
  const api = codeApi();
  const start = api.code.start;
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof start>>>();
  api.code.start = () => pending.promise;
  api.code.list = async () => [codeSession({ title: "Ajustar frete" })];
  const {
    services: { i18n },
  } = await showCode(api);
  expect(screen().getByRole("status", { name: i18n.t("common.loading") })).toBeTruthy();
  expect(screen().queryByText(i18n.t("codeSessions.home.noAgents"))).toBeNull();
  await act(async () => pending.reject(new Error("offline")));
  await settle(5);
  expect(screen().getByRole("link", { name: /Ajustar frete/ })).toBeTruthy();
  api.code.start = start;
  await act(async () => fireEvent.click(screen().getByRole("button", { name: i18n.t("common.retry") })));
  await settle(5);
  expect(screen().getByRole("textbox", { name: "O que fazer" })).toBeTruthy();
});

test("Onde trabalhar: the agent's repositories and its computer's projects, a search, and a name not listed offered", async () => {
  const api = codeApi();
  api.code.list = async () => [codeSession({ repo: "rascunho", local: true })];
  await showCode(api);
  const options = () =>
    within(screen().getByRole("listbox", { name: "Onde trabalhar" }))
      .getAllByRole("option")
      .map((o) => [o.textContent, o.getAttribute("aria-selected")]);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Onde trabalhar: acme/shop" })));
  expect(options()).toEqual([
    ["acme/shop", "true"],
    ["acme/docs", "false"],
    ["rascunhono computador", "false"],
  ]);
  const search = screen().getByRole("searchbox", { name: "Busque ou digite owner/name" });
  await act(async () => fireEvent.change(search, { target: { value: "acme/api" } }));
  expect(options()).toEqual([["Usar acme/api", "false"]]);
  await act(async () => fireEvent.keyDown(search, { key: "Enter" }));
  expect(screen().queryByRole("listbox", { name: "Onde trabalhar" })).toBeNull();
  expect(screen().getByRole("button", { name: "Onde trabalhar: acme/api" })).toBeTruthy();
});
