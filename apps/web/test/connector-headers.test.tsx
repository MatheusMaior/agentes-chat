import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError } from "@agenteschat/client";
import { MAX_HEADER_NAME, MAX_REQUEST_HEADERS } from "@agenteschat/client/lib/request-headers";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  backToList,
  connectorDialog,
  finishWho,
  openConnection,
  openMenu,
  openService,
  openStore,
  toasts,
} from "./catalog";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const snapshot = () => (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
const flow = () => screen().getAllByRole("dialog").at(-1) as HTMLElement;
/** The request headers, under "Configurações avançadas": null while those are folded. */
const headersBox = () => flow().querySelector<HTMLElement>(".cflow__headers");
const box = () => headersBox() as HTMLElement;
const nameField = (n: number) => within(flow()).getByLabelText(`Nome do cabeçalho ${n}`) as HTMLInputElement;
const valueField = (n: number) => within(flow()).getByLabelText(`Valor do cabeçalho ${n}`) as HTMLInputElement;
const add = () => within(flow()).getByRole("button", { name: "Adicionar cabeçalho" }) as HTMLButtonElement;
const header = async (n: number, name: string, value: string) => {
  await type(nameField(n), name);
  await type(valueField(n), value);
};
/** "Configurações avançadas" under the connect form: the name, how to sign in and the headers. */
const advanced = async () => {
  await click(within(flow()).getByText("Configurações avançadas"));
  await settle(2);
};
/** The way to sign in under "Como entrar". */
const howIn = async (way: string) => {
  await click(
    within(within(flow()).getByRole("radiogroup", { name: "Como entrar" })).getByRole("radio", { name: way }),
  );
  await settle(2);
};
const connectCalls = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "customConnectors.connect").map((c) => c.args[1] as Record<string, unknown>);
/** What `run` scrolls into sight. There is no layout here: the call is all there is to see. */
async function scrolledBy(run: () => Promise<void>) {
  const shown: Element[] = [];
  const element = Element.prototype as { scrollIntoView?: (this: Element) => void };
  const scroll = element.scrollIntoView;
  element.scrollIntoView = function () {
    shown.push(this);
  };
  try {
    await run();
  } finally {
    element.scrollIntoView = scroll;
  }
  return shown;
}

const ADDRESS = "https://mcp.example.com/mcp";
/** "Connect by address" under the list, with an address typed, then the advanced settings with a name. */
async function openForm(state = seedState(), api = createFakeApi(state)) {
  const app = await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  await click(screen().getByRole("button", { name: "Conectar pelo endereço" }));
  await type(within(flow()).getByLabelText("Endereço do servidor MCP"), ADDRESS);
  expect(headersBox()).toBeNull();
  await advanced();
  await type(within(flow()).getByLabelText("Nome"), "Suporte");
  return { state, api, app };
}
/** Reconectar from a connection's ⋯ (its dialog opened first when none is open yet). */
async function reconnectFromDialog(name: string) {
  if (!connectorDialog()) await openConnection(name);
  await click(within(await openMenu(`Mais ações de ${name}`)).getByRole("menuitem", { name: "Reconectar" }));
  await settle(4);
}
/** Conectores with "Suporte" connected by headers alone, and its Reconnect at hand. */
async function openReconnect(names = ["X-API-Key", "X-Tenant"]) {
  const state = seedState();
  const api = createFakeApi(state);
  const res = await api.customConnectors.connect(ORG_ID, {
    serverUrl: ADDRESS,
    label: "Suporte",
    headers: names.map((name) => ({ name, value: "fake-value" })),
    returnTo: "/",
  });
  if (res.status !== "connected") throw new Error("expected connected");
  state.calls.length = 0;
  const app = await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  const reconnect = () => reconnectFromDialog("Suporte");
  return { state, api, app, server: res.server, reconnect };
}

test("the key's field links to the page where a service we know makes one, and to none for another server", async () => {
  await openForm();
  await howIn("Chave de API");
  expect(within(flow()).queryByRole("link", { name: /^Como conseguir/ })).toBeNull();
  await type(within(flow()).getByLabelText("Endereço do servidor MCP"), "https://mcp.stripe.com");
  await settle(2);
  const link = within(flow()).getByRole("link", { name: /dashboard\.stripe\.com/ });
  expect(link.getAttribute("href")).toBe("https://dashboard.stripe.com/apikeys");
});

