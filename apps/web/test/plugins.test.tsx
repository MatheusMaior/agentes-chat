import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  type ApiClient,
  ApiError,
  type ConnectorDef,
  keys,
  type PluginInstall,
  type PluginInstallInput,
  type PluginRecipe,
} from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { setNavigateAway } from "@/lib/navigate";
import { openService, openStore, service } from "./catalog";
import { ADA_ID, ATLAS_ID, CATALOG, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { fakeSockets } from "./fake-socket";
import { renderApp, screen, settle } from "./render";

/** A PEM block's label, joined at run time: two blocks in one file read as one key to the secret scan. */
const KEY_LABEL = ["PRIVATE", "KEY"].join(" ");

/** A made-up bot token, built at run time so no secret scanner reads it as a token. */
const BOT_TOKEN = `123456789:${"x".repeat(35)}`;

/*
 * Plugins in the web app (ADR 0280): the store's entries and their pages, the install flow from what a person gives to
 * done, and Settings › Connectors' Plugins group. The server is a fake that answers as the routes do; a test moves an
 * install on as the server's driver would, and the screens read it again.
 */

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const choose = (input: Element, files: File[]) => act(async () => fireEvent.change(input, { target: { files } }));

const program = (name: string, version: string) => ({
  name,
  version,
  source: `https://example.com/${name}`,
  license: "MIT",
});

/** The server's catalog as `GET …/plugins/catalog` sends it: no field's Vault name or shape. */
const RECIPES: PluginRecipe[] = [
  {
    id: "whatsapp",
    category: "messaging",
    brand: "whatsapp",
    brandColor: "#25D366",
    program: program("wacli", "0.27.0"),
    steps: ["program", "scan", "check"],
    fields: [],
    notice: "unofficial",
    keyOnServer: false,
  },
  {
    id: "x-api",
    category: "social",
    brand: "x",
    brandColor: null,
    program: program("xurl", "1.3.4"),
    steps: ["keys", "program", "configure", "signIn", "check"],
    fields: [
      { id: "clientId", kind: "text" },
      { id: "clientSecret", kind: "secret" },
    ],
    notice: "paid",
    keyOnServer: false,
  },
  {
    id: "telegram",
    category: "messaging",
    brand: "telegram",
    brandColor: "#26A5E4",
    program: null,
    steps: ["token", "check"],
    fields: [{ id: "token", kind: "secret" }],
    notice: null,
    keyOnServer: false,
  },
  {
    id: "app-store-connect",
    category: "appStores",
    brand: "appstore",
    brandColor: "#0D96F6",
    program: program("asc", "7.16.0"),
    steps: ["keys", "program", "configure", "check"],
    fields: [
      { id: "issuerId", kind: "text" },
      { id: "keyId", kind: "text" },
      { id: "privateKey", kind: "file", accept: ".p8", maxBytes: 4096 },
    ],
    notice: null,
    keyOnServer: true,
  },
  {
    id: "google-play",
    category: "appStores",
    brand: "googleplay",
    brandColor: "#01875F",
    program: program("gplay", "1.1.0"),
    steps: ["file", "program", "configure", "ask", "check"],
    fields: [{ id: "serviceAccount", kind: "file", accept: ".json", maxBytes: 8192 }],
    notice: null,
    keyOnServer: false,
  },
  {
    id: "heygen",
    category: "marketing",
    brand: "heygen",
    brandColor: null,
    program: program("heygen", "0.13.0"),
    steps: ["program", "device", "check"],
    fields: [],
    notice: null,
    keyOnServer: false,
  },
];

const X_CALLBACK = "https://chat.example.com/api/app/plugins/x-api/callback";
const X_PAGE = "https://x.com/i/oauth2/authorize?client_id=acme-client-0001&state=st-acme-0001";
const QR = "2@acme-qr-0001,acme-key-0001";
const PLAY_EMAIL = "agentes@acme-play.iam.gserviceaccount.com";
const PLAY_API =
  "https://console.cloud.google.com/apis/library/playdeveloperreporting.googleapis.com?project=acme-play";
const MAC = { id: "machine-mac", name: "mac-mini" };
/** Where HeyGen's program asks for its code to be typed, as the server sends it. */
const HEYGEN_PAGE = "https://app.heygen.com/oauth/device";
const AT = "2026-12-01T12:00:00.000Z";

/** An install as the server lists it. */
function installOf(p: Partial<PluginInstall> & Pick<PluginInstall, "id" | "plugin" | "agentId">): PluginInstall {
  return {
    status: "installing",
    step: "program",
    account: null,
    error: null,
    version: null,
    machine: MAC,
    detail: {},
    installedByUserId: "u-walter",
    readyAt: null,
    checkedAt: null,
    createdAt: AT,
    updatedAt: AT,
    ...p,
  };
}

type Call = ["install", PluginInstallInput] | ["restart", string, { phone?: string }] | ["remove", string];

/**
 * The workspace's server with plugins: Walter (the owner) manages Ada and Atlas. `onInstall` says what a new install
 * starts as (or throws the server's refusal, or waits for the test); Remove takes the install away.
 */
function withPlugins(installs: PluginInstall[] = []) {
  const api: ApiClient = createFakeApi(seedState());
  const fake = {
    installs: installs.map((p) => structuredClone(p)),
    calls: [] as Call[],
    onInstall: (_input: PluginInstallInput): Partial<PluginInstall> | Promise<Partial<PluginInstall>> => ({}),
  };
  const find = (id: string) => {
    const row = fake.installs.find((p) => p.id === id);
    if (!row) throw new ApiError(404, "plugin.not_found", "Plugin not found");
    return row;
  };
  api.plugins = {
    catalog: async () => ({ plugins: structuredClone(RECIPES), xCallbackUrl: X_CALLBACK }),
    list: async () => structuredClone(fake.installs),
    get: async (_orgId, id) => structuredClone(find(id)),
    install: async (_orgId, input) => {
      fake.calls.push(["install", structuredClone(input)]);
      const made = await fake.onInstall(input);
      const recipe = RECIPES.find((r) => r.id === input.plugin) as PluginRecipe;
      const first = recipe.steps.find((s) => s !== "keys" && s !== "file" && s !== "token") ?? null;
      const row = installOf({
        id: `pi-${fake.calls.length}`,
        plugin: input.plugin,
        agentId: input.agentId,
        step: first,
        ...made,
      });
      // One per agent: installing again replaces one that stopped.
      fake.installs = [...fake.installs.filter((p) => p.plugin !== row.plugin || p.agentId !== row.agentId), row];
      return structuredClone(row);
    },
    restart: async (_orgId, id, input = {}) => {
      fake.calls.push(["restart", id, structuredClone(input)]);
      const row = find(id);
      Object.assign(row, { status: "waiting", detail: input.phone ? { phone: input.phone } : {} });
      return structuredClone(row);
    },
    remove: async (_orgId, id) => {
      fake.calls.push(["remove", id]);
      find(id);
      fake.installs = fake.installs.filter((p) => p.id !== id);
    },
    finishXSignIn: async () => {
      throw new ApiError(409, "plugin.not_waiting", "No sign-in waits on that state here");
    },
  };
  return { api, fake };
}

type Fake = ReturnType<typeof withPlugins>["fake"];
type Services = Awaited<ReturnType<typeof renderApp>>["services"];

/** The server moves an install on (its driver on the computer): the screens read it again. */
async function advance(services: Services, fake: Fake, id: string, patch: Partial<PluginInstall>) {
  const row = fake.installs.find((p) => p.id === id) as PluginInstall;
  Object.assign(row, patch);
  await act(() => services.queryClient.invalidateQueries({ queryKey: keys.plugins(ORG_ID) }));
  await settle(4);
}

const installsCalled = (fake: Fake) => fake.calls.filter((c) => c[0] === "install").map((c) => c[1]);
const dialogNamed = (name: string) => screen().getByRole("dialog", { name });
/** No dialog over the page but the app store itself, when the flow started there. */
const noDialog = () =>
  screen()
    .queryAllByRole("dialog")
    .every((d) => d.classList.contains("app-store"));
/** "Step 2 of 3 · …" under the agent at work. */
const stepsOf = (box: HTMLElement) => box.querySelector(".plugin-steps .ac-eyebrow")?.textContent ?? null;
/** The words beside a flow's buttons. */
const noteOf = (box: HTMLElement) => box.querySelector(".ac-dialog__foot-note")?.textContent ?? null;
const alertOf = (box: HTMLElement) => box.querySelector(".ac-alert")?.textContent ?? null;
const toasts = () => [...document.querySelectorAll(".ac-toast")].map((el) => el.textContent);
/** A dialog's strip of facts, label then value. */
const stripOf = (box: HTMLElement) =>
  [...box.querySelectorAll(".store-strip > div")].map((d) => [
    d.querySelector("dt")?.textContent,
    d.querySelector("dd")?.textContent,
  ]);
const isOff = (button: HTMLElement) => (button as HTMLButtonElement).disabled;
const button = (box: HTMLElement, name: string) => within(box).getByRole("button", { name });
const field = (box: HTMLElement, label: string) => within(box).getByLabelText(label) as HTMLInputElement;
const fileInput = (box: HTMLElement) => box.querySelector("input[data-upload-input]") as HTMLInputElement;
/** Picks an agent in the plugin page's footer ("On" …). */
async function pickAgent(page: HTMLElement, name: string) {
  const select = within(page).getByRole("combobox", { name: "Agente" });
  select.focus();
  await act(async () => fireEvent.keyDown(select, { key: "Enter" }));
  const option = screen()
    .getAllByRole("option")
    .find((o) => o.textContent?.endsWith(name)) as HTMLElement;
  await click(option);
  await settle(2);
}

/** Settings › Connectors' Plugins group and its lines: name, the line under it, and what ends the line. */
const pluginsGroup = () => screen().getByRole("region", { name: "Plugins" });
const pluginLines = () =>
  [...pluginsGroup().querySelectorAll<HTMLElement>(".store-item")].map((li) => {
    const who = li.querySelector(".store-who");
    const action = [...li.children].find((el) => el.tagName === "BUTTON" && !el.classList.contains("store-item__open"));
    return [
      li.querySelector(".store-item__text b")?.textContent,
      li.querySelector(".store-item__text small")?.textContent,
      who
        ? [...who.childNodes]
            .filter((n) => n.nodeType === 3)
            .map((n) => n.textContent)
            .join("")
        : action?.textContent,
    ];
  });
const pluginLine = (name: string) =>
  [...pluginsGroup().querySelectorAll<HTMLElement>(".store-item")].find(
    (li) => li.querySelector(".store-item__text b")?.textContent === name,
  ) as HTMLElement;

const settings = async (api: ApiClient) => {
  const app = await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  return app;
};
const store = async (api: ApiClient, plugin: string) => {
  const app = await renderApp(`/org/${ORG_ID}/connectors?service=${encodeURIComponent(`plugin:${plugin}`)}`, { api });
  await settle(8);
  return app;
};

describe("Settings › Connectors: the Plugins group (ADR 0280)", () => {
  test("a colleague's sign-in under way is theirs to finish: its state and agent, no Continue", async () => {
    const { api } = withPlugins([
      installOf({
        id: "pi-wa",
        plugin: "whatsapp",
        agentId: ADA_ID,
        status: "waiting",
        step: "scan",
        installedByUserId: "u-lia",
      }),
    ]);
    await settings(api);
    expect(pluginLines()).toEqual([["WhatsApp", "Instalando", "Ada"]]);
    // Remove stays: the way out when that person is away.
    await click(pluginLine("WhatsApp").querySelector(".store-item__open") as HTMLElement);
    expect(button(dialogNamed("WhatsApp na Ada"), "Remover")).toBeTruthy();
  });

  test("a colleague's whose code ran out is installed again from the start by who manages it", async () => {
    const { api, fake } = withPlugins([
      installOf({
        id: "pi-wa",
        plugin: "whatsapp",
        agentId: ADA_ID,
        status: "waiting",
        step: "scan",
        detail: { expired: true },
        installedByUserId: "u-lia",
      }),
    ]);
    await settings(api);
    expect(pluginLines()).toEqual([["WhatsApp", "O login não terminou.", "Conectar de novo"]]);
    await click(button(pluginLine("WhatsApp"), "Conectar de novo"));
    await settle(4);
    expect(installsCalled(fake)).toEqual([{ plugin: "whatsapp", agentId: ADA_ID }]);
  });

  test("nothing installed: no Plugins group", async () => {
    const { api } = withPlugins();
    await settings(api);
    expect(screen().getByRole("heading", { name: "Conectados" })).toBeTruthy();
    expect(screen().queryByRole("region", { name: "Plugins" })).toBeNull();
  });

  test("a line per install with its account and state in words, then its agent or what the person does next; Remove asks first", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { api, fake } = withPlugins([
      installOf({
        id: "pi-wa",
        plugin: "whatsapp",
        agentId: ADA_ID,
        status: "ready",
        step: null,
        account: "+1 555 0100",
        version: "0.27.0",
      }),
      installOf({
        id: "pi-x",
        plugin: "x-api",
        agentId: ATLAS_ID,
        status: "waiting",
        step: "signIn",
        detail: { url: X_PAGE, callbackUrl: X_CALLBACK },
      }),
      installOf({
        id: "pi-tg",
        plugin: "telegram",
        agentId: ADA_ID,
        status: "installing",
        step: "check",
        machine: null,
      }),
      installOf({
        id: "pi-asc",
        plugin: "app-store-connect",
        agentId: ATLAS_ID,
        status: "broken",
        step: null,
        account: "Acme Rockets",
        error: "signed_out",
      }),
      installOf({ id: "pi-gp", plugin: "google-play", agentId: ADA_ID, status: "failed", error: "program_checksum" }),
    ]);
    await settings(api);
    expect(pluginLines()).toEqual([
      ["WhatsApp", "+1 555 0100 · Em dia", "Ada"],
      ["X API", "Esperando você", "Continuar"],
      ["Telegram", "Instalando", "Continuar"],
      ["App Store Connect", "A conta saiu: entre de novo.", "Conectar de novo"],
      [
        "Google Play Console",
        "O arquivo baixado não bateu com a versão conferida, então não foi instalado.",
        "Conectar de novo",
      ],
    ]);
    // What needs the person is in the warn tone; what goes on by itself isn't.
    expect(
      ["WhatsApp", "X API", "Telegram", "App Store Connect"].map((n) => !!pluginLine(n).querySelector(".plugin-warn")),
    ).toEqual([false, true, false, true]);

    // A line opens the plugin: its agent, computer and version, and Remove.
    await click(pluginLine("WhatsApp").querySelector(".store-item__open") as HTMLElement);
    let details = dialogNamed("WhatsApp na Ada");
    expect(details.textContent).toContain("+1 555 0100 · Em dia");
    expect(stripOf(details)).toEqual([
      ["Agente", "Ada"],
      ["Computador", "mac-mini"],
      ["Versão", "0.27.0"],
    ]);
    // Remove asks once, in the same dialog, saying what goes; Cancel goes back.
    await click(button(details, "Remover"));
    details = dialogNamed("Remover WhatsApp da Ada?");
    expect(details.textContent).toContain(
      "O programa sai do computador, a conta é desconectada e as chaves saem do Cofre.",
    );
    expect(stripOf(details)).toEqual([]);
    expect(fake.calls).toEqual([]);
    await click(button(details, "Cancelar"));
    details = dialogNamed("WhatsApp na Ada");
    await click(button(details, "Remover"));
    await click(button(dialogNamed("Remover WhatsApp da Ada?"), "Remover"));
    await settle(6);
    expect(fake.calls).toEqual([["remove", "pi-wa"]]);
    expect(toasts()).toContain("WhatsApp removido da Ada.");
    expect(noDialog()).toBe(true);
    expect(pluginLines().map(([name]) => name)).toEqual([
      "X API",
      "Telegram",
      "App Store Connect",
      "Google Play Console",
    ]);

    // One that stopped says why, and shows no version it never got.
    await click(pluginLine("App Store Connect").querySelector(".store-item__open") as HTMLElement);
    details = dialogNamed("App Store Connect no Atlas");
    expect(details.textContent).toContain("A conta saiu: entre de novo.");
    expect(stripOf(details)).toEqual([
      ["Agente", "Atlas"],
      ["Computador", "mac-mini"],
    ]);
    await click(button(details, "Pronto"));
    expect(noDialog()).toBe(true);

    // Continue picks the install up where it waits: X's page as a link, never opened by itself from here.
    await click(button(pluginLine("X API"), "Continuar"));
    await settle(4);
    const flow = dialogNamed("X API no Atlas");
    expect(flow.textContent).toContain("Entre no X com a conta que o agente vai usar e permita o app.");
    expect(within(flow).getByRole("link", { name: "Continuar no X" }).getAttribute("href")).toBe(X_PAGE);
    expect(noteOf(flow)).toBe("Segue sozinho quando você permitir na página do serviço.");
    expect(left).toEqual([]);
    // Closing leaves it going: nothing removed.
    await click(within(flow).getAllByRole("button", { name: "Fechar" })[0] as HTMLElement);
    expect(noDialog()).toBe(true);
    expect(fake.calls).toEqual([["remove", "pi-wa"]]);
  });

  test("Reconnect on a broken App Store Connect: its three fields, Connect once all are there, the key stays on the server; done says what the agent sees", async () => {
    const { api, fake } = withPlugins([
      installOf({
        id: "pi-asc",
        plugin: "app-store-connect",
        agentId: ATLAS_ID,
        status: "broken",
        step: null,
        error: "signed_out",
      }),
    ]);
    fake.onInstall = () => ({ status: "ready", step: null, account: "Acme Rockets, Acme Lite", version: "7.16.0" });
    await settings(api);
    await click(button(pluginLine("App Store Connect"), "Conectar de novo"));
    await settle(4);
    const flow = dialogNamed("App Store Connect no Atlas");
    expect(flow.textContent).toContain("Usuários e acesso\u00a0›\u00a0Integrações");
    const connect = button(flow, "Conectar");
    expect(isOff(connect)).toBe(true);
    // A key the server signs with never reaches the computer.
    expect(flow.querySelector(".plugin-lock")?.textContent).toBe("A chave fica no Cofre e só o servidor usa.");
    const file = fileInput(flow);
    expect([file.getAttribute("aria-label"), file.getAttribute("accept")]).toEqual(["Arquivo da chave (.p8)", ".p8"]);
    expect(button(flow, "Escolher arquivo")).toBeTruthy();

    await type(field(flow, "ID do emissor"), "00000000-0000-4000-8000-0000000000c1");
    await type(field(flow, "ID da chave"), "   ");
    const key = `-----BEGIN ${KEY_LABEL}-----\nAcmeKey0001\n-----END ${KEY_LABEL}-----\n`;
    await choose(file, [new File([key], "AuthKey_ACME123456.p8")]);
    await settle(4);
    // The file shows by name and size, to change; a blank ID still holds Connect.
    expect(flow.querySelector<HTMLInputElement>(".file-field input")?.value).toBe("AuthKey_ACME123456.p8");
    expect(button(flow, "Trocar")).toBeTruthy();
    expect(isOff(connect)).toBe(true);
    await type(field(flow, "ID da chave"), "ACME123456");
    expect(isOff(connect)).toBe(false);
    await click(connect);
    await settle(6);
    expect(installsCalled(fake)).toEqual([
      {
        plugin: "app-store-connect",
        agentId: ATLAS_ID,
        values: { issuerId: "00000000-0000-4000-8000-0000000000c1", keyId: "ACME123456", privateKey: key },
      },
    ]);
    const done = dialogNamed("App Store Connect conectado");
    expect(done.textContent).toContain(
      "Atlas vê os seus apps: Acme Rockets, Acme Lite. Enviar para revisão e publicar pedem você.",
    );
    await click(button(done, "Pronto"));
    await settle(4);
    expect(noDialog()).toBe(true);
    expect(pluginLines()).toEqual([["App Store Connect", "Acme Rockets, Acme Lite · Em dia", "Atlas"]]);
  });
});

