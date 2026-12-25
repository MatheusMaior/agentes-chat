import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ptBR } from "@agenteschat/i18n/pt-BR";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { acmeDevices, acmeState } from "./fixtures/devices";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const asked = (title: string) => within(screen().getByRole("dialog", { name: title }));

test("the voice key: Remove asks first, Cancel keeps it", async () => {
  const state = seedState({ speechKey: { provider: "openai", hint: "9z9z", state: "ok", envProviders: [] } });
  await renderApp(`/org/${ORG_ID}/settings/voice`, { api: createFakeApi(state) });
  await settle(6);
  const removed = () => state.calls.filter((c) => c.method === "system.removeSpeechKey").length;
  const remove = () => click(screen().getByRole("button", { name: ptBR.settings.remove }));
  const { key } = ptBR.voiceSetup.remove;
  await remove();
  await click(asked(key).getByRole("button", { name: "Cancelar" }));
  expect(removed()).toBe(0);
  await remove();
  await click(asked(key).getByRole("button", { name: ptBR.settings.remove }));
  expect(removed()).toBe(1);
  expect(screen().queryByRole("dialog", { name: key })).toBeNull();
});

test("the agents' proxy: Remove asks first", async () => {
  const api = createFakeApi(acmeState());
  api.devices.list = async () => acmeDevices();
  const removed: unknown[] = [];
  const saved = { label: "socks5://proxy.example.com:1080", hasAuth: true };
  api.agentProxies = {
    list: async () => ({ workspace: removed.length ? null : saved, computers: {} }),
    remove: async (_, machineId) => void removed.push(machineId),
  } as Partial<NonNullable<typeof api.agentProxies>> as NonNullable<typeof api.agentProxies>;
  await renderApp(`/org/${ORG_ID}/settings/devices`, { api });
  await settle(8);
  await click(
    within(screen().getByRole("region", { name: ptBR.agentProxy.title })).getByRole("button", { name: "Remover" }),
  );
  expect(removed).toEqual([]);
  await click(asked(ptBR.agentProxy.removeAsk.title).getByRole("button", { name: "Remover" }));
  expect(removed).toEqual([null]);
  expect(screen().queryByRole("dialog", { name: ptBR.agentProxy.removeAsk.title })).toBeNull();
});
