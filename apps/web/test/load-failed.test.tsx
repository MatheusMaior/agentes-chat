import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient } from "@agenteschat/client";
import { ptBR } from "@agenteschat/i18n/pt-BR";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { proceed, startAs } from "./new-agent-flow";
import { renderApp, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};
const retries = (root: HTMLElement = document.body) =>
  within(root).queryAllByRole("button", { name: ptBR.common.retry });

/** The read fails until `mend()`. */
function broken(pick: (api: ApiClient) => Record<string, unknown>, method: string) {
  const state = seedState();
  state.voiceCalls = fakeVoiceCalls();
  const api = createFakeApi(state);
  const at = pick(api);
  const real = at[method];
  at[method] = async () => {
    throw new Error("offline");
  };
  return {
    api,
    mend: () => {
      at[method] = real;
    },
  };
}
const group = (name: keyof ApiClient) => (api: ApiClient) => api[name] as unknown as Record<string, unknown>;

describe("a read that failed says so with Try again, never an empty or endless screen", () => {
  test.each([
    ["Invitations", "settings/invites", "joinRequests", "list", null],
    ["Members", "settings/members", "orgs", "people", null],
    ["Roles", "settings/roles", "orgs", "people", null],
    ["Apps", "settings/connectors", "connectors", "list", null],
    ["Storage", "settings/storage", "storage", "get", null],
    ["Skills", "skills", "skills", "list", ptBR.skills.emptyTitle],
    ["the wiki home's most read", "wiki", "wiki", "reads", ptBR.wiki.topReadsEmpty],
    ["an agent's voices", `agents/${ADA_ID}?tab=settings&sec=calls`, "calls", "voices", null],
  ] as const)("%s", async (_, path, name, method, empty) => {
    const { api, mend } = broken(group(name), method);
    await renderApp(`/org/${ORG_ID}/${path}`, { api });
    await settle(10);
    expect(retries()).toHaveLength(1);
    if (empty) expect(document.body.textContent).not.toContain(empty);
    mend();
    await click(retries()[0] as HTMLElement);
    expect(retries()).toHaveLength(0);
  });
});

test("the ended missions that couldn't be read never hide the active ones", async () => {
  const api = createFakeApi(seedState());
  fakeMachinesOf.get(api)?.pair({ name: "MacBook" });
  await api.missions.create(ORG_ID, { agentId: ADA_ID, goal: "Construir o app mobile", channelId: ENG_ID });
  const list = api.missions.list;
  api.missions.list = async (orgId, query) => {
    if (query?.status === "closed") throw new Error("offline");
    return list(orgId, query);
  };
  await renderApp(`/org/${ORG_ID}/threads?tab=missions`, { api });
  await settle(10);
  expect(within(document.body).getByRole("article", { name: /Construir o app mobile/ })).toBeTruthy();
  expect(retries()).toHaveLength(1);
});

test("the conversations a picture may go to, the direct ones unread: the channels stay, with Try again", async () => {
  const { api } = broken(group("dms"), "list");
  await renderApp(`/org/${ORG_ID}/settings/usage?tab=usage`, { api });
  await settle(6);
  await click(within(document.body).getAllByRole("button", { name: ptBR.usageShare.title })[0] as HTMLElement);
  await click(within(document.body).getByRole("button", { name: ptBR.usageShare.toChat }));
  const dialog = within(document.body).getByRole("dialog", { name: ptBR.usageShare.toChat });
  expect(within(dialog).getByRole("button", { name: /general/ })).toBeTruthy();
  expect(retries(dialog)).toHaveLength(1);
});

test("the apps for a new agent, the catalog unread: Try again, never that nothing was found", async () => {
  const { api, mend } = broken(group("connectors"), "catalog");
  await renderApp(`/org/${ORG_ID}/agents/new`, { api });
  await settle(6);
  await startAs("PM");
  await proceed(2);
  await click(within(document.body).getByRole("button", { name: ptBR.connectors.add }));
  const dialog = document.querySelector<HTMLElement>(".nac-pick") as HTMLElement;
  expect(dialog.textContent).not.toContain("Nada encontrado");
  mend();
  await click(retries(dialog)[0] as HTMLElement);
  expect(dialog.querySelectorAll(".nac-pick__row").length).toBeGreaterThan(0);
});