describe("request headers for a server by address", () => {
  test("folded under the advanced settings until asked for; a name and a secret value per row; headers alone connect", async () => {
    const { state } = await openForm();
    expect(flow().querySelector(".cflow-adv")?.contains(box())).toBe(true);
    // What they are for sits behind the label's ⓘ.
    expect(box().textContent).not.toContain("Para uma chave");
    expect(flow().innerHTML).toContain("Para uma chave que vai em outro cabeçalho");
    expect(nameField(1).placeholder).toBe("X-API-Key");
    // A name longer than the server takes can't be typed: its refusal would name no way out.
    expect(nameField(1).maxLength).toBe(MAX_HEADER_NAME);
    expect([valueField(1).type, valueField(1).autocomplete, nameField(1).autocomplete]).toEqual([
      "password",
      "off",
      "off",
    ]);
    await header(1, "X-API-Key", "fake-value");
    await click(add());
    await header(2, "X-Tenant", "acme");
    // A row left blank is no header.
    await click(add());
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(6);
    expect(connectCalls(state)).toEqual([
      expect.objectContaining({
        serverUrl: ADDRESS,
        apiKey: undefined,
        headers: [
          { name: "X-API-Key", value: "[redacted]" },
          { name: "X-Tenant", value: "[redacted]" },
        ],
      }),
    ]);
    // Connected: the form closes, who uses it is asked, then one notice says it.
    await finishWho();
    expect(screen().queryAllByRole("dialog")).toEqual([]);
    expect(toasts().at(-1)).toStartWith("Suporte conectado.");
  });

  test("with a key the two go together; the headers' own row goes with Remover", async () => {
    const { state } = await openForm();
    await howIn("Chave de API");
    await type(within(flow()).getByLabelText("Chave de API"), "test-key-1");
    await header(1, "X-Tenant", "acme");
    await click(add());
    await header(2, "X-Wrong", "nope");
    await click(within(flow()).getByRole("button", { name: "Remover cabeçalho 2" }));
    expect(within(flow()).queryByLabelText("Nome do cabeçalho 2")).toBeNull();
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(connectCalls(state)).toEqual([
      expect.objectContaining({ apiKey: "[redacted]", headers: [{ name: "X-Tenant", value: "[redacted]" }] }),
    ]);
  });

  test("ten at most: the button that adds one turns off and says why", async () => {
    await openForm();
    for (let n = 2; n <= MAX_REQUEST_HEADERS; n++) {
      expect(add().disabled).toBe(false);
      await click(add());
    }
    expect(nameField(MAX_REQUEST_HEADERS)).toBeTruthy();
    expect(add().disabled).toBe(true);
    expect(box().textContent).toContain("Um servidor aceita no máximo 10 cabeçalhos. Remova um para adicionar outro.");
    expect(add().getAttribute("aria-describedby")).toBe("cflow-headers-full");
    const fourth = within(flow()).getByRole("button", { name: "Remover cabeçalho 4" });
    fourth.focus();
    await click(fourth);
    expect(add().disabled).toBe(false);
    expect(box().textContent).not.toContain("no máximo");
    // The removed row's button is gone: the focus is on the one that adds a row, not lost to the page.
    expect(document.activeElement).toBe(add());
  });

  test("the server's refusal shows on its row, in plain words, once; it goes when the headers change", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const connect = api.customConnectors.connect;
    api.customConnectors.connect = async (orgId, input) => {
      const index = input.headers?.findIndex((h) => h.name.toLowerCase() === "host") ?? -1;
      if (index >= 0)
        throw new ApiError(400, "connector.header_reserved", "Host is set for every request", {
          header: "Host",
          index,
        });
      const empty = input.headers?.findIndex((h) => h.value.trim() === "") ?? -1;
      if (empty >= 0)
        throw new ApiError(400, "connector.header_value", "X-Tenant needs a value", {
          header: "X-Tenant",
          index: empty,
        });
      return connect(orgId, input);
    };
    await openForm(state, api);
    // The first row stays blank: the server's second header is the third row.
    await click(add());
    await header(2, "X-API-Key", "fake-value");
    await click(add());
    await header(3, "Host", "example.com");
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    const said = "Host já é enviado em toda requisição e não dá para trocar. Remova este cabeçalho.";
    const rows = () => [...flow().querySelectorAll(".cflow__hrows > li")];
    expect(rows().map((row) => row.querySelector('[role="alert"]')?.textContent ?? null)).toEqual([null, null, said]);
    expect([nameField(3), valueField(3), nameField(2)].map((el) => el.getAttribute("aria-invalid"))).toEqual([
      "true",
      null,
      null,
    ]);
    expect(nameField(3).getAttribute("aria-describedby")?.split(" ")).toContain(
      rows()[2]?.querySelector('[role="alert"]')?.id ?? "",
    );
    // On the row alone: no toast says it again.
    expect(document.body.textContent?.split(said)).toHaveLength(2);
    expect(headersBox()).not.toBeNull();
    snapshot();

    await header(3, "X-Tenant", "");
    expect(flow().querySelector('[role="alert"]')).toBeNull();
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(rows()[2]?.querySelector('[role="alert"]')?.textContent).toBe(
      "Digite um valor para X-Tenant: até 2.000 caracteres em uma linha, sem acentos nem emojis.",
    );
    expect([nameField(3), valueField(3)].map((el) => el.getAttribute("aria-invalid"))).toEqual([null, "true"]);
  });

  test("a server that asks for a sign-in: under the rows, with the way out; folded away, the refusal brings them back", async () => {
    const { state } = await openForm();
    await header(1, "X-API-Key", "fake-value");
    await type(within(flow()).getByLabelText("Endereço do servidor MCP"), "https://oauth.example.com/mcp");
    // Folded away before it is sent: the refusal brings them back in sight.
    await click(within(flow()).getByText("Configurações avançadas"));
    expect(headersBox()).toBeNull();
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    const said =
      "Este servidor pede login, e o login ainda não leva cabeçalhos. Remova os cabeçalhos para entrar, ou conecte com uma chave de API.";
    expect(box().querySelector(':scope > [role="alert"]')?.textContent).toBe(said);
    expect(document.body.textContent?.split(said)).toHaveLength(2);
    // Still the form: nothing connected, the typed header still there.
    expect(connectCalls(state)).toHaveLength(1);
    expect(nameField(1).value).toBe("X-API-Key");
  });

  test("while it connects, every field and button of the headers is off", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    api.customConnectors.connect = () => new Promise(() => {});
    await openForm(state, api);
    await header(1, "X-API-Key", "fake-value");
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(2);
    const controls = [
      nameField(1),
      valueField(1),
      add(),
      within(flow()).getByRole("button", { name: "Remover cabeçalho 1" }),
    ];
    expect(controls.map((el) => el.closest("fieldset[disabled]") !== null)).toEqual([true, true, true, true]);
  });

  test("a catalog connector has none, even in its advanced settings", async () => {
    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api: createFakeApi(seedState({ connections: [] })) });
    await settle(8);
    await click(
      within(await openService(await openStore(), "Linear")).getByRole("button", { name: "Configurações avançadas" }),
    );
    await settle(4);
    expect(screen().getByRole("dialog", { name: "Conectar Linear" })).toBe(flow());
    expect(flow().querySelector(".cflow-adv")).toBeTruthy();
    expect(flow().textContent).not.toContain("Cabeçalhos da requisição");
  });
});

