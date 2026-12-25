import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { SecretRequest, SecretRequestItem, SecretRequestSaved } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

const item = (over: Partial<SecretRequestItem> & Pick<SecretRequestItem, "name" | "kind">): SecretRequestItem => ({
  label: null,
  site: null,
  username: null,
  purpose: "Para a API",
  help: null,
  state: null,
  ...over,
});

/** An agent's request for several logins and keys, in #eng, asked of `requestedForUserId`. */
async function withItems(
  requestedForUserId: string,
  saved: SecretRequestSaved[] = [],
  over: Partial<SecretRequest> = {},
) {
  const state = seedState();
  const secretRequest: SecretRequest = {
    id: "00000000-0000-4000-8000-0000000000e2",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: "msg-items",
    requestedForUserId,
    name: "ACME_LOGIN,HOSTCO_LOGIN,CLOUDY_APP_KEY,CLOUDY_APP_SECRET",
    label: "Acessos para mover os servidores",
    purpose: "Para mover os servidores",
    target: { kind: "env" },
    machineId: null,
    publicKey: "",
    status: "pending",
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    deliveredAt: null,
    removed: false,
    items: [
      // Already shared with Ada in the Vault: the card leaves it out.
      item({ name: "ACME_LOGIN", kind: "login", site: "https://acme.example", state: "shared" }),
      item({ name: "HOSTCO_LOGIN", kind: "login", label: "Painel da Hostco", site: "https://hostco.example" }),
      item({ name: "CLOUDY_APP_KEY", kind: "key", help: "https://cloudy.example/createApp" }),
      item({ name: "CLOUDY_APP_SECRET", kind: "key" }),
    ],
    ...over,
  };
  state.messages.push({
    id: "msg-items",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Ada pediu chaves",
    mentionedAgentIds: [],
    agentRunId: "r-items",
    meta: { secretRequestId: secretRequest.id, secretRequest },
    createdAt: new Date().toISOString(),
  });
  const api = createFakeApi(state);
  api.secrets.saved = async () => saved;
  // Sharing a saved one answers its item, as the server does.
  api.secrets.share = async (orgId, requestId, itemId) => {
    state.calls.push({ method: "secrets.share", args: [orgId, requestId, itemId] });
    const index = saved.find((s) => s.id === itemId)?.index ?? -1;
    const answered = secretRequest.items?.[index];
    if (answered) answered.state = "saved";
    return structuredClone(secretRequest);
  };
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(5);
  await act(async () => r.sockets.last().open());
  await settle(2);
  return { state, secretRequest };
}

const card = () => screen().getByRole("group", { name: "Pedido de segredo de Ada" });
// What it asks: its title line, then under it which step and where.
const heading = () =>
  [".rq__top-words", ".rq__heading"].map((part) => card().querySelector(part)?.textContent ?? "").join(" ");

