import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createI18n } from "@/i18n";
import { setNavigateAway } from "@/lib/navigate";
import { showNoticesIn } from "@/lib/return-notices";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const ACCOUNT = `/org/${ORG_ID}/settings/account`;
const card = () => screen().getByRole("region", { name: "Formas de entrar" });
const toasts = () => [...document.querySelectorAll(".ac-toast")].map((el) => el.textContent ?? "");

test("Sua conta › Formas de entrar: GitHub links through the server's app, Google through its own sign-in", async () => {
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  const state = seedState();
  state.signIns = [
    { id: "google", linked: false, login: null, link: "social" },
    { id: "github", linked: false, login: null, link: "app" },
  ];
  const { auth, calls } = createFakeAuth();
  await renderApp(ACCOUNT, { api: createFakeApi(state), auth });
  await settle(6);
  expect(card().textContent).toContain("Não vinculada");
  await click(within(card()).getByRole("button", { name: "Vincular GitHub" }));
  await settle(4);
  expect(state.calls.find((c) => c.method === "githubApp.startLink")?.args).toEqual([ACCOUNT, false]);
  expect(left).toEqual(["https://chat.example.com/api/app/github-app/link/start?state=l"]);
  await click(within(card()).getByRole("button", { name: "Vincular Google" }));
  await settle(2);
  expect(calls.find((c) => c.method === "linkSocial")?.args).toEqual([
    "google",
    `${ACCOUNT}?signin_link=linked`,
    `${ACCOUNT}?signin_link_error=social`,
  ]);
});

test("linked: as whom, and Unlink; the last way in is refused in words, with the way out", async () => {
  const state = seedState();
  state.signIns = [{ id: "github", linked: true, login: "ana-gh", link: "app" }];
  state.signInRefusal = new ApiError(409, "sign_in.last", "This is the only way this account signs in");
  await renderApp(ACCOUNT, { api: createFakeApi(state) });
  await settle(6);
  expect(card().textContent).toContain("Vinculada como @ana-gh");
  await click(within(card()).getByRole("button", { name: "Desvincular GitHub" }));
  await settle(4);
  expect(toasts().join(" ")).toContain("Esta é sua única forma de entrar. Adicione uma senha ou vincule outra antes.");
  state.signInRefusal = undefined;
  await click(within(card()).getByRole("button", { name: "Desvincular GitHub" }));
  await settle(4);
  expect(toasts().join(" ")).toContain("GitHub desvinculado.");
  expect(card().textContent).toContain("Não vinculada");
});

test("nothing to link on this server: no card", async () => {
  await renderApp(ACCOUNT, { api: createFakeApi(seedState()) });
  await settle(6);
  expect(screen().queryByRole("region", { name: "Formas de entrar" })).toBeNull();
});

test("back from linking: the toast says why it didn't, and the address loses what it said", () => {
  const said: string[] = [];
  const url = new URL(`https://chat.example.com${ACCOUNT}?signin_link_error=social&error=email_does_not_match`);
  showNoticesIn(createI18n("pt-BR").t, (text: string) => said.push(text), url);
  expect(url.search).toBe("");
  expect(said).toEqual(["Essa conta usa outro e-mail. Vincule uma com o endereço desta conta."]);
});

test("“This wasn't me” from the GitHub email: only its button unlinks, signed out, then the way on is to sign in", async () => {
  const state = seedState({ me: null });
  await renderApp("/email-undo?kind=github&token=tok-gh", { api: createFakeApi(state) });
  expect(screen().getByRole("heading", { name: "Desvincular a conta do GitHub?" })).toBeTruthy();
  expect(state.calls.filter((c) => c.method === "githubApp.undoLink")).toEqual([]);
  await click(screen().getByRole("button", { name: /Desvincular/ }));
  await settle();
  expect(state.calls.filter((c) => c.method === "githubApp.undoLink").map((c) => c.args)).toEqual([["tok-gh"]]);
  expect(screen().getByRole("heading", { name: "@ana-gh desvinculada." })).toBeTruthy();
  expect(document.body.textContent).toContain("Todas as sessões foram encerradas");
  expect(screen().getByRole("link", { name: "Entrar" })).toBeTruthy();
});

test("the same from the Google email: its own words, in the person's own way on", async () => {
  const state = seedState({ me: null });
  await renderApp("/email-undo?kind=google&token=tok-g", { api: createFakeApi(state) });
  expect(screen().getByRole("heading", { name: "Desvincular a conta do Google?" })).toBeTruthy();
  await click(screen().getByRole("button", { name: /Desvincular/ }));
  await settle();
  expect(state.calls.filter((c) => c.method === "githubApp.undoLink").map((c) => c.args)).toEqual([["tok-g"]]);
  expect(document.body.textContent).toContain("no Google Meet. Todas as sessões foram encerradas");
});