describe("Reconectar and the connection's dialog", () => {
  test("its dialog names what is sent, with Reconnect as the way to change it; nothing for a server with none", async () => {
    const { api } = await openReconnect();
    await api.customConnectors.connect(ORG_ID, {
      serverUrl: "https://oauth.example.com/mcp",
      label: "Outro",
      returnTo: "/",
    });
    cleanup();
    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
    await settle(8);
    // Under its name, by name; never a value.
    expect((await openConnection("Suporte")).querySelector(".ac-dialog__desc")?.textContent).toBe(
      "Conectado como mcp.example.com · Envia também: X-API-Key e X-Tenant. Para mudar, use Reconectar.",
    );
    expect(document.body.textContent).not.toContain("fake-value");
    await backToList();
    expect((await openConnection("Outro")).textContent).not.toContain("Envia também");
  });

  test("the saved names stay unless new ones are typed: untouched, nothing about headers is sent", async () => {
    const { state, reconnect } = await openReconnect();
    await reconnect();
    expect(screen().getByRole("dialog", { name: "Reconectar Suporte" })).toBe(flow());
    // Folded like any advanced setting: Conectar keeps them as they are.
    expect(headersBox()).toBeNull();
    await advanced();
    expect(box().textContent).toContain("Salvos: X-API-Key e X-Tenant. Continuam, a menos que você digite novos.");
    expect(within(flow()).queryByLabelText("Nome do cabeçalho 1")).toBeNull();
    snapshot();
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(connectCalls(state)).toEqual([expect.objectContaining({ serverUrl: ADDRESS, apiKey: undefined })]);
    expect(connectCalls(state)[0]?.headers).toBeUndefined();
    expect(toasts().at(-1)).toBe("Suporte reconectado.");
  });

  test("Remover sends none any more, Desfazer keeps them; with nothing left to send, this server asks for a key", async () => {
    const { state, reconnect } = await openReconnect(["X-API-Key"]);
    await reconnect();
    await advanced();
    expect(box().textContent).toContain("Salvo: X-API-Key. Continua, a menos que você digite novos.");
    await click(within(box()).getByRole("button", { name: "Remover" }));
    expect(box().textContent).toContain("X-API-Key sai ao reconectar.");
    await click(within(box()).getByRole("button", { name: "Desfazer" }));
    expect(box().textContent).toContain("Salvo: X-API-Key.");
    await click(within(box()).getByRole("button", { name: "Remover" }));
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(connectCalls(state).at(-1)).toMatchObject({ headers: [] });
    expect(flow().querySelector(".ac-dialog__desc")?.textContent).toBe("mcp.example.com pede uma chave de API.");
  });

  test("a typed row replaces the saved names: their line says they go, with no link that would keep them", async () => {
    const { state, reconnect } = await openReconnect();
    await reconnect();
    await advanced();
    // A row added and left blank is no header: they still stay.
    await click(add());
    expect(box().textContent).toContain("Continuam, a menos que você digite novos.");
    await header(1, "X-Trace", "fake-value");
    expect(box().textContent).toContain("X-API-Key e X-Tenant saem ao reconectar.");
    expect(box().textContent).not.toContain("Continuam");
    for (const name of ["Remover", "Desfazer"]) {
      expect(within(box()).queryByRole("button", { name })).toBeNull();
    }
    snapshot();
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(connectCalls(state).at(-1)).toMatchObject({ headers: [{ name: "X-Trace", value: "[redacted]" }] });
    // The connection's dialog, open behind the form, names the new one.
    expect(connectorDialog()?.querySelector(".ac-dialog__desc")?.textContent).toContain(
      "Envia também: X-Trace. Para mudar, use Reconectar.",
    );
  });

  test("a refusal of a saved header shows under the saved names", async () => {
    const { api, reconnect } = await openReconnect(["Authorization"]);
    api.customConnectors.connect = async () => {
      throw new ApiError(400, "connector.header_and_key", "The key is sent as Authorization", {
        header: "Authorization",
        index: 0,
      });
    };
    await reconnect();
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(box().querySelector('[role="alert"]')?.textContent).toBe(
      "A chave de API já é enviada como Authorization. Apague a chave ou remova este cabeçalho.",
    );
    // It was read: its line still says it stays. Only saved headers that can't be read stop being said to stay.
    expect(box().textContent).toContain("Salvo: Authorization. Continua, a menos que você digite novos.");
    expect(within(box()).getByRole("button", { name: "Remover" })).toBeTruthy();
  });

  test("removing the headers of an account that has no key: no key is asked for", async () => {
    const { state, reconnect } = await openReconnect(["X-API-Key"]);
    await reconnect();
    await advanced();
    await click(within(box()).getByRole("button", { name: "Remover" }));
    // The way in stays Conectar: a key's button would only answer that a key is missing.
    expect(within(flow()).getByRole("button", { name: "Conectar" })).toBeTruthy();
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(connectCalls(state)).toEqual([expect.objectContaining({ apiKey: undefined, headers: [] })]);
    expect(flow().textContent).not.toContain("Cole a chave de API");
  });

  test("a refusal about saved headers this form never listed still shows, under the rows", async () => {
    // The list the form opened on is older than the account's headers: it knows an account with a key and none.
    const state = seedState();
    const api = createFakeApi(state);
    await api.customConnectors.connect(ORG_ID, {
      serverUrl: ADDRESS,
      label: "Suporte",
      apiKey: "test-key-1",
      returnTo: "/",
    });
    api.customConnectors.connect = async () => {
      throw new ApiError(400, "connector.headers_unreadable", "The saved headers couldn't be read");
    };
    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
    await settle(8);
    await reconnectFromDialog("Suporte");
    // An account that signed in with a key signs in with one again.
    await type(within(flow()).getByLabelText("Chave de API"), "test-key-2");
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(box().querySelector('[role="alert"]')?.textContent).toBe(
      "Não deu para ler os cabeçalhos salvos. Digite de novo, ou remova.",
    );
  });

  test("saved headers that can't be read any more: the refusal takes their line, with Remover at its end, and nothing goes unless chosen", async () => {
    const { api, reconnect } = await openReconnect();
    const connect = api.customConnectors.connect;
    // What each request said about headers, the refused ones too.
    const asked: unknown[] = [];
    // As the server does: only a request that would keep the saved ones has to read them.
    api.customConnectors.connect = async (orgId, input) => {
      asked.push(input.headers);
      if (!input.headers) throw new ApiError(400, "connector.headers_unreadable", "The saved headers couldn't be read");
      return connect(orgId, input);
    };
    const conectar = async () => {
      await click(within(flow()).getByRole("button", { name: "Conectar" }));
      await settle(4);
    };
    await reconnect();
    // Folded away when it is sent: the refusal brings them into sight.
    expect(headersBox()).toBeNull();
    const shown = await scrolledBy(conectar);
    const said = "Não deu para ler os cabeçalhos salvos. Digite de novo, ou remova.";
    const alert = () => box().querySelector(':scope > p > [role="alert"]');
    const link = (name: string) => within(box()).queryByRole("button", { name });
    expect(alert()?.textContent).toBe(said);
    // With many rows it would land below what the dialog shows.
    expect(shown.includes(alert() as Element)).toBe(true);
    // Once, in the headers: no toast and no second line says it again.
    expect(document.body.textContent?.split(said)).toHaveLength(2);
    // Nothing says they stay or that they go, and "ou remova" has its control right after it, in its own line.
    expect(box().textContent).not.toMatch(/Salvos?:|Continuam?,|ao reconectar/);
    expect(alert()?.nextElementSibling).toBe(link("Remover"));
    expect(link("Remover")?.className).toContain("ac-link");
    expect(link("Desfazer")).toBeNull();
    expect(add().disabled).toBe(false);
    snapshot();

    // A plain second Conectar is refused again: nothing was removed for the person.
    await conectar();
    expect(asked).toEqual([undefined, undefined]);
    expect(alert()?.textContent).toBe(said);

    // No change brings "Continuam" back. A typed row replaces them, as ever, and without it the refusal is back.
    await click(add());
    expect(alert()?.textContent).toBe(said);
    await header(1, "X-Trace", "fake-value");
    expect(alert()).toBeNull();
    expect(box().textContent).toContain("X-API-Key e X-Tenant saem ao reconectar.");
    expect([link("Remover"), link("Desfazer")]).toEqual([null, null]);
    await click(within(flow()).getByRole("button", { name: "Remover cabeçalho 1" }));
    expect(alert()?.textContent).toBe(said);
    expect(box().textContent).not.toMatch(/Continuam?,/);

    // Remover: they go at Reconectar, and the way back leads to the refusal, never to "Continuam".
    await click(link("Remover") as Element);
    expect(alert()).toBeNull();
    expect(box().textContent).toContain("X-API-Key e X-Tenant saem ao reconectar.");
    snapshot();
    await click(link("Desfazer") as Element);
    expect(alert()?.textContent).toBe(said);
    expect(box().textContent).not.toMatch(/Continuam?,/);

    // Typed again, they replace the ones that can't be read.
    await click(add());
    await header(1, "X-API-Key", "fake-value");
    await conectar();
    expect(asked.at(-1)).toEqual([{ name: "X-API-Key", value: "fake-value" }]);
    expect(toasts().at(-1)).toBe("Suporte reconectado.");
  });
});