describe("a request for several logins and keys", () => {
  test("one card walks through them: one a step, Back, Skip, each kept as it is saved", async () => {
    const { state, secretRequest } = await withItems("u-walter");
    // The one the Vault already shares is left out: three steps.
    expect(heading()).toContain("Painel da Hostco");
    expect(heading()).toContain("1 de 3");
    expect(heading()).toContain("hostco.example");
    expect(card().textContent).not.toContain("HOSTCO_LOGIN");
    expect(card().textContent).toContain("Fica no seu Cofre, só para Ada.");
    await type(within(card()).getByLabelText("E-mail ou usuário"), "walter@hostco.example");
    const password = within(card()).getByLabelText("Painel da Hostco") as HTMLInputElement;
    expect(password.type).toBe("password");
    await type(password, "hostco-Pa55-word");
    await click(within(card()).getByRole("button", { name: "Salvar" }));
    await settle(3);
    const saved = state.calls.find((c) => c.method === "secrets.answerItem");
    expect(saved?.args).toEqual([
      ORG_ID,
      secretRequest.id,
      1,
      { value: "hostco-Pa55-word", username: "walter@hostco.example" },
    ]);

    // The next one, with where to get it.
    expect(heading()).toContain("Cloudy app key");
    expect(heading()).toContain("2 de 3");
    const help = within(card()).getByRole("link", { name: "Como conseguir em cloudy.example" }) as HTMLAnchorElement;
    expect(help.href).toBe("https://cloudy.example/createApp");
    expect(help.target).toBe("_blank");
    // Back shows the saved one as saved, with no field; Next returns.
    await click(within(card()).getByRole("button", { name: "Voltar" }));
    expect(heading()).toContain("1 de 3");
    expect(card().textContent).toContain("Salvo no seu Cofre.");
    expect(within(card()).queryByLabelText("Painel da Hostco")).toBeNull();
    await click(within(card()).getByRole("button", { name: "Próximo" }));
    expect(heading()).toContain("2 de 3");

    await click(within(card()).getByRole("button", { name: "Pular" }));
    await settle(3);
    expect(state.calls.filter((c) => c.method === "secrets.answerItem").at(-1)?.args).toEqual([
      ORG_ID,
      secretRequest.id,
      2,
      { skip: true },
    ]);
    expect(heading()).toContain("3 de 3");
    await type(within(card()).getByLabelText("Cloudy app secret"), "cloudy-secret-0123456789");
    await click(within(card()).getByRole("button", { name: "Salvar" }));
    await settle(3);

    // The last answer closes it: how many the Vault kept, and no value anywhere.
    const done = card();
    expect(done.classList.contains("rq--ended")).toBe(true);
    expect(done.querySelector(".rq__result-line")?.textContent).toContain("2 de 3 salvos no seu Cofre para Ada");
    // No request actions remain (the name over the bubble is the row's, as any message's).
    expect(
      within(done)
        .queryAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([]);
    expect(done.textContent).not.toContain("cloudy-secret-0123456789");
    expect(done.textContent).not.toContain("hostco-Pa55-word");
  });

  test("what the person keeps in the Vault for a step is offered first: one press shares it and moves on", async () => {
    const { state, secretRequest } = await withItems("u-walter", [
      { id: "v-hostco", title: "hostco.example", username: "walter@hostco.example", index: 1 },
    ]);
    expect(card().textContent).toContain("Já está no Cofre. Compartilhar com Ada:");
    expect(within(card()).queryByLabelText("Painel da Hostco")).toBeNull();
    expect(within(card()).queryByRole("button", { name: "Salvar" })).toBeNull();
    await click(within(card()).getByRole("button", { name: "Digitar outro acesso" }));
    expect(within(card()).getByLabelText("Painel da Hostco")).not.toBeNull();
    await click(within(card()).getByRole("button", { name: /walter@hostco\.example/ }));
    await settle(3);
    expect(state.calls.find((c) => c.method === "secrets.share")?.args).toEqual([ORG_ID, secretRequest.id, "v-hostco"]);
    expect(state.calls.some((c) => c.method === "secrets.answerItem")).toBe(false);
    // The next step has nothing saved: its field, and no offer.
    expect(heading()).toContain("2 de 3");
    expect(card().textContent).not.toContain("Já está no Cofre");
  });

  test("out of time: Ask again, until a newer request takes its place", async () => {
    await withItems("u-walter", [], { status: "expired" });
    expect(within(card()).getByRole("button", { name: "Pedir de novo" })).not.toBeNull();
    cleanup();
    await withItems("u-walter", [], { status: "expired", supersededBy: "00000000-0000-4000-8000-0000000000e3" });
    expect(within(card()).queryByRole("button", { name: "Pedir de novo" })).toBeNull();
  });

  test("someone else sees who was asked, and no field", async () => {
    await withItems("u-joao");
    expect(card().textContent).toContain("Esperando João");
    expect(within(card()).queryByRole("textbox")).toBeNull();
    expect(card().querySelector("input")).toBeNull();
  });
});
