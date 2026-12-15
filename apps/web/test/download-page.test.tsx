import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { createFakeApi, fakeMachinesOf, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** `/download` signed out, with the newest build on the fake server for every system. */
async function open(path: string) {
  const api = createFakeApi(seedState({ me: null }));
  fakeMachinesOf.get(api)?.setRelease({
    version: "1.8.0",
    url: "/api/desktop/download/1.8.0/agentes_1.8.0_universal.dmg",
    sha256: "0".repeat(64),
    publishedAt: "2026-11-01T12:00:00.000Z",
    size: 98_765_432,
  });
  await renderApp(path, { api });
  await settle(6);
}

test("why the computer asks to confirm is said for the system picked, and not at all for Linux", async () => {
  await open("/download?system=mac");
  expect(screen().getByRole("heading", { name: "Por que o sistema pede uma confirmação?" })).toBeTruthy();
  expect(document.body.textContent).toContain("A versão para Mac ainda não é notarizada pela Apple");
  expect(document.body.textContent).not.toContain("Microsoft");
  cleanup();
  await open("/download?system=windows");
  expect(document.body.textContent).toContain("O instalador do Windows ainda não tem o certificado da Microsoft");
  expect(document.body.textContent).not.toContain("notarizada");
  cleanup();
  await open("/download?system=linux");
  expect(screen().queryByRole("heading", { name: "Por que o sistema pede uma confirmação?" })).toBeNull();
});

test("a direct download link asks for the selected system and architecture on the first request", async () => {
  const state = seedState({ me: null });
  await renderApp("/download?system=linux&arch=arm64", { api: createFakeApi(state) });
  await settle(6);
  expect(state.calls.find((call) => call.method === "machines.desktopLatest")?.args).toEqual(["linux", "aarch64"]);
});

test("no build for the system picked: the hero says so, and no install steps for a file that isn't there", async () => {
  const api = createFakeApi(seedState({ me: null }));
  fakeMachinesOf.get(api)?.setRelease(null);
  await renderApp("/download?system=linux", { api });
  await settle(6);
  expect(document.querySelector(".dlp__get-note")?.textContent).toContain("Ainda não há versão para Linux");
  expect(screen().queryByRole("heading", { name: /^Instalar no Linux/ })).toBeNull();
  expect(screen().getByRole("radiogroup", { name: "Sistema" })).toBeTruthy();
  expect(document.querySelector(".ist")).toBeNull();
});