/**
 * What breaks the form and the row (break-ui): ten headers, each name as long as one may be (64 characters, one
 * unbroken word), a refusal that names one, and the same in English. CI's geometry check lays these out at 1280, 390
 * and 320.
 */
describe("worst cases", () => {
  const LONG = Array.from({ length: MAX_REQUEST_HEADERS }, (_, i) =>
    `X-${String(i).padStart(2, "0")}-${"GatewayTenantRoutingKey".repeat(3)}`.slice(0, 64),
  );

  test("ten rows, the longest names, a refusal that names one", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    api.customConnectors.connect = async (_orgId, input) => {
      throw new ApiError(400, "connector.header_twice", "It is there twice", {
        header: input.headers?.at(-1)?.name ?? "",
        index: (input.headers?.length ?? 1) - 1,
      });
    };
    const { app } = await openForm(state, api);
    for (const [i, name] of LONG.entries()) {
      if (i > 0) await click(add());
      await header(i + 1, name, "v".repeat(2000));
    }
    const shown = await scrolledBy(async () => {
      await click(within(flow()).getByRole("button", { name: "Conectar" }));
      await settle(4);
    });
    expect(flow().querySelectorAll(".cflow__hrows > li")).toHaveLength(MAX_REQUEST_HEADERS);
    const alert = flow().querySelector('.cflow__hrows > li:last-child [role="alert"]');
    expect(alert?.textContent).toBe(`${LONG.at(-1)} está na lista duas vezes. Remova um deles.`);
    // Under ten rows it is below what the dialog shows: the refused row's own words are brought into sight.
    expect(shown.includes(alert as Element)).toBe(true);
    snapshot();
    await showIn(app.services, "en");
    expect(flow().textContent).toContain("A server takes at most 10 headers. Remove one to add another.");
    expect(flow().querySelector('.cflow__hrows [role="alert"]')?.textContent).toBe(
      `${LONG.at(-1)} is in the list twice. Remove one of them.`,
    );
  });

  test("Reconectar with ten long names that can't be read any more", async () => {
    const { app, api, reconnect } = await openReconnect(LONG);
    api.customConnectors.connect = async () => {
      throw new ApiError(400, "connector.headers_unreadable", "The saved headers couldn't be read");
    };
    await reconnect();
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    const alert = () => box().querySelector(':scope > p > [role="alert"]');
    expect(alert()?.textContent).toBe("Não deu para ler os cabeçalhos salvos. Digite de novo, ou remova.");
    snapshot();
    await showIn(app.services, "en");
    expect(alert()?.textContent).toBe("The saved headers couldn't be read. Type them again, or remove them.");
    expect(alert()?.nextElementSibling?.textContent).toBe("Remove");
  });

  test("Reconectar and the dialog of a server with ten long names, removed and not", async () => {
    const { app, reconnect } = await openReconnect(LONG);
    await openConnection("Suporte");
    snapshot();
    await reconnect();
    await advanced();
    expect(box().textContent).toContain(LONG.at(-1) as string);
    snapshot();
    await click(within(box()).getByRole("button", { name: "Remover" }));
    snapshot();
    await showIn(app.services, "en");
    expect(box().textContent).toContain("will be removed when you reconnect.");
  });
});

