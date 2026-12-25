import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { SecretBox, SecretRequest, SecretRequestSaved, SecretTarget } from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { secretAad } from "@agenteschat/client/lib/secret-box";
import { applyStyles, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
// The computer's side, from the server code: what the card seals must open there.
import { generateSecretKeyPair, openSecret } from "../../../packages/adapters/src/secret-box";
import { appCss } from "./app-css";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { afterSealing, renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

async function withRequest(
  requestedForUserId: string,
  publicKey: string,
  target: SecretTarget = { kind: "env" },
  name = "NPM_TOKEN",
  expiresAt = Date.now() + 15 * 60_000,
  extra: Partial<SecretRequest> = {},
  saved: SecretRequestSaved[] = [],
) {
  const state = seedState();
  const secretRequest = {
    id: "00000000-0000-4000-8000-0000000000e1",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: "msg-s",
    requestedForUserId,
    name,
    purpose: "publicar o pacote no npm",
    target,
    machineId: null,
    publicKey,
    status: "pending" as const,
    expiresAt: new Date(expiresAt).toISOString(),
    deliveredAt: null,
    removed: false,
    ...extra,
  };
  state.messages.push({
    id: "msg-s",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: `Pedido de segredo: ${name}`,
    mentionedAgentIds: [],
    agentRunId: "r-s",
    meta: { secretRequestId: secretRequest.id, secretRequest },
    createdAt: new Date().toISOString(),
  });
  const api = createFakeApi(state);
  api.secrets.saved = async () => saved;
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(5);
  await act(async () => r.sockets.last().open());
  await settle(2);
  return { state, secretRequest, api, r };
}

const KEY_LABEL = "Chave para o computador de Ada";

describe("secret requests (ADR 0027)", () => {
  test("the person asked types it; it leaves the browser sealed to the computer's key and opens there", async () => {
    const pair = await generateSecretKeyPair();
    const { state, secretRequest } = await withRequest("u-walter", pair.publicKey);
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    // The request card: the secret it names, with no mark before it (waiting for me needs no words: its buttons ask).
    expect(card.getAttribute("data-ask-kind")).toBe("secret");
    expect(card.querySelector(".rq__top .rq__mark")).toBeNull();
    expect(card.querySelector(".rq__chip")).toBeNull();
    expect(card.hasAttribute("data-ask-mine")).toBe(true);
    expect(card.textContent).toContain("publicar o pacote no npm");
    expect(card.textContent).not.toContain("NPM_TOKEN");
    expect(card.querySelector(".rq__top-words")?.textContent).toBe("Chave para o computador de Ada");
    // No note on where the value travels (ADR 0273).
    expect(card.textContent).not.toContain("Vai para o computador");
    const field = within(card).getByLabelText(KEY_LABEL) as HTMLInputElement;
    expect(field.type).toBe("password");
    await type(field, "npm_live_abc123");
    await click(within(card).getByRole("button", { name: "Enviar" }));
    await afterSealing(() =>
      expect(screen().getByRole("group", { name: "Pedido de segredo de Ada" }).classList.contains("rq--ended")).toBe(
        true,
      ),
    );

    const call = state.calls.find((c) => c.method === "secrets.deliver");
    expect(call?.args.slice(0, 2)).toEqual([ORG_ID, secretRequest.id]);
    const box = call?.args[2] as SecretBox;
    // What went to the server is a box, never the value.
    expect(JSON.stringify(call?.args)).not.toContain("npm_live_abc123");
    const aad = secretAad({ requestId: secretRequest.id, orgId: ORG_ID, name: "NPM_TOKEN", target: { kind: "env" } });
    expect(await openSecret(pair.privateKey, box, aad)).toBe("npm_live_abc123");

    // Once sent, the card folds to which secret and one line of how it ended, in the color of what went through
    // (ADR 0273, addendum of 2026-12-03; ADR 0277).
    const done = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    expect(done.classList.contains("rq--ended")).toBe(true);
    expect(done.querySelector(".rq__result")?.getAttribute("data-tone")).toBe("ok");
    expect(done.querySelector(".rq__result-mark")).toBeNull();
    expect(done.querySelector(".rq__top-words")?.textContent).toBe(KEY_LABEL);
    expect(done.querySelector(".rq__result-line")?.textContent).toContain("Entregue por você");
    // No request actions remain (the name over the bubble is the row's, as any message's).
    expect(
      within(done)
        .queryAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([]);
    expect(done.textContent).not.toContain("NPM_TOKEN");
    expect(within(done).queryByLabelText(KEY_LABEL)).toBeNull();
    expect(done.hasAttribute("data-ask-id")).toBe(false);
  });

  const PEM = "-----BEGIN FAKE KEY-----\nnot-a-real-key\n-----END FAKE KEY-----\n";
  const opened = async (
    asked: Awaited<ReturnType<typeof withRequest>>,
    privateKey: string,
    name: string,
    target: SecretTarget,
  ) => {
    const box = asked.state.calls.find((c) => c.method === "secrets.deliver")?.args[2] as SecretBox;
    return openSecret(privateKey, box, secretAad({ requestId: asked.secretRequest.id, orgId: ORG_ID, name, target }));
  };

  test("a file's value keeps its lines, hidden as it is typed", async () => {
    const pair = await generateSecretKeyPair();
    const target = { kind: "file" as const, path: "keys/deploy.pem" };
    const asked = await withRequest("u-walter", pair.publicKey, target, "DEPLOY_KEY");
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    const box = card.querySelector("textarea.ac-input--masked") as HTMLTextAreaElement;
    await type(box, PEM);
    await click(within(card).getByRole("button", { name: "Enviar" }));
    await afterSealing(() => expect(asked.state.calls.some((c) => c.method === "secrets.deliver")).toBe(true));
    expect(await opened(asked, pair.privateKey, "DEPLOY_KEY", target)).toBe(PEM);
    expect(document.querySelector("textarea.ac-input--masked")).toBeNull();
    expect(document.body.innerHTML).not.toContain("not-a-real-key");
  });

  test("a paste of several lines keeps them; one line with a break after it stays a one-line password", async () => {
    const pair = await generateSecretKeyPair();
    const asked = await withRequest("u-walter", pair.publicKey);
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    const input = card.querySelector('input[type="password"]') as HTMLInputElement;
    const paste = (text: string) => act(async () => fireEvent.paste(input, { clipboardData: { getData: () => text } }));
    await paste("fake-token\n");
    expect(card.querySelector("textarea")).toBeNull();
    await paste(PEM.replaceAll("\n", "\r\n"));
    expect((card.querySelector("textarea.ac-input--masked") as HTMLTextAreaElement).value).toBe(PEM);
    expect(card.querySelector('input[type="password"]')).toBeNull();
    await click(within(card).getByRole("button", { name: "Enviar" }));
    await afterSealing(() => expect(asked.state.calls.some((c) => c.method === "secrets.deliver")).toBe(true));
    expect(await opened(asked, pair.privateKey, "NPM_TOKEN", { kind: "env" })).toBe(PEM);
  });

  test("a site's password: only the agent's browser types it, on its site, and it is sealed to that site", async () => {
    const pair = await generateSecretKeyPair();
    const site = { kind: "site" as const, site: "https://shop.example.com" };
    const { state, secretRequest } = await withRequest("u-walter", pair.publicKey, site, "SHOP_PASSWORD");
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    // Where it is used, as the person knows it: the site, in its title (ADR 0273); no note on who types it.
    expect(card.querySelector(".rq__top-words")?.textContent).toContain("shop.example.com");
    expect(card.textContent).not.toContain("Só o navegador");
    expect(card.textContent).not.toContain("variável");
    await type(within(card).getByLabelText("Senha de shop.example.com"), "hunter2-for-real");
    await click(within(card).getByRole("button", { name: "Enviar" }));
    await afterSealing(() => expect(state.calls.some((c) => c.method === "secrets.deliver")).toBe(true));
    const box = state.calls.find((c) => c.method === "secrets.deliver")?.args[2] as SecretBox;
    const aad = (target: SecretTarget) =>
      secretAad({ requestId: secretRequest.id, orgId: ORG_ID, name: "SHOP_PASSWORD", target });
    expect(await openSecret(pair.privateKey, box, aad(site))).toBe("hunter2-for-real");
    await expect(openSecret(pair.privateKey, box, aad({ kind: "env" }))).rejects.toThrow();
  });

  test("someone else sees who was asked, and no field", async () => {
    const pair = await generateSecretKeyPair();
    await withRequest("u-joao", pair.publicKey);
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    // Who else decides is the chip on the card's first line, and no buttons (ADR 0273, addendum of 2026-12-14).
    expect(card.textContent).toContain("Esperando João");
    expect(card.textContent?.toLowerCase()).not.toContain("esperando você");
    expect(within(card).queryByLabelText(KEY_LABEL)).toBeNull();
    expect(within(card).queryByRole("button", { name: "Enviar" })).toBeNull();
    // Not the viewer's to answer: the activity bar never brings it back.
    expect(card.hasAttribute("data-ask-mine")).toBe(false);
  });

  test("Agora não closes it", async () => {
    const pair = await generateSecretKeyPair();
    const { state } = await withRequest("u-walter", pair.publicKey);
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    await click(within(card).getByRole("button", { name: "Agora não" }));
    await settle(4);
    expect(state.calls.some((c) => c.method === "secrets.decline")).toBe(true);
    const done = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    expect(done.textContent).toContain("Recusado. Ada segue sem isso.");
    expect(done.querySelector(".rq__result-mark")).toBeNull();
  });

  // Real time passes in it (the request's own timer), so it gets more than the default 5 s.
  test("past its time with no event: the field goes and it reads as expired", async () => {
    const pair = await generateSecretKeyPair();
    const expiresAt = Date.now() + 3_000;
    await withRequest("u-walter", pair.publicKey, { kind: "env" }, "NPM_TOKEN", expiresAt);
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    expect(card.hasAttribute("data-ask-mine")).toBe(true);
    // Nothing comes from the server: the card's own timer closes it at that moment.
    await act(() => new Promise((r) => setTimeout(r, Math.max(0, expiresAt - Date.now()) + 50)));
    await settle(2);
    const done = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    expect(done.hasAttribute("data-ask-id")).toBe(false);
    expect(within(done).queryByLabelText(KEY_LABEL)).toBeNull();
    expect(done.textContent).toContain("Ninguém respondeu a tempo. Ada segue sem isso e pode pedir de novo.");
  }, 15_000);

  test("the agent's label is what people read, with the account it knows, and its internal name shows nowhere", async () => {
    const pair = await generateSecretKeyPair();
    const site = { kind: "site" as const, site: "https://accounts.google.com" };
    await withRequest("u-walter", pair.publicKey, site, "LIA_GOOGLE_PASSWORD", undefined, {
      label: "Senha da Conta Google",
      username: "lia@agentes.chat",
      site: site.site,
      purpose: "Preciso entrar na minha Conta Google.",
    });
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    expect(card.textContent).not.toContain("LIA_GOOGLE_PASSWORD");
    // What is asked is its title; under it, muted, where and with which account, then the agent's reason.
    expect(card.querySelector(".rq__top-words")?.textContent).toBe("Senha da Conta Google");
    const heading = card.querySelector(".rq__top + .rq__heading") as HTMLElement;
    expect(heading.textContent).toContain("accounts.google.com · conta lia@agentes.chat");
    expect(heading.nextElementSibling?.matches(".rq__why")).toBe(true);
    expect(heading.nextElementSibling?.textContent).toBe("Preciso entrar na minha Conta Google.");
    expect(within(card).getByLabelText("Senha da Conta Google")).not.toBeNull();
    // The Vault line asks nothing more: no username field on the card.
    expect(within(card).queryByLabelText("Usuário")).toBeNull();
  });

  test("a site's login with no account given: username and password on one card, the username beside the box", async () => {
    const pair = await generateSecretKeyPair();
    const site = { kind: "site" as const, site: "https://shop.example.com" };
    const { state } = await withRequest("u-walter", pair.publicKey, site, "SHOP_PASSWORD", undefined, {
      site: site.site,
      purpose: "Entrar no painel da loja para abrir o relatório de vendas.",
    });
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    await type(within(card).getByLabelText("E-mail ou usuário"), " walter@example.com ");
    await type(within(card).getByLabelText("Senha de shop.example.com"), "hunter2-for-real");
    await click(within(card).getByRole("button", { name: "Enviar" }));
    await afterSealing(() => expect(state.calls.some((c) => c.method === "secrets.saveToVault")).toBe(true));
    const call = state.calls.find((c) => c.method === "secrets.deliver");
    expect(call?.args[3]).toBe("walter@example.com");
    expect(JSON.stringify(call?.args)).not.toContain("hunter2-for-real");
    // Other people read this card too: the account typed on it stays out of it.
    expect(screen().getByRole("group", { name: "Pedido de segredo de Ada" }).textContent).not.toContain("walter@");
  });

  test("a login already in the Vault is offered first: one press shares it, and nothing is typed", async () => {
    const pair = await generateSecretKeyPair();
    const site = { kind: "site" as const, site: "https://shop.example.com" };
    const saved = [
      { id: "v-1", title: "shop.example.com", username: "walter@example.com" },
      { id: "v-2", title: "Loja da equipe com um nome bem comprido para caber", username: "equipe@example.com" },
    ];
    const { state } = await withRequest(
      "u-walter",
      pair.publicKey,
      site,
      "SHOP_PASSWORD",
      undefined,
      { site: site.site, purpose: "Entrar no painel da loja para abrir o relatório de vendas." },
      saved,
    );
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    expect(card.textContent).toContain("Já está no Cofre. Compartilhar com Ada:");
    expect(within(card).queryByLabelText("Senha de shop.example.com")).toBeNull();
    expect(within(card).queryByRole("button", { name: "Enviar" })).toBeNull();
    // Another account is still one press away, with the saved ones kept in sight.
    await click(within(card).getByRole("button", { name: "Digitar outro acesso" }));
    expect(within(card).getByLabelText("Senha de shop.example.com")).not.toBeNull();
    await click(within(card).getByRole("button", { name: /walter@example\.com/ }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "secrets.share")?.args[2]).toBe("v-1");
    expect(state.calls.some((c) => c.method === "secrets.deliver")).toBe(false);
    expect(screen().getByRole("group", { name: "Pedido de segredo de Ada" }).textContent).toContain(
      "Entregue por você",
    );
  });

  test("what the card says isn't cut: its title, where it goes and its ended line wrap", async () => {
    const css = await appCss("components/request-card.css");
    /** Its words break anywhere, and nothing from them up to the card keeps them on one line or ends them in "…". */
    const wraps = (words: string) => {
      const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
      const holders = [...card.querySelectorAll("*")].filter((el) => el.textContent?.includes(words));
      expect([words, holders.length > 0]).toEqual([words, true]);
      const undo = applyStyles(css, { width: 390 });
      try {
        const each = (property: string) => holders.map((el) => styleOf(el, property));
        expect([words, each("overflow-wrap").findLast(Boolean)]).toEqual([
          words,
          expect.stringMatching(/^(anywhere|break-word)$/),
        ]);
        for (const space of ["nowrap", "pre"]) expect(each("white-space")).not.toContain(space);
        expect(each("text-overflow")).not.toContain("ellipsis");
      } finally {
        undo();
      }
    };
    const pair = await generateSecretKeyPair();
    const site = `https://${"painel-".repeat(20)}loja.example.com`;
    const label = "SenhaDoPainelDaLoja".repeat(6);
    await withRequest("u-walter", pair.publicKey, { kind: "site", site }, "SHOP", undefined, { site, label });
    wraps(label);
    wraps(site.replace("https://", ""));
    cleanup();
    await withRequest("u-walter", pair.publicKey, { kind: "env" }, "NPM_TOKEN", undefined, {
      status: "canceled",
      endReason: "run_stopped",
      publicKey: null,
    });
    wraps("A tarefa de Ada parou antes da resposta.");
  });

  test("an event ends it where it stands, with no click: the reason, and nothing left to fill in", async () => {
    const pair = await generateSecretKeyPair();
    const { r, secretRequest } = await withRequest("u-walter", pair.publicKey);
    const push = (over: Partial<SecretRequest>) =>
      act(async () =>
        r.sockets.last().push({
          type: "event",
          channelId: ENG_ID,
          event: {
            type: "secret.updated",
            channelId: ENG_ID,
            threadId: null,
            secretRequest: { ...secretRequest, publicKey: null, ...over },
          },
        }),
      );
    await push({ status: "canceled", endReason: "run_stopped" });
    await settle(2);
    const done = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    expect(done.textContent).toContain("A tarefa de Ada parou antes da resposta.");
    for (const gone of ["esperando você", "Vale até"]) expect(done.textContent).not.toContain(gone);
    expect(within(done).queryByRole("button", { name: "Enviar" })).toBeNull();
    expect(within(done).queryByRole("button", { name: "Agora não" })).toBeNull();
    expect(within(done).queryByLabelText(KEY_LABEL)).toBeNull();
  });

  test("a newer request took its place: the card says so and leads to it", async () => {
    const pair = await generateSecretKeyPair();
    const newer = "00000000-0000-4000-8000-0000000000e2";
    await withRequest("u-walter", pair.publicKey, { kind: "env" }, "NPM_TOKEN", undefined, {
      status: "canceled",
      endReason: "superseded",
      supersededBy: newer,
      publicKey: null,
    });
    const done = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    expect(done.textContent).toContain("Ada pediu de novo, num pedido mais novo.");
    expect(within(done).getByRole("button", { name: "Ver o pedido novo" })).not.toBeNull();
  });

  test("one that ran out of time: the person asked has the agent ask again, in a message where it asked", async () => {
    const pair = await generateSecretKeyPair();
    const { state } = await withRequest("u-walter", pair.publicKey, { kind: "env" }, "NPM_TOKEN", undefined, {
      status: "expired",
      publicKey: null,
    });
    const done = () => screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    await click(within(done()).getByRole("button", { name: "Pedir de novo" }));
    await settle(4);
    const sent = state.messages.at(-1);
    expect(sent?.channelId).toBe(ENG_ID);
    expect(sent?.body).toBe(`@ada “${KEY_LABEL}” expirou antes de eu responder. Peça de novo para mim.`);
    cleanup();
    await withRequest("u-joao", pair.publicKey, { kind: "env" }, "NPM_TOKEN", undefined, { status: "expired" });
    expect(within(done()).queryByRole("button", { name: "Pedir de novo" })).toBeNull();
  });

  test("sending what already ended: a 409 turns the card into how it ended, and the typed value goes", async () => {
    const pair = await generateSecretKeyPair();
    const { state, secretRequest } = await withRequest("u-walter", pair.publicKey);
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    await type(within(card).getByLabelText(KEY_LABEL), "npm_live_abc123");
    // It closed on the server and no event reached this card.
    const kept = state.messages.find((m) => m.id === "msg-s")?.meta?.secretRequest as SecretRequest;
    Object.assign(kept, { ...secretRequest, status: "canceled", endReason: "withdrawn", publicKey: null });
    await click(within(card).getByRole("button", { name: "Enviar" }));
    const done = () => screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    await afterSealing(() => expect(done().textContent).toContain("Ada não precisa mais disso."));
    expect(within(done()).queryByLabelText(KEY_LABEL)).toBeNull();
    expect(screen().queryByDisplayValue("npm_live_abc123")).toBeNull();
  });

  test("the request can't be read again: the 409 itself says how it ended", async () => {
    const pair = await generateSecretKeyPair();
    const { api } = await withRequest("u-walter", pair.publicKey);
    api.secrets.deliver = () =>
      Promise.reject(
        new ApiError(409, "secret.closed", "closed", { status: "canceled", endReason: "computer_changed" }),
      );
    api.secrets.get = () => Promise.reject(new TypeError("Failed to fetch"));
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    await type(within(card).getByLabelText(KEY_LABEL), "npm_live_abc123");
    await click(within(card).getByRole("button", { name: "Enviar" }));
    const done = () => screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    await afterSealing(() => expect(done().textContent).toContain("o computador que pediu mudou"));
    expect(done().textContent).not.toContain("fechou antes da resposta");
  });

  test("a 409 on a request still open keeps it open and says to send again, never that it closed", async () => {
    const pair = await generateSecretKeyPair();
    const { api } = await withRequest("u-walter", pair.publicKey);
    api.secrets.deliver = () => Promise.reject(new ApiError(409, "conflict", "conflict"));
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    const field = within(card).getByLabelText(KEY_LABEL) as HTMLInputElement;
    await type(field, "npm_live_abc123");
    await click(within(card).getByRole("button", { name: "Enviar" }));
    await afterSealing(() => expect(card.textContent).toContain("Este pedido mudou enquanto você respondia."));
    expect(field.value).toBe("npm_live_abc123");
  });

  test("its computer is away: the request stays open and says so, with the typed value kept to send again", async () => {
    const pair = await generateSecretKeyPair();
    const { api } = await withRequest("u-walter", pair.publicKey);
    api.secrets.deliver = () => Promise.reject(new ApiError(409, "machine.offline", "offline"));
    const card = screen().getByRole("group", { name: "Pedido de segredo de Ada" });
    const field = within(card).getByLabelText(KEY_LABEL) as HTMLInputElement;
    await type(field, "npm_live_abc123");
    await click(within(card).getByRole("button", { name: "Enviar" }));
    await afterSealing(() => expect(card.textContent).toContain("O computador de Ada não está respondendo agora."));
    expect(card.textContent).not.toContain("respondido ou expirou");
    expect(field.value).toBe("npm_live_abc123");
    expect(within(card).getByRole("button", { name: "Enviar" })).not.toBeNull();
  });
});