describe("the app store: plugins (ADR 0280)", () => {
  test("each plugin is an entry with its kind beside its name, in its own category; X API leads the features", async () => {
    const { api } = withPlugins([
      installOf({
        id: "pi-wa",
        plugin: "whatsapp",
        agentId: ADA_ID,
        status: "ready",
        step: null,
        account: "+1 555 0100",
      }),
    ]);
    await settings(api);
    const page = await openStore();
    const hero = page.querySelector(".store-hero") as HTMLElement;
    expect(hero.querySelector(".store-open")?.textContent).toBe("X API");
    expect(hero.querySelector(".store-kind__text")?.textContent).toBe("Plugin");
    // No eyebrow on a featured card: the tab says they are featured.
    expect(hero.querySelector(".store-kicker")).toBeNull();
    const tabs = within(within(page).getByRole("navigation", { name: "Categorias" }));
    const rows = () =>
      [...page.querySelectorAll(".store-rows .store-item")].map((li) => [
        li.querySelector(".store-item__text b")?.textContent,
        li.querySelector(".store-kind__text")?.textContent,
        li.querySelector(".store-state")?.textContent ?? null,
      ]);
    await click(tabs.getByRole("button", { name: "Publicar apps" }));
    expect(rows()).toEqual([
      ["App Store Connect", "Plugin", null],
      ["Google Play Console", "Plugin", null],
    ]);
    // On an agent already: connected, as a connection is.
    await click(tabs.getByRole("button", { name: "Mensagens" }));
    expect(rows()).toEqual([
      ["WhatsApp", "Plugin", "Conectado"],
      ["Telegram", "Plugin", null],
    ]);
    await click(tabs.getByRole("button", { name: "Desenvolvimento" }));
    const development = rows();
    expect(development).toContainEqual(["T3 Code", "MCP", null]);
    expect(development.filter(([, kind]) => kind !== "MCP")).toEqual([
      ["Orca", "Computador", null],
      ["Maestri", "Computador", null],
    ]);
  });

  test("WhatsApp: what to know first, an agent without it, then the program, a code to scan or to type, a new code, linked and done", async () => {
    const { api, fake } = withPlugins([
      installOf({
        id: "pi-wa",
        plugin: "whatsapp",
        agentId: ADA_ID,
        status: "ready",
        step: null,
        account: "+1 555 0100",
      }),
    ]);
    const { services } = await settings(api);
    let page = await openService(await openStore(), "WhatsApp");
    expect(page.querySelector(".plugin-notice b")?.textContent).toBe("Não é um app oficial do WhatsApp");
    expect(page.querySelector(".plugin-notice__text")?.textContent).toBe(
      "O WhatsApp pode desconectar ou até bloquear números que usam programas assim.",
    );
    // No WhatsApp Business connector on this server: no way there.
    expect(page.querySelector(".plugin-notice__other")).toBeNull();
    expect(
      [...page.querySelectorAll(".store-caps li")].map((li) => [li.textContent, li.hasAttribute("data-asks")]),
    ).toEqual([
      ["Ler e buscar as suas conversas e grupos", false],
      ["Baixar fotos, áudios e arquivos que chegaram", false],
      ["Achar o que ainda espera resposta", false],
      ["Enviar mensagem sempre pede sua aprovação", true],
    ]);
    expect(page.textContent).toContain("Você vai precisar");
    // Ada has it: Atlas comes first; picking Ada says so in the words.
    expect(within(page).getByRole("combobox", { name: "Agente" }).textContent).toContain("Atlas");
    expect(page.textContent).toContain("O que o Atlas poderá fazer");
    await pickAgent(page, "Ada");
    page = service("WhatsApp");
    expect(button(page, "Instalar na Ada")).toBeTruthy();
    expect(page.textContent).toContain("O que a Ada poderá fazer");
    await pickAgent(page, "Atlas");
    page = service("WhatsApp");

    // Nothing to fill in: Install starts it.
    await click(button(page, "Instalar no Atlas"));
    await settle(6);
    expect(installsCalled(fake)).toEqual([{ plugin: "whatsapp", agentId: ATLAS_ID }]);
    const id = fake.installs.at(-1)?.id as string;
    let flow = dialogNamed("WhatsApp no Atlas");
    expect(stepsOf(flow)).toBe("Passo 1 de 3 · Instalando no computador");
    // The phone's steps show already, to open WhatsApp meanwhile.
    expect(flow.textContent).toContain("Enquanto isso, no celular:");
    expect([...flow.querySelectorAll(".machine-pair__steps li")].map((li) => li.textContent)).toEqual([
      "Abra o WhatsApp no celular.",
      "Toque em Aparelhos conectados, nas configurações ou no menu ⋮.",
      "Toque em Conectar um aparelho e aponte a câmera para o código.",
    ]);
    expect(noteOf(flow)).toBe("O código aparece aqui em alguns segundos.");

    await advance(services, fake, id, { status: "waiting", step: "scan" });
    flow = dialogNamed("WhatsApp no Atlas");
    expect(stepsOf(flow)).toBe("Passo 2 de 3 · Gerando o código");

    await advance(services, fake, id, { detail: { qr: QR } });
    flow = dialogNamed("WhatsApp no Atlas");
    expect(within(flow).getByRole("img", { name: "Código para ler com o WhatsApp" })).toBeTruthy();
    expect(noteOf(flow)).toBe("Segue sozinho quando o celular ler o código.");

    // By the phone's number: a code to type on the phone instead.
    await click(button(flow, "Conectar pelo número de telefone"));
    expect(flow.textContent).toContain("Para quando o WhatsApp está neste mesmo celular, ou sem câmera.");
    const make = button(flow, "Gerar o código");
    expect(isOff(make)).toBe(true);
    await type(field(flow, "Número do WhatsApp"), "+1 555 0101");
    expect(isOff(make)).toBe(false);
    await click(make);
    await settle(4);
    expect(fake.calls.at(-1)).toEqual(["restart", id, { phone: "+1 555 0101" }]);
    flow = dialogNamed("WhatsApp no Atlas");
    expect(within(flow).getByRole("status").textContent).toBe("Gerando o código");
    await advance(services, fake, id, { detail: { phone: "+1 555 0101", code: "abcd-1234" } });
    flow = dialogNamed("WhatsApp no Atlas");
    const pair = within(flow).getByRole("img", { name: "Código para digitar no celular: ABCD1234" });
    expect([...pair.querySelectorAll("span:not([aria-hidden])")].map((s) => s.textContent)).toEqual(["ABCD", "1234"]);
    expect(noteOf(flow)).toBe("Segue sozinho quando o celular aceitar.");

    // Back to the code to scan: a new one, without the number.
    await click(button(flow, "Voltar ao código"));
    await settle(4);
    expect(fake.calls.at(-1)).toEqual(["restart", id, {}]);
    await advance(services, fake, id, { detail: { qr: QR } });
    flow = dialogNamed("WhatsApp no Atlas");
    expect(within(flow).getByRole("img", { name: "Código para ler com o WhatsApp" })).toBeTruthy();

    // It ran out: another on a press.
    await advance(services, fake, id, { detail: { expired: true } });
    flow = dialogNamed("WhatsApp no Atlas");
    expect(flow.textContent).toContain("O código venceu.");
    await click(button(flow, "Gerar outro código"));
    await settle(4);
    expect(fake.calls.at(-1)).toEqual(["restart", id, {}]);

    // The phone linked it: the last step, the recent chats on their way.
    await advance(services, fake, id, { status: "installing", step: "scan", detail: { linked: true } });
    flow = dialogNamed("WhatsApp no Atlas");
    expect(stepsOf(flow)).toBe("Passo 3 de 3 · Conferindo a conta");
    expect(flow.textContent).toContain("Conectado. Trazendo as conversas recentes…");

    await advance(services, fake, id, { status: "ready", step: null, account: "+1 555 0101", detail: {} });
    const done = dialogNamed("WhatsApp conectado");
    expect(done.textContent).toContain(
      "Atlas já lê o WhatsApp de +1 555 0101. As conversas recentes chegam em alguns minutos, e enviar pede você.",
    );
    await click(button(done, "Pronto"));
    expect(noDialog()).toBe(true);
    expect(fake.calls.some((c) => c[0] === "remove")).toBe(false);
  });

  test("a refusal before there is an install is said in the flow, once; Try again sends again; Cancel removes what started", async () => {
    const { api, fake } = withPlugins();
    fake.onInstall = () => {
      throw new ApiError(409, "plugin.computer_offline", "The computer is offline", { computer: "mac-mini" });
    };
    await store(api, "whatsapp");
    await click(button(service("WhatsApp"), "Instalar na Ada"));
    await settle(6);
    let flow = dialogNamed("WhatsApp na Ada");
    expect(alertOf(flow)).toBe("mac-mini está desligado. Ligue e tente de novo.");
    // Said in the flow, not again in a toast.
    expect(toasts()).toEqual([]);
    expect(noteOf(flow)).toBeNull();

    fake.onInstall = () => ({});
    await click(button(flow, "Tentar de novo"));
    await settle(6);
    expect(installsCalled(fake)).toEqual([
      { plugin: "whatsapp", agentId: ADA_ID },
      { plugin: "whatsapp", agentId: ADA_ID },
    ]);
    flow = dialogNamed("WhatsApp na Ada");
    expect(alertOf(flow)).toBeNull();
    expect(stepsOf(flow)).toBe("Passo 1 de 3 · Instalando no computador");
    const id = fake.installs.at(-1)?.id as string;
    await click(button(flow, "Cancelar"));
    await settle(4);
    expect(fake.calls.at(-1)).toEqual(["remove", id]);
    expect(fake.installs).toEqual([]);
    expect(noDialog()).toBe(true);
  });

  test("X API: the address its app allows, both keys first, a refusal said in the form, sending shown, X's page opened once", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { api, fake } = withPlugins();
    const x: ConnectorDef = {
      ...(CATALOG.connectors.find((d) => d.id === "drive") as ConnectorDef),
      id: "x",
      label: "X",
      category: "social",
      description: "Posts, mentions and DMs on X.",
      serverUrl: "https://backend.composio.dev/api/v3.1/toolkits/twitter",
      iconUrl: "/connectors/x.svg",
      brandColor: null,
    };
    api.connectors.catalog = async () => ({ ...CATALOG, connectors: [...CATALOG.connectors, x] });
    const { router, services } = await store(api, "x-api");
    let page = service("X API");
    expect(page.querySelector(".plugin-notice b")?.textContent).toBe("Usa os créditos da sua conta no X");
    // The store's other way to X: its connector, with the use included.
    await click(button(page, "Ver o X por MCP, com uso incluído"));
    await settle(4);
    expect(service("X")).toBeTruthy();
    await act(() =>
      router.navigate({
        to: "/org/$orgId/connectors",
        params: { orgId: ORG_ID },
        search: { service: "plugin:x-api" },
      }),
    );
    await settle(4);
    page = service("X API");
    await click(button(page, "Instalar na Ada"));
    await settle(4);

    const flow = dialogNamed("X API na Ada");
    // The address the person's X app must allow, to copy.
    expect(flow.querySelector<HTMLInputElement>(".plugin-copy input")?.value).toBe(X_CALLBACK);
    expect(flow.textContent).toContain("URI de redirecionamento");
    expect(flow.querySelector(".plugin-lock")?.textContent).toBe(
      "A chave fica no Cofre e vai para o computador da Ada como segredo: só o programa lê.",
    );
    const send = button(flow, "Continuar no X");
    expect(isOff(send)).toBe(true);
    expect(field(flow, "Chave secreta do cliente").type).toBe("password");
    await type(field(flow, "ID do cliente"), "acme-client-0001");
    expect(isOff(send)).toBe(true);
    await type(field(flow, "Chave secreta do cliente"), "   ");
    expect(isOff(send)).toBe(true);
    await type(field(flow, "Chave secreta do cliente"), "acme-secret-0123456789abcdef");
    expect(isOff(send)).toBe(false);

    // The server refuses a key: the form says so and keeps what was typed.
    fake.onInstall = () => {
      throw new ApiError(400, "plugin.field_wrong", "A field doesn't fit", { field: "clientId" });
    };
    await click(send);
    await settle(4);
    expect(alertOf(flow)).toBe("Um dos campos não parece certo. Confira e tente de novo.");
    expect(toasts()).toEqual([]);
    expect(field(flow, "ID do cliente").value).toBe("acme-client-0001");
    expect(fake.installs).toEqual([]);

    // Sending again: the button shows it is at it until the server answers.
    let answer: (made: Partial<PluginInstall>) => void = () => {};
    fake.onInstall = () =>
      new Promise<Partial<PluginInstall>>((resolve) => {
        answer = resolve;
      });
    await click(send);
    await settle(2);
    expect([send.getAttribute("aria-busy"), isOff(send)]).toEqual(["true", true]);
    expect(alertOf(flow)).toBeNull();
    await act(async () => answer({}));
    await settle(6);
    const keysSent = { clientId: "acme-client-0001", clientSecret: "acme-secret-0123456789abcdef" };
    expect(installsCalled(fake)).toEqual([
      { plugin: "x-api", agentId: ADA_ID, values: keysSent },
      { plugin: "x-api", agentId: ADA_ID, values: keysSent },
    ]);
    const id = fake.installs.at(-1)?.id as string;
    let working = dialogNamed("X API na Ada");
    expect(stepsOf(working)).toBe("Passo 1 de 4 · Instalando no computador");
    expect(noteOf(working)).toBe("Segue sozinho. Pode fechar esta janela.");
    expect(left).toEqual([]);

    // X's page opens by itself once it's ready, for who just sent the keys from here; once.
    await advance(services, fake, id, { status: "waiting", step: "signIn", detail: { callbackUrl: X_CALLBACK } });
    working = dialogNamed("X API na Ada");
    expect(stepsOf(working)).toBe("Passo 3 de 4 · Entrando na conta");
    await advance(services, fake, id, { detail: { url: X_PAGE, callbackUrl: X_CALLBACK } });
    expect(left).toEqual([X_PAGE]);
    await advance(services, fake, id, { updatedAt: "2026-12-01T12:00:05.000Z" });
    expect(left).toEqual([X_PAGE]);
    working = dialogNamed("X API na Ada");
    expect(within(working).getByRole("link", { name: "Continuar no X" }).getAttribute("href")).toBe(X_PAGE);

    // The page ran out: a new one on a press.
    await advance(services, fake, id, { detail: { expired: true, callbackUrl: X_CALLBACK } });
    working = dialogNamed("X API na Ada");
    expect(working.textContent).toContain("A página de login venceu.");
    await click(button(working, "Entrar de novo"));
    await settle(4);
    expect(fake.calls.at(-1)).toEqual(["restart", id, {}]);
  });

  test("back from X's page: the install its person started picks up in the store, someone else's doesn't; done says as whom", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const waiting = (by: string) =>
      installOf({
        id: "pi-x",
        plugin: "x-api",
        agentId: ADA_ID,
        status: "waiting",
        step: "signIn",
        detail: { url: X_PAGE, callbackUrl: X_CALLBACK },
        installedByUserId: by,
      });
    const other = withPlugins([waiting("u-joao")]);
    await store(other.api, "x-api");
    // João's install: the store page, no flow over it.
    expect(service("X API")).toBeTruthy();
    expect(screen().queryByRole("dialog", { name: "X API na Ada" })).toBeNull();
    cleanup();

    const { api, fake } = withPlugins([waiting("u-walter")]);
    const { router, services } = await store(api, "x-api");
    const flow = dialogNamed("X API na Ada");
    expect(flow.textContent).toContain("Entre no X com a conta que o agente vai usar e permita o app.");
    // Not opened again by itself: the person just came back from there.
    expect(left).toEqual([]);
    expect(router.state.location.search).toEqual({});
    expect(document.querySelector(".store-dialog")).toBeNull();

    await advance(services, fake, "pi-x", { status: "ready", step: null, account: "@acme", detail: {} });
    const done = dialogNamed("X API conectado");
    expect(done.textContent).toContain(
      "Ada usa o X como @acme, com os créditos do app de vocês. Postar, responder e mandar DM pedem você.",
    );
  });

  test("Google Play: the key file read where it is (one too big refused), the address to invite, then the API to turn on; a stop says why", async () => {
    const native = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    let clip = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          clip = text;
        },
      },
    });
    try {
      const { api, fake } = withPlugins();
      fake.onInstall = () => ({ status: "waiting", step: "ask", detail: { email: PLAY_EMAIL, need: "invite" } });
      const { services } = await store(api, "google-play");
      await click(button(service("Google Play Console"), "Instalar na Ada"));
      await settle(4);
      let flow = dialogNamed("Google Play Console na Ada");
      const send = button(flow, "Continuar");
      expect(isOff(send)).toBe(true);
      const file = fileInput(flow);
      expect([file.getAttribute("aria-label"), file.getAttribute("accept")]).toEqual([
        "Chave da conta de serviço (.json)",
        ".json",
      ]);

      // Over the field's size: refused where it is, nothing kept.
      await choose(file, [new File(["x".repeat(8193)], "big.json")]);
      await settle(4);
      expect(flow.textContent).toContain("Esse arquivo é grande demais para ser a chave pedida.");
      expect(flow.querySelector(".file-field input[readonly]")).toBeNull();
      expect(isOff(send)).toBe(true);

      const json = JSON.stringify({ type: "service_account", project_id: "acme-play", client_email: PLAY_EMAIL });
      await choose(fileInput(flow), [new File([json], "acme-play.json")]);
      await settle(4);
      expect(flow.querySelector<HTMLInputElement>(".file-field input")?.value).toBe("acme-play.json");
      expect(flow.textContent).not.toContain("Esse arquivo é grande demais");
      // The address to invite, as soon as the key is read: Play Console can take it meanwhile.
      expect(flow.querySelector<HTMLInputElement>(".plugin-copy input")?.value).toBe(PLAY_EMAIL);
      expect(flow.textContent).toContain(
        "Em Usuários e permissões\u00a0›\u00a0Convidar novos usuários, com acesso aos apps de que a Ada vai cuidar.",
      );
      expect(flow.querySelector(".plugin-lock")?.textContent).toBe(
        "A chave fica no Cofre e vai para o computador da Ada como segredo: só o programa lê.",
      );
      expect(isOff(send)).toBe(false);
      await click(send);
      await settle(6);
      expect(installsCalled(fake)).toEqual([
        { plugin: "google-play", agentId: ADA_ID, values: { serviceAccount: json } },
      ]);
      const id = fake.installs.at(-1)?.id as string;

      // Waiting for the invitation: the address to copy, the agent checking by itself.
      flow = dialogNamed("Google Play Console na Ada");
      expect(flow.querySelector<HTMLInputElement>(".plugin-copy input")?.value).toBe(PLAY_EMAIL);
      expect(within(flow).getByRole("status").textContent).toBe("Esperando o convite. Ada confere sozinha.");
      expect(noteOf(flow)).toBe("Segue sozinho quando o convite chegar.");
      await click(button(flow, "Copiar"));
      await settle(2);
      expect(clip).toBe(PLAY_EMAIL);

      // Invited, but the reporting API is off: the step left, and where to turn it on.
      await advance(services, fake, id, { detail: { email: PLAY_EMAIL, need: "api", apiLink: PLAY_API } });
      flow = dialogNamed("Google Play Console na Ada");
      expect(flow.textContent).toContain(
        "Falta um passo: ligar a API Google Play Developer Reporting no projeto da conta de serviço.",
      );
      const open = within(flow).getByRole("link", { name: "Abrir no Google Cloud" });
      expect([open.getAttribute("href"), open.getAttribute("target")]).toEqual([PLAY_API, "_blank"]);
      expect(flow.querySelector(".plugin-copy")).toBeNull();
      expect(within(flow).getByRole("status").textContent).toBe("Esperando a API. Ada confere sozinha.");
      expect(noteOf(flow)).toBe("Segue sozinho quando a API estiver ligada.");

      // It stopped: why, in words, and the program's own words folded under them.
      await advance(services, fake, id, {
        status: "failed",
        step: "check",
        error: "check_failed",
        detail: { said: "Error 403: The caller does not have permission" },
      });
      flow = dialogNamed("Google Play Console na Ada");
      expect(alertOf(flow)).toBe("A conta não respondeu. Confira a chave e o acesso e tente de novo.");
      const said = flow.querySelector("details") as HTMLElement;
      expect(said.querySelector("summary")?.textContent).toBe("O que o programa disse");
      expect(said.querySelector(".plugin-said")?.textContent).toBe("Error 403: The caller does not have permission");
      // Trying again starts from the key file.
      await click(button(flow, "Tentar de novo"));
      await settle(4);
      flow = dialogNamed("Google Play Console na Ada");
      expect(isOff(button(flow, "Continuar"))).toBe(true);
      expect(button(flow, "Escolher arquivo")).toBeTruthy();
    } finally {
      if (native) Object.defineProperty(navigator, "clipboard", native);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  test("Telegram: the bot's token, then done with the bot's link to share", async () => {
    const { api, fake } = withPlugins();
    fake.onInstall = () => ({
      status: "ready",
      step: null,
      account: "@acme_bot",
      machine: null,
      detail: { link: "https://t.me/acme_bot" },
    });
    await store(api, "telegram");
    const page = service("Telegram");
    expect(page.querySelector(".plugin-notice")).toBeNull();
    await click(button(page, "Instalar na Ada"));
    await settle(4);
    const flow = dialogNamed("Telegram na Ada");
    const father = within(flow).getByRole("link", { name: "Abrir o @BotFather" });
    expect([father.getAttribute("href"), father.getAttribute("target")]).toEqual(["https://t.me/BotFather", "_blank"]);
    // A bot's token is the server's alone.
    expect(flow.querySelector(".plugin-lock")?.textContent).toBe("A chave fica no Cofre e só o servidor usa.");
    const connect = button(flow, "Conectar");
    expect(isOff(connect)).toBe(true);
    const token = field(flow, "Token do bot");
    expect(token.type).toBe("password");
    await type(token, BOT_TOKEN);
    expect(isOff(connect)).toBe(false);
    await click(connect);
    await settle(6);
    expect(installsCalled(fake)).toEqual([{ plugin: "telegram", agentId: ADA_ID, values: { token: BOT_TOKEN } }]);
    const done = dialogNamed("Telegram conectado");
    expect(done.textContent).toContain(
      "O @acme_bot já fala com a Ada. Quem escrever para ele vira uma conversa aqui, e as respostas pedem você.",
    );
    expect(done.textContent).toContain("O link do bot");
    expect(done.querySelector<HTMLInputElement>(".plugin-copy input")?.value).toBe("https://t.me/acme_bot");
  });

  test("HeyGen: the program, then a code to type on HeyGen's own page, never a terminal; a new code once it runs out; done in one line", async () => {
    const native = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    let clip = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          clip = text;
        },
      },
    });
    try {
      const sockets = fakeSockets();
      const { api, fake } = withPlugins();
      const { services } = await renderApp(`/org/${ORG_ID}/connectors?service=${encodeURIComponent("plugin:heygen")}`, {
        api,
        createSocket: sockets.factory,
      });
      await settle(8);
      const page = service("HeyGen");
      // Nothing to warn about first: HeyGen is the person's own account.
      expect(page.querySelector(".plugin-notice")).toBeNull();
      expect(page.textContent).toContain(
        "Uma conta do HeyGen. Você entra uma vez, digitando um código no site do HeyGen.",
      );
      expect(
        [...page.querySelectorAll(".store-caps li")].map((li) => [li.textContent, li.hasAttribute("data-asks")]),
      ).toEqual([
        ["Criar vídeos com avatar a partir de um roteiro ou de uma ideia", false],
        ["Usar os seus avatares, vozes, estilos e modelos", false],
        ["Achar os seus vídeos e baixar para compartilhar", false],
        ["Criar, mudar ou apagar qualquer coisa no HeyGen sempre pede sua aprovação", true],
      ]);

      // Nothing to fill in: Install starts it.
      await click(button(page, "Instalar na Ada"));
      await settle(6);
      expect(installsCalled(fake)).toEqual([{ plugin: "heygen", agentId: ADA_ID }]);
      const id = fake.installs.at(-1)?.id as string;
      let flow = dialogNamed("HeyGen na Ada");
      expect(stepsOf(flow)).toBe("Passo 1 de 3 · Instalando no computador");

      // The program asks HeyGen for a code: the agent at work until it comes.
      await advance(services, fake, id, { status: "waiting", step: "device", detail: {} });
      flow = dialogNamed("HeyGen na Ada");
      expect(stepsOf(flow)).toBe("Passo 2 de 3 · Entrando com um código");
      expect(noteOf(flow)).toBe("O código aparece aqui em alguns segundos.");

      // The code, large, to type on HeyGen's page, which opens in a tab of its own.
      await advance(services, fake, id, { detail: { url: HEYGEN_PAGE, code: "WXYZ-2345" } });
      flow = dialogNamed("HeyGen na Ada");
      expect(flow.textContent).toContain("Abra o HeyGen, entre na conta que a Ada vai usar e digite este código.");
      const pair = within(flow).getByRole("img", { name: "Código para digitar no HeyGen: WXYZ2345" });
      expect([...pair.querySelectorAll("span:not([aria-hidden])")].map((s) => s.textContent)).toEqual(["WXYZ", "2345"]);
      const open = within(flow).getByRole("link", { name: "Abrir o HeyGen" });
      expect([open.getAttribute("href"), open.getAttribute("target")]).toEqual([HEYGEN_PAGE, "_blank"]);
      expect(noteOf(flow)).toBe("Segue sozinho quando você digitar o código.");
      // Copy takes the code as HeyGen wrote it, and opening the page copies it too, to paste there.
      await click(button(flow, "Copiar"));
      await settle(2);
      expect(clip).toBe("WXYZ-2345");
      expect(button(flow, "Copiado")).toBeTruthy();
      clip = "";
      await click(open);
      await settle(2);
      expect(clip).toBe("WXYZ-2345");

      // It ran out: another on a press.
      await advance(services, fake, id, { detail: { expired: true } });
      flow = dialogNamed("HeyGen na Ada");
      expect(flow.textContent).toContain("O código venceu.");
      await click(button(flow, "Gerar outro código"));
      await settle(4);
      expect(fake.calls.at(-1)).toEqual(["restart", id, {}]);

      // Signed in: done, in one line, as whom.
      await advance(services, fake, id, {
        status: "ready",
        step: null,
        account: "ada@example.com",
        version: "0.13.0",
        detail: {},
      });
      const done = dialogNamed("HeyGen conectado");
      expect(done.querySelector(".cflow__text")?.textContent).toBe(
        "Ada já cria vídeos no HeyGen na conta ada@example.com.",
      );
      expect(done.querySelector(".plugin-lock")).toBeNull();
      await click(button(done, "Pronto"));
      expect(noDialog()).toBe(true);
      expect(fake.calls.some((c) => c[0] === "remove")).toBe(false);
      // No terminal at any point.
      expect(sockets.sockets.some((s) => s.url.includes("/api/terminal"))).toBe(false);
    } finally {
      if (native) Object.defineProperty(navigator, "clipboard", native);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});