describe("a key beside request headers", () => {
  test("headers typed first, 'Chave de API' still shows the key's field, and the two go together", async () => {
    const { state } = await openForm();
    await header(1, "X-Tenant", "acme");
    await howIn("Chave de API");
    await type(within(flow()).getByLabelText("Chave de API"), "test-key-1");
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(connectCalls(state)).toEqual([
      expect.objectContaining({ apiKey: "[redacted]", headers: [{ name: "X-Tenant", value: "[redacted]" }] }),
    ]);
  });

  test("the key emptied while headers are typed: its field stays", async () => {
    await openForm();
    await howIn("Chave de API");
    await type(within(flow()).getByLabelText("Chave de API"), "test-key-1");
    await header(1, "X-Tenant", "acme");
    await type(within(flow()).getByLabelText("Chave de API"), "");
    expect(within(flow()).queryByLabelText("Chave de API")).not.toBeNull();
  });

  test("a server that refuses the headers (needs_key): says so, with the headers and a key's field in sight", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const connect = api.customConnectors.connect;
    api.customConnectors.connect = async (orgId, input) =>
      input.headers?.length && !input.apiKey ? { status: "needs_key" } : connect(orgId, input);
    await openForm(state, api);
    await header(1, "X-API-Key", "fake-value");
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(flow().textContent).toContain(
      "O servidor não aceitou esses cabeçalhos. Confira os valores, ou conecte com uma chave de API.",
    );
    expect(headersBox()).not.toBeNull();
    expect(within(flow()).getByLabelText("Chave de API")).toBeTruthy();
  });

  test("Reconectar an account connected by headers: 'Chave de API' shows a key's field", async () => {
    const { reconnect } = await openReconnect(["X-API-Key"]);
    await reconnect();
    await advanced();
    // The account signed in "with a key" (its headers), so the way is already "Chave de API", with no field.
    expect(within(flow()).getByLabelText("Chave de API")).toBeTruthy();
  });

  test("Remover on Reconectar, refused for want of a key: the key can be typed, and the headers added again", async () => {
    const { state, reconnect } = await openReconnect(["X-API-Key"]);
    await reconnect();
    await advanced();
    await click(within(box()).getByRole("button", { name: "Remover" }));
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(connectCalls(state).at(-1)).toMatchObject({ headers: [] });
    // Its key can be typed.
    expect(within(flow()).getByLabelText("Chave de API")).toBeTruthy();
  });
});
