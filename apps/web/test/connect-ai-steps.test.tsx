import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type {
  Agent,
  AgentBrain,
  AgentBrainLine,
  AiAccounts,
  AiComputer,
  ComputerSetup,
  Machine,
  MachineAccount,
} from "@agenteschat/client";
import { ApiError, applyMachineEvent, keys } from "@agenteschat/client";
import { LOGIN_RECONNECT_MS } from "@agenteschat/client/lib/machines";
import { LOGIN_PER_AGENT } from "@agenteschat/client/lib/plans";
import { en } from "@agenteschat/i18n";
import { icons } from "@agenteschat/ui";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { aiSelect, chooseAi, closeAiSelect, openAiSelect } from "./ai-picker";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  fakeAgentBrain,
  fakeMachinesOf,
  meAsAdmin,
  ORG_ID,
  seedState,
} from "./fake-api";
import { hintOf, shownText } from "./hint";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
/**
 * The key or code a panel is sending, sealed and gone: sealing is WebCrypto, which runs off the JS thread, so on a
 * loaded machine it can outlast any number of ticks.
 */
const sealed = async (panel: HTMLElement, ticks = 12) => {
  await waitFor(() => expect(shownText(panel)).not.toMatch(/Enviando (a chave|o código) a/), { timeout: 10_000 });
  await settle(ticks);
};

const MAC: AiComputer = {
  machineId: "machine_1",
  name: "MacBook",
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
};

const account = (over: Partial<MachineAccount> = {}): MachineAccount => ({
  id: "acct_new",
  kind: "claude_code",
  label: "GLM Coding",
  email: null,
  plan: null,
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: "zai",
  keyHint: "MnOp",
  ...over,
});

/** The sign-in window: the page opens it on the click, then sends it to the provider's page. */
async function withPopup(run: () => Promise<void>) {
  const realOpen = window.open;
  const opened: string[] = [];
  const popup = {
    closed: false,
    opener: {},
    location: {
      href: "",
      replace(url: string) {
        this.href = url;
      },
    },
    close: () => {},
  };
  window.open = ((url: string) => {
    opened.push(url);
    return popup;
  }) as unknown as typeof window.open;
  try {
    await run();
  } finally {
    window.open = realOpen;
  }
  return { opened, popup };
}

/**
 * Connect an AI, over Settings, for Ada (Walter's) on the MacBook, a computer someone else connected for the workspace
 * (`brain`: Ada's view; `machine`: over its row). `setup`: the workspace gets its own computer, this far.
 */
async function connect({
  computers = [MAC],
  setup,
  brain = {},
  machine = {},
  mine = [ADA_ID],
  crew = false,
  role,
  ada: adaRow,
  accounts = [],
  paired = false,
}: {
  computers?: AiComputer[];
  setup?: Partial<ComputerSetup>;
  brain?: Partial<AgentBrain>;
  machine?: Partial<Machine>;
  /** Walter's agents (a plan thinks only for its owner's). */
  mine?: string[];
  /** Ada, Atlas and Lia, all Walter's, all on the MacBook, none with an AI yet. */
  crew?: boolean;
  /** Walter's role in the workspace, when he isn't its owner ("admin": a member with the "Admin" role). */
  role?: "admin" | "member";
  /** Over Ada's row (what she thinks with, whom she replies to). */
  ada?: Partial<Agent>;
  /** Walter's accounts on the computers (`/ai-accounts`). */
  accounts?: AiAccounts["accounts"];
  /** With `setup` (the Cloud): a computer a person connected too, as without it. */
  paired?: boolean;
} = {}) {
  const state = seedState();
  const workspace = state.me?.organizations[0];
  if (role === "admin") meAsAdmin(state);
  else if (role && workspace) workspace.role = role;
  const ada = state.agents[0];
  if (crew && ada) {
    state.agents.push({ ...ada, id: LIA_ID, name: "Lia", handle: "lia" });
    mine = [ADA_ID, ATLAS_ID, LIA_ID];
  }
  // They wait for an AI: Connect is for them, whichever way it opens.
  state.aiStatus = { any: false, agents: mine.map((agentId) => ({ agentId, state: "no_ai", reason: "no_key" })) };
  for (const a of state.agents) if (mine.includes(a.id)) a.ownerUserId = "u-walter";
  if (ada && adaRow) Object.assign(ada, adaRow);
  const api = createFakeApi(state);
  const machines = fakeMachinesOf.get(api);
  if (setup) machines?.setSetup(setup);
  if (!setup || paired)
    machines?.pair({
      id: "machine_1",
      name: "MacBook",
      agents: state.agents
        .filter((a) => a.id === ADA_ID || (crew && mine.includes(a.id)))
        .map((a) => ({ id: a.id, name: a.name, handle: a.handle })),
      ...machine,
    });
  machines?.setAiAccounts({ accounts, computers });
  const viewOf = api.agents.brain;
  api.agents.brain = async (orgId, agentId) => ({ ...(await viewOf(orgId, agentId)), ownSignIn: false, ...brain });
  const { router, services } = await renderApp(`/org/${ORG_ID}/settings/keys?connect=ai`, { api });
  await settle(10);
  // The narrow dialog under the sky, whose title follows its screen; for Ada alone, on Claude's steps at once.
  const dialog = screen().getByRole("dialog");
  const choose = (name: string) => pickPlan(dialog, name);
  if (!crew) await choose("Claude");
  return { state, api, machines, dialog, choose, router, services };
}

/** The dialog's title as drawn: it follows the screen. */
const titleOf = (dialog: HTMLElement) => dialog.querySelector(".arrival-lede__title")?.textContent ?? "";

/** The choices of a new AI: back from a plan's steps, and past what the person already has. */
async function toChoices(dialog: HTMLElement) {
  for (const past of ["Voltar", "Conectar outra IA"]) {
    const button = within(dialog).queryByRole("button", { name: past });
    if (button) await click(button);
  }
}

/** A choice's row, by the name it starts with. */
const choiceOf = (dialog: HTMLElement, name: string) =>
  within(dialog).queryByRole("button", { name: new RegExp(`^${name}`) }) as HTMLElement;

/** A plan's row from the choices, "Other plan" opening the rest first when it is among them. */
async function pickPlan(dialog: HTMLElement, name: string) {
  await toChoices(dialog);
  if (!choiceOf(dialog, name)) await click(choiceOf(dialog, "Outro plano"));
  await click(choiceOf(dialog, name));
  await settle(4);
}

/** The choices with every plan in view: whether that plan's mark is dimmed (it can't sign in now). */
async function dimmedAt(dialog: HTMLElement) {
  await toChoices(dialog);
  await click(choiceOf(dialog, "Outro plano"));
  return (name: string) => choiceOf(dialog, name).closest(".ac-optrow")?.querySelector(".ac-brand--off") !== null;
}

/** The faces of a sign-in for several, one login each: whose turn, done, to come, or didn't end. */
const facesOf = (inside: HTMLElement) =>
  [...inside.querySelectorAll(".ai-strip__face")].map((li) => li.getAttribute("data-state"));

const calls = (state: ReturnType<typeof seedState>, method: string) => state.calls.filter((c) => c.method === method);

/**
 * As the server answers a move: the agent's row says what it thinks with and the AI status says it's ready, so the
 * agents a panel would open on by default change while it signs them in.
 */
function serverMoves(
  state: ReturnType<typeof seedState>,
  api: ReturnType<typeof createFakeApi>,
  brain: AgentBrainLine,
) {
  const setBrain = api.agents.setBrain;
  api.agents.setBrain = async (orgId, agentId, input) => {
    const view = await setBrain(orgId, agentId, input);
    const row = state.agents.find((a) => a.id === agentId);
    if (row) row.brain = brain;
    state.aiStatus = {
      any: true,
      agents: (state.aiStatus?.agents ?? []).map((a) => (a.agentId === agentId ? { agentId, state: "ready" } : a)),
    };
    return view;
  };
}
const GLM: AgentBrainLine = { kind: "claude_code", model: null, provider: "zai" };
const GLM_KEY = "0123456789abcdef0123456789abcdef.AbCdEfGhIjKlMnOp";

const LIA_ID = "00000000-0000-4000-8000-0000000000a3";
/** Whether an icon is drawn as `name` (its shape's first path). */
const drawnAs = (svg: Element | null | undefined, name: keyof typeof icons) =>
  svg?.querySelector("path")?.getAttribute("d") === icons[name].find(([tag]) => tag === "path")?.[1].d;
/** A stylesheet's text, its comments left out. */
const stylesheet = async (path: string) =>
  (await Bun.file(new URL(path, import.meta.url).pathname).text()).replace(/\/\*[\s\S]*?\*\//g, "");
/** The body of the first rule whose selector is `selector`, at any indent (inside a media query too). */
const ruleOf = (css: string, selector: string) =>
  css.split(new RegExp(`\\n *${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{`))[1]?.split("}")[0] ?? "";
/** A Claude plan's account, as the computer reports it once the sign-in ends. */
const claudeMax = account({ id: "acct_max", label: "Claude Max", provider: null, keyHint: null });
/** A ChatGPT plan's account: one per agent, so a sign-in that comes back as it is refused. */
const chatgptPlus = account({
  id: "acct_plus",
  kind: "codex",
  label: "ChatGPT Plus",
  provider: null,
  keyHint: null,
  email: "rafael@gmail.com",
});

describe("Conectar uma IA: which AI, then its own steps", () => {
  test("a plan that doesn't run on the computer's system says so in its row, folded or not, for the team and for one agent", async () => {
    const opt = (kind: AgentBrain["options"][number]["kind"], off = false) => ({
      kind,
      available: !off,
      models: [],
      defaultModel: null,
      ...(off ? { reason: "system" as const } : {}),
    });
    for (const crew of [true, false]) {
      const { dialog } = await connect({
        crew,
        computers: [{ ...MAC, name: "Desktop", os: "windows" }],
        brain: {
          computer: { machineId: "machine_1", name: "Desktop", online: true, os: "windows" },
          options: [
            opt("claude_code"),
            opt("codex"),
            opt("cursor", true),
            opt("opencode"),
            opt("grok", true),
            opt("antigravity", true),
          ],
        },
      });
      await toChoices(dialog);
      const row = (name: string) => choiceOf(dialog, name).closest(".ac-optrow") as HTMLElement;
      expect(shownText(row("Outro plano"))).toContain("Gemini, Grok e Cursor ainda não rodam no Windows");
      await click(choiceOf(dialog, "Outro plano"));
      for (const name of ["Gemini", "Grok", "Cursor"])
        expect(shownText(row(name))).toBe(`${name}Ainda não roda no Windows`);
      expect(shownText(row("Claude"))).not.toContain("Windows");
      cleanup();
    }
  });

  test("one agent: a plan's steps alone, named by the dialog, the sign-in its action; whom she answers waits for the end", async () => {
    const { dialog } = await connect();
    expect(titleOf(dialog)).toBe("Seu plano do Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    // The step is its title and its ⓘ: what to do on the wrong account, and where the account stays. Its one step
    // takes no number, and nothing repeats the plan's name or lists its tiers.
    expect(shownText(panel)).toMatch(/Entre com a conta que tem o seu plano$/);
    expect(hintOf("Entre com a conta que tem o seu plano", panel)).toMatchObject({
      text: "Conta errada? Saia de lá e tente de novo. A conta fica só no MacBook. Você digita a senha na\u00a0página\u00a0do\u00a0Claude.",
      hidden: true,
    });
    expect(panel.querySelector(".agp-addacct__step")?.classList.contains("ac-iconline")).toBe(false);
    expect(panel.querySelector(".agp-addacct__step > i")).toBeNull();
    // Its button is the dialog's own, at the foot, alone.
    const foot = dialog.querySelector(".ac-dialog__foot") as HTMLElement;
    const [copy, main] = ["Copiar link", "Entrar com Claude"].map((name) => within(foot).getByRole("button", { name }));
    expect([copy, main].map((b) => b?.classList.contains("ac-btn--primary"))).toEqual([false, true]);
    expect(within(foot).getAllByRole("button")).toHaveLength(2);
    // One agent of the viewer's: nobody to choose, and no computer, account or name to fill in.
    for (const role of ["switch", "combobox", "textbox"]) expect(within(dialog).queryByRole(role)).toBeNull();
    // Back: the choices again, with the plan's mark gone from the sky.
    expect(dialog.querySelector(".team-scene__mark")).not.toBeNull();
    await click(within(dialog).getByRole("button", { name: "Voltar" }));
    expect(titleOf(dialog)).toBe("Conectar outra IA");
    expect(choiceOf(dialog, "Claude")).not.toBeNull();
    expect(dialog.querySelector(".team-scene__mark")).toBeNull();
  });

  test("a key's maker, by what people type: its select's search, and Enter picks it", async () => {
    const { dialog, choose } = await connect();
    await choose("Chave de API");
    await openAiSelect(dialog, "Provedor");
    const field = screen().getByRole("combobox", { name: "Buscar provedores" });
    const shown = async (query: string) => {
      await type(field, query);
      await settle(2);
      return screen()
        .queryAllByRole("option")
        .map((o) => o.textContent);
    };
    expect(await shown("open")).toEqual(["OpenAI", "OpenRouter"]);
    expect(await shown("nada disso")).toEqual([]);
    expect(screen().getByText(/^Nada encontrado com/)).toBeTruthy();
    await shown("kimi");
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await settle(4);
    expect(aiSelect(dialog, "Provedor").textContent).toBe("Kimi");
    expect(shownText(dialog)).toContain("Crie a sua chave de API Kimi");
  });

  test("a coding plan's key: its own key page, then the key sealed to the computer (in no request); the agent thinks with it", async () => {
    const { state, machines, dialog, choose } = await connect();
    machines?.endLogin("login_1", { state: "done", account: account() });
    // A plan whose keys have a known start shows it as the field's example.
    await choose("OpenCode Go");
    const opencode = within(dialog).getByRole("region", { name: "OpenCode Go" });
    expect(within(opencode).getByLabelText("Chave do OpenCode Go").getAttribute("placeholder")).toBe("oc_sk_…");
    await choose("GLM Coding");
    const panel = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    expect(within(panel).getByRole("link", { name: "Abrir z.ai" }).getAttribute("href")).toBe(
      "https://z.ai/manage-apikey/apikey-list",
    );
    // Each step is its title and its control: the team plan's key is its ⓘ, and the field has none.
    expect(hintOf("Crie a chave do seu plano", panel).text).toBe(
      "Num plano de equipe, use a chave da página Team\u00a0Plan.",
    );
    expect(shownText(panel)).not.toMatch(/criptografad|cifrad/);
    expect(shownText(panel)).not.toMatch(/Fica em|Num plano de equipe|criptografada|só de quem assina/);
    // Z.ai publishes no prefix for its keys: no example in the field, never a bare "…". Colar sits inside the field,
    // and sending waits for a key: no greyed button under an empty field.
    expect(within(panel).getByLabelText("Chave do GLM Coding").hasAttribute("placeholder")).toBe(false);
    expect(within(panel).getByRole("button", { name: "Colar" }).closest(".ac-input-affix")).not.toBeNull();
    expect(within(panel).queryByRole("button", { name: "Enviar ao MacBook" })).toBeNull();
    // Nothing starts on the computer until the key is there; a paste that isn't a key says so.
    expect(machines?.lastLogin()).toBeUndefined();
    const keyBox = within(panel).getByLabelText("Chave do GLM Coding");
    expect(within(panel).getByRole("link", { name: "Abrir z.ai" }).className).toContain("ac-btn--primary");
    await type(keyBox, "short");
    expect(panel.textContent).toContain("Isso não parece uma chave do GLM Coding.");
    const KEY = "0123456789abcdef0123456789abcdef.AbCdEfGhIjKlMnOp";
    await type(keyBox, KEY);
    // With a key typed, sending is the one primary: opening the page steps back.
    expect(within(panel).getByRole("link", { name: "Abrir z.ai" }).className).not.toContain("ac-btn--primary");
    await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
    // The fake computer is signed in before the key lands: the panel moves on while the key is still being sealed.
    await waitFor(() => expect(calls(state, "machines.sendAccountCode")).toHaveLength(1), { timeout: 10_000 });
    await settle(8);
    expect(calls(state, "machines.beginAccountLogin")[0]?.args).toEqual([
      ORG_ID,
      "machine_1",
      "claude_code",
      { provider: "zai" },
    ]);
    expect(machines?.lastLogin()?.box).not.toBeNull();
    expect(JSON.stringify(state.calls)).not.toContain("0123456789abcdef");
    // No naming step: the agent thinks with it at once.
    expect(calls(state, "agents.setBrain")[0]?.args).toEqual([
      ORG_ID,
      ADA_ID,
      { brain: "claude_code", account: "acct_new" },
    ]);
    expect(calls(state, "machines.renameAccount")).toHaveLength(0);
    expect(titleOf(dialog)).toBe("A Ada já pensa com GLM Coding");
    // Whom she answers on it, with its maker's terms.
    expect(shownText(dialog)).toContain("Com o seu plano, a Ada responde só a você.");
    expect(hintOf("os termos do plano", dialog).text).toBe(
      "Z.ai diz que o plano é só de quem assina. Deixar outras pessoas usarem o seu é uma zona cinzenta nos termos do plano.",
    );
    await click(within(dialog).getByRole("button", { name: "Pronto" }));
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("the sky over it: the agent asleep, the picked AI's mark at the end of a trail that walks, then day once she thinks", async () => {
    const { machines, dialog, choose } = await connect();
    const sky = () => dialog.querySelector(".arrival-hero") as HTMLElement;
    const mark = () => sky().querySelector(".team-scene__mark .ac-brand")?.getAttribute("data-mark");
    const trail = () => sky().querySelector(".team-scene__trail")?.getAttribute("data-state");
    const awake = () => sky().querySelector(".team-scene__cast")?.hasAttribute("data-awake");
    expect(sky().querySelectorAll(".team-scene__agent")).toHaveLength(1);
    expect([mark(), trail(), awake()]).toEqual(["claude", "walk", false]);
    await choose("ChatGPT");
    expect([mark(), trail(), awake()]).toEqual(["openai", "walk", false]);
    machines?.endLogin("login_1", { state: "done", account: chatgptPlus });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(8);
    expect([mark(), trail(), awake()]).toEqual(["openai", "done", true]);
  });

  test("ChatGPT: first its settings, then a sign-in that starts only on its button; switching tiles starts nothing", async () => {
    const { state, dialog, choose } = await connect();
    await choose("ChatGPT");
    await choose("Claude");
    await choose("ChatGPT");
    await settle(4);
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(0);
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(panel.textContent).not.toContain("Plus, Pro, Business");
    expect(panel.textContent).toContain("Permita o login com código no ChatGPT");
    expect(within(panel).getByRole("link", { name: "Abrir as configurações do ChatGPT" }).getAttribute("href")).toBe(
      "https://chatgpt.com/#settings/Security",
    );
    // Who has to turn it on stays in view (a member of a Business plan can't do it alone): no ⓘ on this step.
    expect(shownText(panel)).toContain(
      "Em Configurações\u00a0›\u00a0Segurança, ligue o login com código de dispositivo para o Codex. No Business ou Enterprise, quem\u00a0administra\u00a0liga.",
    );
    expect(within(panel).queryByRole("button", { name: "Sobre Permita o login com código no ChatGPT" })).toBeNull();
    expect(hintOf("Entre com a conta que tem o seu plano", panel).text).toBe(
      "Conta errada? Saia de lá e tente de novo. A conta fica só no MacBook. Você digita a senha na\u00a0página\u00a0do\u00a0ChatGPT.",
    );
    const { opened, popup } = await withPopup(() =>
      click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })),
    );
    await settle(6);
    expect(opened).toEqual(["/conectando?kind=codex"]);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([[ORG_ID, "machine_1", "codex"]]);
    expect(popup.location.href).toBe("https://auth.openai.com/codex/device");
    expect(within(panel).getByLabelText("Código para o ChatGPT").textContent).toBe("ABCD-1234");
    expect(shownText(panel)).toContain("Digite este código na página que abrir.");
    expect(shownText(panel)).not.toContain("Foi você");
    expect(within(panel).getByRole("link", { name: "Abrir de novo" })).toBeTruthy();
  });

  test("Cursor: its page opens and the computer finishes by itself; or its API key, sealed like a plan's (ADR 0114)", async () => {
    const base = fakeAgentBrain(ADA_ID);
    const cursorOption = {
      kind: "cursor" as const,
      available: true,

      models: [{ value: "grok-5-code", label: "Grok 5 Code", inPlan: true }],
      defaultModel: null,
    };
    const { state, dialog, choose } = await connect({
      computers: [{ ...MAC, brains: { claude_code: true, codex: true, cursor: true } }],
      brain: { options: [...base.options, cursorOption] },
    });
    await choose("Cursor");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Cursor" });
    // Nothing starts before its button; the sign-in asks the computer for Cursor's page, no code to paste.
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(0);
    const { popup } = await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Cursor" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([[ORG_ID, "machine_1", "cursor"]]);
    expect(popup.location.href).toBe("https://cursor.com/loginDeepControl?challenge=fake");
    expect(shownText(panel)).toContain("Entre na página do Cursor. O MacBook termina sozinho.");
    expect(within(panel).queryByLabelText("Código do Claude")).toBeNull();
  });

  test("Cursor's API key instead of its sign-in: the key goes sealed to the computer, never in a request", async () => {
    const base = fakeAgentBrain(ADA_ID);
    const cursorOption = {
      kind: "cursor" as const,
      available: true,

      models: [],
      defaultModel: null,
    };
    const { state, dialog, choose } = await connect({ brain: { options: [...base.options, cursorOption] } });
    await choose("Cursor");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Cursor" });
    await click(within(panel).getByRole("button", { name: "Usar uma chave de API do Cursor" }));
    expect(within(panel).getByRole("link", { name: "Abrir cursor.com" }).getAttribute("href")).toBe(
      "https://cursor.com/dashboard?tab=integrations",
    );
    const keyBox = within(panel).getByLabelText("Chave do Cursor");
    await type(keyBox, "key_fake_0000000000001234");
    await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
    // The fake computer is signed in before the key lands: the panel moves on while the key is still being sealed.
    await waitFor(() => expect(calls(state, "machines.sendAccountCode")).toHaveLength(1), { timeout: 10_000 });
    await settle(8);
    expect(calls(state, "machines.beginAccountLogin")[0]?.args).toEqual([
      ORG_ID,
      "machine_1",
      "cursor",
      { provider: "cursor" },
    ]);
    expect(JSON.stringify(state.calls)).not.toContain("key_fake_0000000000001234");
  });

  test("Gemini (ADR 0143): Google's warning said plainly on a personal plan, gone for Gemini Enterprise, which signs in as one", async () => {
    const base = fakeAgentBrain(ADA_ID);
    const geminiOption = { kind: "antigravity" as const, available: true, models: [], defaultModel: null };
    const { state, dialog, choose } = await connect({
      computers: [{ ...MAC, brains: { claude_code: true, codex: true, antigravity: true } }],
      brain: { options: [...base.options, geminiOption] },
    });
    await choose("Gemini");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Gemini" });
    const warning =
      "O Google diz que usar um plano pessoal do Gemini dentro de outros apps pode suspender a conta. Para não correr esse risco, use uma chave de API do Gemini ou o Gemini Enterprise.";
    expect(shownText(panel)).toContain(warning);
    await click(within(panel).getByRole("button", { name: "Usar o Gemini Enterprise" }));
    expect(shownText(panel)).not.toContain(warning);
    expect(shownText(panel)).toContain("Entre com a sua conta do Gemini Enterprise");
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Google" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin")[0]?.args).toEqual([
      ORG_ID,
      "machine_1",
      "antigravity",
      { provider: "enterprise" },
    ]);
    // Its second step is Google's: the code its page shows, never that page's address. Claude is named nowhere.
    expect(shownText(panel)).toContain("Cole o código que o Google mostrar");
    const field = within(panel).getByRole("textbox", { name: "Código do Google" });
    expect(field.getAttribute("placeholder")).toBe("Código do Google");
    expect(shownText(panel)).not.toContain("Claude");
    const hint = hintOf("Cole o código que o Google mostrar", panel);
    expect(hint.text).toBe("Cole o código que a página do Google mostra, não o endereço da página.");
    expect(field.getAttribute("aria-describedby")).toBe(hint.button.getAttribute("aria-describedby"));
    // The page's own address carries no code: said under the field, and it can't be sent.
    const noCode = "Isso é um endereço sem código. Cole o código que a página do Google mostra.";
    await type(field, "https://example.com/oauth-callback");
    expect(shownText(panel)).toContain(noCode);
    const send = () => within(panel).getByRole("button", { name: "Enviar ao MacBook" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    expect(calls(state, "machines.sendAccountCode")).toHaveLength(0);
    for (const ok of ["https://example.com/oauth-callback?code=4%2F0Afake", "4/0Afake"]) {
      await type(field, ok);
      expect(shownText(panel)).not.toContain(noCode);
      expect(send().disabled).toBe(false);
    }
  });

  test("Gemini: a sign-in the computer can't share with every agent says so and what to use instead, with no Tentar de novo", async () => {
    const base = fakeAgentBrain(ADA_ID);
    const geminiOption = { kind: "antigravity" as const, available: true, models: [], defaultModel: null };
    const { machines, dialog, choose } = await connect({
      computers: [{ ...MAC, brains: { claude_code: true, codex: true, antigravity: true } }],
      brain: { options: [...base.options, geminiOption] },
    });
    machines?.endLogin("login_1", { state: "failed", code: "not_kept", message: "Error: Please sign in." });
    await choose("Gemini");
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Google" })));
    await settle(8);
    expect(shownText(dialog)).toContain(
      "O Gemini entrou, mas o MacBook não consegue compartilhar esse login com todos os agentes. Use uma chave de API do Gemini.",
    );
    expect(within(dialog).queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  test("a sign-in starting: the line under its title says the computer is asked, until it answers, and only then", async () => {
    const { api, dialog, choose } = await connect();
    // The computer answers only when let.
    const begin = api.machines.beginAccountLogin;
    let answer = () => {};
    api.machines.beginAccountLogin = async (...args) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return begin(...args);
    };
    const signIn = async (plan: string) => {
      const panel = within(dialog).getByRole("region", { name: `Seu plano do ${plan}` });
      expect(shownText(panel)).not.toContain("Pedindo ao MacBook…");
      await withPopup(async () => {
        await click(within(dialog).getByRole("button", { name: `Entrar com ${plan}` }));
        expect(shownText(panel)).toContain("Pedindo ao MacBook…");
        await act(async () => answer());
        await settle(6);
      });
      expect(within(panel).getByRole("link", { name: "Abrir de novo" })).toBeTruthy();
      expect(shownText(panel)).not.toContain("Pedindo ao MacBook…");
    };
    await signIn("Claude");
    await choose("ChatGPT");
    await signIn("ChatGPT");
  });

  test("ChatGPT: the same account twice is refused, and the page says how to add another", async () => {
    const { machines, dialog, choose } = await connect();
    machines?.endLogin("login_1", { state: "failed", duplicate: { label: "Trabalho" } });
    await choose("ChatGPT");
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(8);
    expect(dialog.textContent).toContain(
      "O ChatGPT entrou como Trabalho, uma conta que você já conectou. Para usar outra, saia na página do ChatGPT e tente de novo.",
    );
    // What went wrong, then its button under the note's words.
    const retry = within(dialog).getByRole("button", { name: "Tentar de novo" });
    expect(retry.parentElement?.className).toBe("ai-panel__row");
    expect(retry.parentElement?.querySelector(":scope > .ac-setnote")).not.toBeNull();
  });

  test("a sign-in that ended on the computer says why by its code, the CLI's own words under it only where they explain", async () => {
    const said = `couldn't log in: ${"token-exchange-failed-".repeat(12)}end`;
    const cases = [
      {
        code: "bad_code",
        line: "O Gemini recusou o código. Tente de novo e cole só o código que a página mostrar.",
        detail: false,
      },
      { code: "cli_exit", line: "O Gemini parou com um erro no MacBook. Tente de novo.", detail: true },
      {
        code: "not_signed_in_after_login",
        line: "O Gemini aceitou o login, mas esta conta não pode ser usada aqui, talvez o plano não inclua. Tente outra conta ou uma chave de API.",
        detail: true,
      },
      { code: "network", line: "O MacBook não conseguiu falar com o Gemini. Tente de novo.", detail: false },
      // A code from a newer runner: the plain line.
      { code: "something_new", line: "Não deu para entrar nessa conta. Tente de novo.", detail: false },
    ];
    const base = fakeAgentBrain(ADA_ID);
    const geminiOption = { kind: "antigravity" as const, available: true, models: [], defaultModel: null };
    for (const { code, line, detail } of cases) {
      const { machines, dialog, choose } = await connect({
        computers: [{ ...MAC, brains: { claude_code: true, codex: true, antigravity: true } }],
        brain: { options: [...base.options, geminiOption] },
      });
      machines?.endLogin("login_1", { state: "failed", code, message: said } as never);
      await choose("Gemini");
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Google" })));
      await settle(8);
      const retry = within(dialog).getByRole("button", { name: "Tentar de novo" });
      const row = retry.parentElement as HTMLElement;
      expect(row.querySelector(":scope > .ac-setnote")?.textContent).toBe(line);
      // Whole, in the code well between the line and its button: never cut, and the button under it.
      const well = row.querySelector(":scope > .agp-addacct__said");
      expect(well?.textContent ?? null).toBe(detail ? said : null);
      if (well) expect([...row.children].indexOf(well)).toBe(1);
      cleanup();
    }
    const layout = await stylesheet("../src/layout.css");
    expect(ruleOf(layout, ".ai-panel__row > .agp-addacct__said")).toContain("flex: 1 1 100%");
  });

  test("a sign-in canceled from somewhere else shows no error: it is back at its start", async () => {
    const { machines, dialog, choose } = await connect();
    machines?.endLogin("login_1", { state: "failed", code: "canceled", message: "Canceled" });
    await choose("ChatGPT");
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(8);
    expect(within(dialog).queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(dialog.textContent).not.toContain("Não deu para entrar");
    expect(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })).toBeTruthy();
  });

  test("a computer the person connected: the account their agents share, saved for the agent at once; or one just for it", async () => {
    const { state, dialog } = await connect({
      brain: { ownSignIn: true },
      computers: [{ ...MAC, own: { claude_code: { plan: "max" } } }],
    });
    // Who shares the sign-in, in the person's words, with the plan the computer says: never which computer it's on.
    const own = within(dialog).getByRole("button", { name: /^A conta que os seus agentes dividem/ });
    expect(own.querySelector(".ac-option__title")?.textContent).toBe("A conta que os seus agentes dividem");
    expect(own.querySelector(".ac-option__desc")?.textContent).toBe("Claude Max");
    expect(shownText(dialog)).not.toMatch(/login no|MacBook\b.*conta|Outra conta|todos os seus/);
    // Small columns, so the two cards sit side by side on the panel's text column in the setup too.
    expect(own.parentElement?.className).toBe("grid-options grid-options--sm");
    // One just for Ada: its title alone; then the sign-in, which asks for no address: Claude's own page does.
    const one = within(dialog).getByRole("button", { name: "Uma conta só para a Ada" });
    expect(one.textContent).toBe("Uma conta só para a Ada");
    await click(one);
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(within(dialog).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
    expect(panel.querySelector("input")).toBeNull();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(shownText(panel)).not.toMatch(/Qual conta|E-mail da conta|opcional/);
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([
      [ORG_ID, "machine_1", "claude_code"],
    ]);
    await click(own);
    await settle(4);
    expect(calls(state, "agents.setBrain")[0]?.args).toEqual([ORG_ID, ADA_ID, { brain: "claude_code", account: null }]);
    expect(titleOf(dialog)).toBe("A Ada já pensa com a conta que os seus agentes dividem");
  });

  test("all of them on a computer the person connected: the account their agents share, or one just for them, signed in for each", async () => {
    const { dialog } = await connect({
      crew: true,
      brain: { ownSignIn: true },
      computers: [{ ...MAC, own: { claude_code: { plan: "max" } } }],
    });
    await pickPlan(dialog, "Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    // Never one agent's name while the panel is for all of them.
    expect(within(panel).queryByRole("button", { name: /^Uma conta só para (a|o) / })).toBeNull();
    await click(within(panel).getByRole("button", { name: "Uma conta só para eles" }));
    // Then one at a time, the first one's turn said above the faces, its sign-in the dialog's own action.
    expect(shownText(panel)).toContain("Entre com Claude para a Ada");
    expect(within(dialog).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
  });

  test("a computer the person connected whose Claude isn't signed in: no account to share, only the sign-in", async () => {
    // The computer says its own sign-ins (`own`); with none for Claude Code, the first card would name no account.
    const { dialog, choose } = await connect({ brain: { ownSignIn: true } });
    const panel = () => within(dialog).getByRole("region", { name: /^Seu plano do/ });
    expect(within(dialog).queryByRole("button", { name: /^A conta que os seus agentes dividem/ })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
    // ChatGPT's alike: none reported for Codex, so only its sign-in.
    await choose("ChatGPT");
    expect(within(panel()).queryByRole("button", { name: "A conta que os seus agentes dividem" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })).toBeTruthy();
  });

  test("ChatGPT's own sign-in to share once the computer reports it (the usage it read with it)", async () => {
    const usage = { windows: [], source: "probe" as const, at: "2026-10-30T12:00:00.000Z" };
    const { dialog, choose } = await connect({
      brain: { ownSignIn: true },
      computers: [{ ...MAC, own: { codex: { usage } } }],
    });
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(within(panel).getByRole("button", { name: "A conta que os seus agentes dividem" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Uma conta só para a Ada" })).toBeTruthy();
  });

  test("a plan its computer can't take: its logo dims, and its panel says why, with the key one click away", async () => {
    const { dialog, choose } = await connect({
      computers: [{ ...MAC, keys: false, brains: { claude_code: true, codex: false } }],
      brain: {
        options: [
          { kind: "model", available: true, models: [], defaultModel: null },
          { kind: "claude_code", available: true, models: [], defaultModel: "sonnet" },
          {
            kind: "codex",
            available: false,
            reason: "not_installed",

            models: [],
            defaultModel: null,
          },
        ],
      },
    });
    const dimmed = await dimmedAt(dialog);
    expect(dimmed("Claude")).toBe(false);
    expect(dimmed("ChatGPT")).toBe(true);
    expect(dimmed("Kimi Code")).toBe(true);
    await choose("ChatGPT");
    expect(dialog.textContent).toContain("O Codex ainda não está no MacBook.");
    await choose("Kimi Code");
    expect(dialog.textContent).toContain("Atualize o agentes no computador para usar a chave de um plano");
    await click(within(dialog).getByRole("button", { name: "Usar uma chave de API agora" }));
    expect(titleOf(dialog)).toBe("Conectar uma chave de API");
    expect(aiSelect(dialog, "Provedor")).toBeTruthy();
  });

  test("a Windows computer where nothing holds Codex: ChatGPT dims, its panel says what Windows lacks and the way out", async () => {
    const { dialog, choose } = await connect({
      // The computer still takes a ChatGPT sign-in (the team's right hand thinks with it there): the agent's own view
      // says it can't.
      computers: [MAC],
      brain: {
        options: fakeAgentBrain(ADA_ID).options.map((o) =>
          o.kind === "codex" ? { ...o, available: false, reason: "windows_sandbox" as const } : o,
        ),
      },
    });
    expect((await dimmedAt(dialog))("ChatGPT")).toBe(true);
    await choose("ChatGPT");
    expect(dialog.textContent).toContain(
      "O Windows do MacBook não consegue isolar os comandos do Codex. Escolha o Claude ou uma chave de API, ou atualize esse computador para o Windows\u00a011\u00a024H2 ou mais novo, com as atualizações em dia.",
    );
    expect(within(dialog).getByRole("button", { name: "Usar uma chave de API agora" })).toBeTruthy();
  });

  test("OpenCode not installed on its computer: said so, with no API key offered, since the key row can't take OpenCode's", async () => {
    const { dialog, choose } = await connect({
      computers: [{ ...MAC, keys: false, brains: { claude_code: true, codex: true, opencode: false } }],
      brain: {
        options: [
          ...fakeAgentBrain(ADA_ID).options,
          { kind: "opencode", available: false, reason: "not_installed", models: [], defaultModel: null },
        ],
      },
    });
    await choose("Começar grátis com o OpenCode");
    expect(dialog.textContent).toContain("O OpenCode não está instalado no MacBook.");
    expect(within(dialog).queryByRole("button", { name: "Usar uma chave de API agora" })).toBeNull();
    // Another plan its computer can't take keeps the key one click away.
    await choose("Kimi Code");
    expect(within(dialog).getByRole("button", { name: "Usar uma chave de API agora" })).toBeTruthy();
  });

  test("a program not on the computer: one line, the Claude app told apart behind an ⓘ, installed or looked for from here", async () => {
    const options = fakeAgentBrain(ADA_ID).options.map((o) =>
      o.kind === "claude_code" ? { ...o, available: false, reason: "not_installed" as const } : o,
    );
    const name = "Estudio-PC";
    const { dialog, choose, state, machines } = await connect({
      machine: { os: "windows", name, cliInstall: true },
      brain: { computer: { machineId: "machine_1", name, online: true }, options },
    });
    await choose("Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(panel.textContent).toContain("O Claude Code ainda não está no Estudio-PC.");
    expect(panel.textContent).not.toContain("não está instalado");
    expect(within(panel).getByRole("button", { name: "Sobre Claude Code" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Já instalei, verificar de novo" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Usar uma chave de API agora" })).toBeTruthy();

    // Installed by hand: looked for again, and the line says it's still not there.
    await click(within(panel).getByRole("button", { name: "Já instalei, verificar de novo" }));
    await settle(4);
    expect(calls(state, "machines.checkClis")).toHaveLength(1);
    expect(panel.textContent).toContain("Verifiquei agora: o Claude Code ainda não está no Estudio-PC.");

    await click(within(panel).getByRole("button", { name: "Instalar o Claude Code para mim" }));
    await settle(4);
    expect(calls(state, "machines.cliInstall").map((c) => c.args.at(-1))).toContain("start");
    expect(panel.textContent).toContain("Instalando o Claude Code no Estudio-PC. Leva cerca de um minuto.");
    expect(within(panel).getByRole("button", { name: "Cancelar" })).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Instalar o Claude Code para mim" })).toBeNull();

    // The installer's own words when it fails, and Try again.
    machines?.setCliInstall("machine_1", { tool: "claude", state: "failed", message: "irm: 404 Not Found" });
    await click(within(panel).getByRole("button", { name: "Cancelar" }));
    await settle(4);
    expect(panel.textContent).toContain("Não deu para instalar no Estudio-PC: irm: 404 Not Found");
    await click(within(panel).getByRole("button", { name: "Tentar de novo" }));
    await settle(4);
    expect(calls(state, "machines.cliInstall").filter((c) => c.args.at(-1) === "start")).toHaveLength(2);
  });

  test("a program not on someone else's computer: they are asked; one there that won't start says why", async () => {
    const options = fakeAgentBrain(ADA_ID).options.map((o) =>
      o.kind === "claude_code" ? { ...o, available: false, reason: "not_installed" as const } : o,
    );
    const { dialog, choose, state } = await connect({
      machine: { os: "darwin", name: "MacBook", cliInstall: true, pairedBy: { id: "u-bia", name: "Bia Lima" } },
      brain: { computer: { machineId: "machine_1", name: "MacBook", online: true }, options },
    });
    await choose("Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(within(panel).queryByRole("button", { name: "Instalar o Claude Code para mim" })).toBeNull();
    await click(within(panel).getByRole("button", { name: "Pedir a Bia" }));
    await settle(2);
    expect(calls(state, "machines.askCliInstall")).toHaveLength(1);

    cleanup();
    const broken = fakeAgentBrain(ADA_ID).options.map((o) =>
      o.kind === "claude_code" ? { ...o, available: false, reason: "cant_start" as const } : o,
    );
    const again = await connect({
      machine: { os: "windows", name: "PC", cliInstall: true, cliErrors: { claude: "git_missing" } },
      brain: { computer: { machineId: "machine_1", name: "PC", online: true }, options: broken },
    });
    await again.choose("Claude");
    const there = within(again.dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(there.textContent).toContain("O Claude Code precisa do Git for Windows no PC.");
    expect(within(there).getByRole("link", { name: "Baixar o Git for Windows" }).getAttribute("href")).toBe(
      "https://git-scm.com/downloads/win",
    );
    expect(within(there).queryByRole("button", { name: "Instalar o Claude Code para mim" })).toBeNull();
  });

  test("the Antigravity CLI only in root's folders, where agents can't reach it: why, the line that installs it for all, Check again", async () => {
    const options = [
      ...fakeAgentBrain(ADA_ID).options,
      { kind: "antigravity" as const, available: false, reason: "cant_start" as const, models: [], defaultModel: null },
    ];
    const name = "srv-1";
    const { dialog, choose, state } = await connect({
      machine: { os: "linux", name, mode: "system", cliInstall: true, cliErrors: { antigravity: "home_only" } },
      brain: { computer: { machineId: "machine_1", name, online: true }, options },
    });
    await choose("Gemini");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Gemini" });
    expect(panel.textContent).toContain("O Antigravity CLI está instalado só para o root no srv-1.");
    expect(panel.querySelector("code")?.textContent).toBe(
      "sudo env HOME=/opt/agy sh -c 'curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --skip-path' && sudo chmod -R a+rX /opt/agy && sudo ln -sf /opt/agy/.local/bin/agy /usr/local/bin/agy",
    );
    await click(within(panel).getByRole("button", { name: "Já instalei, verificar de novo" }));
    await settle(4);
    expect(calls(state, "machines.checkClis")).toHaveLength(1);
  });

  test("Codex only for root on a computer whose agents are users of their own: why, and the install for all of them", async () => {
    const options = fakeAgentBrain(ADA_ID).options.map((o) =>
      o.kind === "codex" ? { ...o, available: false, reason: "cant_start" as const } : o,
    );
    const name = "srv-1";
    const { dialog, choose, state } = await connect({
      machine: {
        os: "linux",
        name,
        mode: "system",
        cliInstall: true,
        cliErrors: { codex: "home_only" },
        cliFetchable: ["claude", "codex"],
      },
      brain: { computer: { machineId: "machine_1", name, online: true }, options },
    });
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(panel.textContent).toContain("O Codex está instalado só para o root no srv-1, onde os agentes não chegam.");
    expect(panel.textContent).not.toContain("home_only");
    await click(within(panel).getByRole("button", { name: "Instalar o Codex para mim" }));
    await settle(4);
    expect(calls(state, "machines.cliInstall").map((c) => c.args.at(-1))).toContain("start");
  });

  test("on a Windows PC: OpenCode that won't start says what it printed", async () => {
    const said = "Error: Cannot find module 'opencode-windows-x64/package.json'";
    const name = "Estudio-PC";
    const { dialog, choose, state } = await connect({
      machine: { os: "windows", name, cliInstall: true, cliErrors: { opencode: said } },
      brain: {
        computer: { machineId: "machine_1", name, online: true },
        options: [
          ...fakeAgentBrain(ADA_ID).options,
          { kind: "opencode", available: false, reason: "cant_start", models: [], defaultModel: null },
        ],
      },
    });
    await choose("Começar grátis com o OpenCode");
    expect(dialog.textContent).toContain(`O OpenCode está no Estudio-PC, mas não abre: ${said}`);
    // Fixed there by hand: looked for again from here.
    await click(within(dialog).getByRole("button", { name: "Já instalei, verificar de novo" }));
    await settle(4);
    expect(calls(state, "machines.checkClis")).toHaveLength(1);
  });

  test("Gemini on a Windows PC (ADR 0143): its sign-in says plainly that the computer uses one Gemini account at a time", async () => {
    const one = "No Windows, um computador usa uma conta do Gemini por vez.";
    const geminiOption = { kind: "antigravity" as const, available: true, models: [], defaultModel: null };
    const open = async (os: string) => {
      cleanup();
      const { dialog, choose } = await connect({
        computers: [{ ...MAC, brains: { claude_code: true, codex: true, antigravity: true } }],
        machine: { os },
        brain: { options: [...fakeAgentBrain(ADA_ID).options, geminiOption] },
      });
      await choose("Gemini");
      await settle(4);
      return shownText(within(dialog).getByRole("region", { name: "Seu plano do Gemini" }));
    };
    expect(await open("windows")).toContain(one);
    expect(await open("darwin")).not.toContain(one);
  });

  test("a plan whose program is off on its computer: the cause alone, then one way out by whose computer it is", async () => {
    const panel = async (machine: Partial<Machine>, name = "MacBook") => {
      cleanup();
      const options = fakeAgentBrain(ADA_ID).options.map((o) =>
        o.kind === "codex" ? { ...o, available: false, reason: "tool_off" as const } : o,
      );
      const { dialog, choose, state } = await connect({
        machine: { os: "darwin", name, ...machine },
        brain: { computer: { machineId: "machine_1", name, online: true }, options },
      });
      await choose("ChatGPT");
      return { dialog, state, button: (label: string) => within(dialog).queryByRole("button", { name: label }) };
    };
    // Whoever connected it turns it on from here, beside the key. Never a path to a settings screen.
    let p = await panel({ accessAllow: true });
    expect(p.dialog.textContent).toContain("O Codex está desligado no MacBook.");
    expect(p.dialog.textContent).not.toMatch(/Preferências|Ferramentas|Ligue lá/);
    expect(p.button("Usar uma chave de API agora")).toBeTruthy();
    await click(p.button("Ligar o Codex") as HTMLElement);
    expect(calls(p.state, "machines.allowTool").map((c) => c.args[2])).toEqual(["codex"]);
    // Offline: the button waits for it, and one line says so.
    p = await panel({ accessAllow: true, online: false });
    expect(p.dialog.textContent).toContain("O MacBook está offline. Assim que ele voltar, o botão liga o Codex.");
    expect((p.button("Ligar o Codex") as HTMLButtonElement).disabled).toBe(true);
    // Someone else's computer: they ask whoever connected it.
    p = await panel({ accessAllow: true, pairedBy: { id: "u-rui", name: "Rui Prado" } });
    expect(p.button("Ligar o Codex")).toBeNull();
    await click(p.button("Pedir a Rui") as HTMLElement);
    expect(calls(p.state, "machines.askTool")).toHaveLength(1);
    // An app too old to switch from afar: update it there. On a server, the command too, behind "Prefiro no Terminal".
    p = await panel({ os: "linux", mode: "system" }, "Servidor");
    expect(p.dialog.textContent).toContain("Atualize o app do agentes.chat no Servidor para ligar daqui.");
    expect(p.dialog.textContent).toContain("Prefiro no Terminal");
    expect(p.dialog.textContent).toContain("sudo agentes-runner tools enable codex");
    expect(p.button("Ligar o Codex")).toBeNull();
  });

  test("self-host with no computer for the agent: every plan dims, and a plan's steps say to connect one, in place", async () => {
    const { dialog, choose } = await connect({ computers: [], brain: { computer: null, machines: [] } });
    const dimmed = await dimmedAt(dialog);
    for (const plan of ["Claude", "ChatGPT", "Gemini", "GLM Coding", "Começar grátis com o OpenCode"])
      expect(dimmed(plan)).toBe(true);
    await choose("Claude");
    expect(dialog.textContent).toContain("As contas ficam num computador conectado. Conecte um seu primeiro.");
    await click(within(dialog).getByRole("button", { name: "Conectar um computador" }));
    await settle(4);
    // In place, over the plan's steps, which sign in there once the computer pairs.
    expect(screen().getByRole("dialog", { name: "Conectar um dispositivo" })).toBeTruthy();
    expect(dialog.isConnected).toBe(true);
  });

  test("before the server says which edition this is: a plan's steps wait, and never say to connect a computer", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.ownerUserId = "u-walter";
    state.aiStatus = { any: false, agents: [{ agentId: ADA_ID, state: "no_ai", reason: "no_key" }] };
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.setAiAccounts({ accounts: [], computers: [] });
    // The Cloud's answer still on its way: self-host's words would send its people to pair a computer.
    api.machines.computerSetup = () => new Promise(() => {});
    await renderApp(`/org/${ORG_ID}/settings/keys?connect=ai`, { api });
    await settle(10);
    const dialog = screen().getByRole("dialog", { name: "Conectar uma IA para a Ada" });
    await pickPlan(dialog, "Claude");
    expect(dialog.querySelector(".ai-panel .ac-spinner, .ai-panel .ac-pixspin")).not.toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Conectar um computador" })).toBeNull();
    expect(dialog.textContent).not.toMatch(/Conecte um seu|computador conectado/);
  });

  test("on the Cloud while its computer is prepared: the wait in the panel, sign-in off, no computer to connect", async () => {
    const { state, dialog } = await connect({
      computers: [],
      brain: { computer: null, machines: [] },
      setup: {
        step: "installing",
        secondsLeft: 330,
        expectedReadyAt: new Date(Date.now() + 330_000).toISOString(),
        notifyByEmail: true,
      },
    });
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    // The computer's wait in one well: the team's line, how far, the time left, and the owner's email line (no
    // address, no clock).
    const well = panel.querySelector(".ai-panel__wait") as HTMLElement;
    expect(shownText(well)).toBe(
      "A Ada está arrumando as ferramentasPasso 3 de 4 · Instalando os programasFaltam uns 6 minAvisamos você por e-mail quando o computador ficar pronto. Pode fechar esta página.",
    );
    expect(panel.textContent).not.toContain("walter@");
    // "Ready" once, in the well: the sign-in's step says nothing more of when.
    const step = within(panel)
      .getByText("Entre com a conta que tem o seu plano")
      .closest(".agp-addacct__step") as HTMLElement;
    expect(shownText(step)).not.toContain("pronto");
    expect(panel.textContent?.split("pronto")).toHaveLength(2);
    expect((within(dialog).getByRole("button", { name: "Entrar com Claude" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(within(dialog).queryByRole("button", { name: "Conectar um computador" })).toBeNull();
    expect(dialog.textContent).not.toMatch(/Conecte um seu|computador conectado|seu computador/);
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(0);
  });

  test("on the Cloud waiting for a computer: the well's status line, then the owner's email line", async () => {
    const { dialog } = await connect({
      computers: [],
      brain: { computer: null, machines: [] },
      setup: { state: "waiting", reason: "capacity", notifyByEmail: true },
    });
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    const well = panel.querySelector(".ai-panel__wait") as HTMLElement;
    // layout.css balances the status line by its role, and lets the email line run the well's width.
    expect([...well.children].map((p) => [p.textContent, p.getAttribute("role")])).toEqual([
      ["Esperando um computador disponível", "status"],
      ["Avisamos você por e-mail quando o computador ficar pronto. Pode fechar esta página.", null],
    ]);
  });

  test("an admin while the Cloud's computer is prepared: no email for them, so the well says when the step turns on", async () => {
    const { dialog, choose } = await connect({
      role: "admin",
      computers: [],
      brain: { computer: null, machines: [] },
      setup: {
        step: "installing",
        secondsLeft: 330,
        expectedReadyAt: new Date(Date.now() + 330_000).toISOString(),
        notifyByEmail: true,
      },
    });
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(shownText(panel.querySelector(".ai-panel__wait") as HTMLElement)).toBe(
      "A Ada está arrumando as ferramentasPasso 3 de 4 · Instalando os programasFaltam uns 6 minVocê entra aqui assim que o computador ficar pronto.",
    );
    expect(panel.textContent?.split("pronto")).toHaveLength(2);
    // A coding plan's step sends a key.
    await choose("GLM Coding");
    const glm = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    expect(glm.querySelector(".ai-panel__wait")?.lastElementChild?.textContent).toBe(
      "Você envia a chave assim que o computador ficar pronto.",
    );
  });

  test("on the Cloud, its computer not answering: said by name, looked after, a key meanwhile", async () => {
    const workspace: AiComputer = { ...MAC, machineId: "managed_1", name: "Computador da Acme", online: false };
    const { dialog } = await connect({
      computers: [workspace],
      setup: { state: "ready" },
      brain: { computer: { machineId: "managed_1", name: "Computador da Acme", online: false } },
    });
    expect(dialog.textContent).toContain(
      "O Computador da Acme está reiniciando ou se reconectando. Isto muda sozinho quando ele voltar.",
    );
    expect(within(dialog).getByRole("button", { name: "Usar uma chave de API agora" })).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/Seu computador está desligado|desligado/);
  });

  test("on the Cloud, a plan's program being installed: said so, a key meanwhile, and its sign-in once it's there", async () => {
    const workspace: AiComputer = { ...MAC, machineId: "managed_1", name: "Computador da Acme" };
    const options = (available: boolean) =>
      fakeAgentBrain(ADA_ID).options.map((o) =>
        o.kind === "codex" ? { ...o, available, ...(available ? {} : { reason: "not_installed" as const }) } : o,
      );
    const where = { machineId: "managed_1", name: "Computador da Acme", online: true };
    const { api, dialog, choose, services } = await connect({
      computers: [workspace],
      setup: { state: "ready", machineId: "managed_1", since: new Date().toISOString() },
      brain: { computer: where, options: options(false) },
    });
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(panel.textContent).toContain(
      "O Codex está sendo instalado no Computador da Acme. Isto muda sozinho quando terminar.",
    );
    expect(panel.textContent).not.toContain("Ainda não está pronto");
    expect(within(panel).getByRole("button", { name: "Usar uma chave de API agora" })).toBeTruthy();
    // The computer says it found the program: the panel signs in, with no reload.
    const viewOf = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => ({ ...(await viewOf(orgId, agentId)), options: options(true) });
    await act(async () => {
      applyMachineEvent(services.queryClient, ORG_ID, {
        type: "machine.updated",
        machineId: "managed_1",
        executors: true,
      } as { type: string });
    });
    await settle(6);
    expect(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })).toBeTruthy();
    expect(panel.textContent).not.toContain("sendo instalado");
  });

  test("on the Cloud, a program that never arrived: not installed, on our side, and a key is the way on", async () => {
    const options = fakeAgentBrain(ADA_ID).options.map((o) =>
      o.kind === "codex" ? { ...o, available: false, reason: "not_installed" as const } : o,
    );
    const { dialog, choose } = await connect({
      computers: [{ ...MAC, machineId: "managed_1", name: "Computador da Acme" }],
      setup: { state: "ready", machineId: "managed_1", since: "2026-01-01T00:00:00.000Z" },
      brain: { computer: { machineId: "managed_1", name: "Computador da Acme", online: true }, options },
    });
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(panel.textContent).toContain(
      "O Codex não está instalado no Computador da Acme. Isso é do nosso lado, não do seu plano.",
    );
    expect(panel.textContent).not.toContain("sendo instalado");
    expect(within(panel).getByRole("button", { name: "Usar uma chave de API agora" })).toBeTruthy();
  });

  test("on the Cloud, the program not allowed there: it's on our side, never a wait", async () => {
    const options = fakeAgentBrain(ADA_ID).options.map((o) =>
      o.kind === "codex" ? { ...o, available: false, reason: "tool_off" as const } : o,
    );
    const { dialog, choose } = await connect({
      computers: [{ ...MAC, machineId: "managed_1", name: "Computador da Acme" }],
      setup: { state: "ready", machineId: "managed_1" },
      brain: { computer: { machineId: "managed_1", name: "Computador da Acme", online: true }, options },
    });
    await choose("ChatGPT");
    expect(dialog.textContent).toContain(
      "O Codex ainda não está liberado no Computador da Acme. Isso é do nosso lado: tente de novo mais tarde.",
    );
    expect(within(dialog).getByRole("button", { name: "Usar uma chave de API agora" })).toBeTruthy();
  });

  test("on the Cloud, a program off on a computer a person connected: theirs to turn on, never on our side", async () => {
    const options = fakeAgentBrain(ADA_ID).options.map((o) =>
      o.kind === "codex" ? { ...o, available: false, reason: "tool_off" as const } : o,
    );
    const { dialog, choose } = await connect({
      setup: { state: "ready", machineId: "managed_1" },
      paired: true,
      machine: { os: "darwin", kind: "connected", accessAllow: true },
      brain: { computer: { machineId: "machine_1", name: "MacBook", online: true }, options },
    });
    await choose("ChatGPT");
    expect(dialog.textContent).toContain("O Codex está desligado no");
    expect(dialog.textContent).not.toContain("nosso lado");
    expect(within(dialog).getByRole("button", { name: "Ligar o Codex" })).toBeTruthy();
  });

  test("the email's link on a cold load: nothing until the agents arrive, then the viewer's agent that waits", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.ownerUserId = "u-walter";
    state.aiStatus = { any: false, agents: [{ agentId: ADA_ID, state: "no_ai", reason: "no_key" }] };
    const api = createFakeApi(state);
    const machines = fakeMachinesOf.get(api);
    machines?.pair({ id: "machine_1", name: "MacBook", agents: [{ id: ADA_ID, name: "Ada", handle: "ada" }] });
    machines?.setAiAccounts({ accounts: [], computers: [MAC] });
    const viewOf = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => ({ ...(await viewOf(orgId, agentId)), ownSignIn: false });
    // The agents' list answers only after the dialog was asked for.
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const list = api.agents.list;
    api.agents.list = async (orgId) => {
      await arrived;
      return list(orgId);
    };
    await renderApp(`/org/${ORG_ID}?connect=ai`, { api });
    // Never "Conectar uma IA" on the way: whom it is for isn't known yet.
    expect(screen().queryByRole("dialog")).toBeNull();
    await act(async () => arrive());
    await settle(8);
    const dialog = screen().getByRole("dialog", { name: "Conectar uma IA para a Ada" });
    await pickPlan(dialog, "Claude");
    expect(within(dialog).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
    expect(dialog.querySelector(".ac-spinner, .ac-pixspin")).toBeNull();
  });

  test("Outro provedor in the panel: its Salvar e testar comes up once the form can be saved, no greyed button before", async () => {
    const { dialog, choose } = await connect();
    await choose("Chave de API");
    await chooseAi(dialog, "Outro provedor", true);
    await settle(3);
    expect(within(dialog).queryByRole("button", { name: "Salvar e testar" })).toBeNull();
    await type(within(dialog).getByLabelText("Nome"), "OpenGateway");
    await type(within(dialog).getByLabelText("Endereço"), "https://gw.example/v1");
    const typed = within(dialog).getByLabelText("Adicionar um modelo");
    await type(typed, "llama-4");
    await act(async () => fireEvent.keyDown(typed, { key: "Enter" }));
    await settle();
    expect(within(dialog).getByRole("button", { name: "Salvar e testar" }).hasAttribute("disabled")).toBe(false);
  });

  test("an API key: every maker with its page, its example and what to know behind its ⓘ; saved, the agent thinks with it", async () => {
    const { state, dialog, choose } = await connect();
    await choose("Chave de API");
    const panel = within(dialog).getByRole("region", { name: "Chave de API" });
    // Right under its select; Claude's steps are gone.
    expect(aiSelect(dialog, "Provedor").closest(".ac-select")?.nextElementSibling).toBe(panel);
    expect(within(dialog).queryByRole("region", { name: "Seu plano do Claude" })).toBeNull();
    // The dialog names it: nothing repeats that here.
    expect(titleOf(dialog)).toBe("Conectar uma chave de API");
    expect(shownText(panel)).not.toMatch(/^Chave de API|pensa com ela/);
    // Every maker, the most used first; a workspace's own endpoint last (ADR 0146).
    const makers = await openAiSelect(dialog, "Provedor");
    expect(makers.map((o) => o.textContent)).toEqual([
      "Claude",
      "OpenAI",
      "Gemini",
      "OpenRouter",
      "DeepSeek",
      "Kimi",
      "Z.ai",
      "MiniMax",
      "Command Code",
      expect.stringContaining("Outro provedor"),
    ]);
    await closeAiSelect();
    // A provider that passes what is sent on to the model's maker or host says so by name, in the ⓘ.
    await chooseAi(dialog, "Command Code", true);
    expect(hintOf("Crie a sua chave de API Command Code", panel)).toMatchObject({
      text: "O que seus agentes enviam é repassado por Command Code à empresa que faz ou hospeda o modelo, sob os termos e as configurações de privacidade de Command Code.",
      hidden: true,
    });
    await chooseAi(dialog, "OpenRouter", true);
    expect(hintOf("Crie a sua chave de API OpenRouter", panel)).toMatchObject({
      text: "O que seus agentes enviam é repassado por OpenRouter à empresa que faz ou hospeda o modelo, sob os termos e as configurações de privacidade de OpenRouter.",
      hidden: true,
    });
    expect(within(panel).getByRole("link", { name: "Abrir openrouter.ai" }).getAttribute("href")).toBe(
      "https://openrouter.ai/keys",
    );
    expect(within(panel).getByLabelText("Cole aqui").getAttribute("placeholder")).toBe("sk-or-v1-…");
    // A maker with coding plans: where a plan's key goes is the first step's ⓘ, with no line under it.
    await chooseAi(dialog, "Kimi", true);
    expect(hintOf("Crie a sua chave de API Kimi", panel).text).toBe(
      "Para a chave de um plano de código, escolha o plano em vez da chave de API.",
    );
    expect(shownText(panel)).not.toContain("plano de código");
    // Gemini: its free tier may use what the agents send, so the first step's ⓘ says to turn on billing.
    await chooseAi(dialog, "Gemini", true);
    expect(hintOf("Crie a sua chave de API Gemini", panel)).toMatchObject({
      text: "Ative o faturamento no projeto da chave. Sem faturamento, o Google pode usar o que os agentes enviam.",
      hidden: true,
    });
    expect(shownText(panel)).not.toContain("faturamento");
    expect(within(panel).getByRole("link", { name: "Abrir aistudio.google.com" }).getAttribute("href")).toBe(
      "https://aistudio.google.com/api-keys",
    );
    expect(within(panel).getByLabelText("Cole aqui").getAttribute("placeholder")).toBe("AQ.…");
    // A maker that publishes no prefix for its keys: no example in the field, never a bare "…".
    await chooseAi(dialog, "Z.ai", true);
    expect(within(panel).getByLabelText("Cole aqui").hasAttribute("placeholder")).toBe(false);
    await chooseAi(dialog, "Claude", true);
    expect(within(panel).getByLabelText("Cole aqui").getAttribute("placeholder")).toBe("sk-ant-…");
    expect(within(panel).queryByRole("button", { name: /^Sobre Crie a sua chave/ })).toBeNull();
    expect(panel.textContent).not.toContain("Salva.");
    // No greyed Save under an empty field: it comes up with a key to save.
    expect(within(panel).queryByRole("button", { name: "Salvar chave" })).toBeNull();
    await type(within(panel).getByLabelText("Cole aqui"), "sk-ant-api03-abcdefghijklmnop");
    await click(within(panel).getByRole("button", { name: "Salvar chave" }));
    await settle(4);
    expect(calls(state, "agents.addCredential")).toHaveLength(1);
    // Its end takes the place of its steps: she thinks with it, and the way to put it on more of them.
    expect(panel.isConnected).toBe(false);
    expect(titleOf(dialog)).toBe("A Ada já pensa com Claude");
    expect(calls(state, "agents.setBrain").at(-1)?.args.slice(0, 2)).toEqual([ORG_ID, ADA_ID]);
    expect(within(dialog).getByRole("button", { name: "Usar em mais agentes" })).toBeTruthy();
  });

  test("while a key saves, nothing that belongs to it moves: its maker and the field", async () => {
    const { api, dialog, choose } = await connect();
    api.agents.addCredential = () => new Promise(() => {});
    await choose("Chave de API");
    const panel = within(dialog).getByRole("region", { name: "Chave de API" });
    await type(within(panel).getByLabelText("Cole aqui"), "sk-ant-api03-abcdefghijklmnop");
    await click(within(panel).getByRole("button", { name: "Salvar chave" }));
    expect(within(panel).getByLabelText("Cole aqui").closest("fieldset[disabled]")).not.toBeNull();
    expect(aiSelect(dialog, "Provedor").hasAttribute("disabled")).toBe(true);
  });

  test("a sign-in started once the computer is ready is stopped on that computer when its panel goes", async () => {
    const workspace: AiComputer = { ...MAC, machineId: "managed_1", name: "Computador da Acme" };
    const { state, api, machines, dialog, choose, services } = await connect({
      computers: [],
      brain: { computer: null, machines: [] },
      setup: {
        step: "installing",
        secondsLeft: 330,
        expectedReadyAt: new Date(Date.now() + 330_000).toISOString(),
        notifyByEmail: true,
      },
    });
    const signIn = () =>
      within(dialog).getByRole("button", { name: "Entrar com Claude" }) as HTMLButtonElement | HTMLAnchorElement;
    expect((signIn() as HTMLButtonElement).disabled).toBe(true);
    // It turns ready while the person watches.
    const waiting = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => ({
      ...(await waiting(orgId, agentId)),
      computer: { machineId: "managed_1", name: "Computador da Acme", online: true },
    });
    machines?.setAiAccounts({ accounts: [], computers: [workspace] });
    machines?.setSetup({ state: "ready", machineId: "managed_1" });
    await act(async () => services.queryClient.invalidateQueries());
    await settle(8);
    await withPopup(() => click(signIn()));
    await settle(4);
    expect(calls(state, "machines.beginAccountLogin")[0]?.args).toEqual([ORG_ID, "managed_1", "claude_code"]);
    // Another plan: the sign-in stops where it runs.
    await choose("ChatGPT");
    expect(calls(state, "machines.cancelAccountLogin").map((c) => c.args)).toEqual([[ORG_ID, "managed_1", "login_1"]]);
  });

  test("on the Cloud the account's sign-in says the computer, never its name: asking it, the button, the code sent", async () => {
    const workspace: AiComputer = { ...MAC, machineId: "managed_1", name: "Computador da Acme" };
    const { state, api, dialog } = await connect({
      computers: [workspace],
      setup: { state: "ready", machineId: "managed_1" },
      brain: { computer: { machineId: "managed_1", name: "Computador da Acme", online: true } },
    });
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    const begin = api.machines.beginAccountLogin;
    let answer = () => {};
    api.machines.beginAccountLogin = async (...args) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return begin(...args);
    };
    await withPopup(async () => {
      await click(within(dialog).getByRole("button", { name: "Entrar com Claude" }));
      expect(shownText(panel)).toContain("Pedindo ao computador…");
      await act(async () => answer());
      await settle(6);
    });
    await type(within(panel).getByRole("textbox", { name: "Código do Claude" }), "c0de");
    expect(within(panel).getByRole("button", { name: "Enviar ao computador" })).toBeTruthy();
    // This sign-in's code goes by itself.
    await type(within(panel).getByRole("textbox", { name: "Código do Claude" }), "c0de#st4te");
    await sealed(panel, 4);
    expect(calls(state, "machines.sendAccountCode")).toHaveLength(1);
    expect(shownText(panel)).toContain("Código enviado. O computador está terminando de entrar.");
    // Its hints too.
    expect(panel.querySelector(".agp-addacct")?.textContent).not.toContain("Acme");
    // English puts the unnamed computer ("the computer") mid-sentence, never where a capital would go.
    const lines = (o: unknown): string[] => (typeof o === "string" ? [o] : Object.values(o as object).flatMap(lines));
    expect(lines(en.agentPage.work.brain.add).filter((l) => /(^|[.?!]\s+)\{\{computer\}\}/.test(l))).toEqual([]);
  });

  test("the agent's view failing to load again mid-sign-in: the steps stay, and nothing is stopped", async () => {
    const { state, api, dialog, services } = await connect();
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(6);
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(within(panel).getByRole("link", { name: "Abrir de novo" })).toBeTruthy();
    api.agents.brain = async () => {
      throw new ApiError(503, "unavailable", "Restarting");
    };
    await act(async () => services.queryClient.invalidateQueries({ queryKey: keys.agentBrain(ORG_ID, ADA_ID) }));
    await settle(6);
    expect(panel.textContent).not.toContain("Não foi possível carregar");
    expect(within(panel).getByRole("link", { name: "Abrir de novo" })).toBeTruthy();
    expect(calls(state, "machines.cancelAccountLogin")).toHaveLength(0);
  });

  test("one of the team alone, chosen once: another plan's steps are still for it, and only it signs in", async () => {
    const { state, machines, dialog, choose } = await connect({ crew: true });
    await click(within(dialog).getByRole("button", { name: "Escolher" }));
    for (const name of ["Ada", "Lia"]) await click(within(dialog).getByRole("checkbox", { name }));
    await click(within(dialog).getByRole("button", { name: "Usar este agente" }));
    await choose("Claude");
    await choose("ChatGPT");
    // For Atlas alone: one sign-in, no turns.
    expect(dialog.querySelector(".ai-strip")).toBeNull();
    machines?.endLogin("login_1", { state: "done", account: chatgptPlus });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(8);
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ATLAS_ID, { brain: "codex", account: "acct_plus" }],
    ]);
    expect(shownText(dialog)).toContain("O Atlas já pensa com o seu ChatGPT");
  });

  test("a hold on the workspace while its computer is prepared: the panel says the hold alone, sign-in off", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.ownerUserId = "u-walter";
    state.aiStatus = { any: false, agents: [{ agentId: ADA_ID, state: "no_ai", reason: "no_key" }] };
    const me = state.me;
    if (me) me.organizations = me.organizations.map((o) => ({ ...o, standing: { state: "hold", reason: null } }));
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.setSetup({ step: "installing", secondsLeft: 330, notifyByEmail: true });
    fakeMachinesOf.get(api)?.setAiAccounts({ accounts: [], computers: [] });
    const viewOf = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => ({
      ...(await viewOf(orgId, agentId)),
      ownSignIn: false,
      computer: null,
      machines: [],
    });
    await renderApp(`/org/${ORG_ID}?connect=ai`, { api });
    await settle(8);
    const dialog = screen().getByRole("dialog", { name: "Conectar uma IA para a Ada" });
    await pickPlan(dialog, "Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(panel.textContent).toContain("Os agentes deste workspace estão pausados para uma revisão.");
    expect(panel.textContent).not.toMatch(/Faltam|Avisamos|Você entra aqui/);
    expect((within(dialog).getByRole("button", { name: "Entrar com Claude" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe("whom the agent answers on the person's plan: one line once she thinks with it", () => {
  /** The end's line, its words alone, and the button that turns it. */
  const answers = (dialog: HTMLElement) => shownText(dialog.querySelector('.ai-turn[role="status"]') as HTMLElement);
  const press = (dialog: HTMLElement, name: string) => click(within(dialog).getByRole("button", { name }));

  test("only the person at first, with the plan's terms; the team let in and back, each saved at once", async () => {
    const { state, machines, dialog, choose } = await connect();
    await choose("ChatGPT");
    // Before the sign-in there is nobody to answer with it, so nothing asks.
    expect(shownText(dialog)).not.toMatch(/responde|atende/i);
    machines?.endLogin("login_1", { state: "done", account: chatgptPlus });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(8);
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { brain: "codex", account: "acct_plus" }],
    ]);
    expect(answers(dialog)).toContain("Com o seu plano, a Ada responde só a você.");
    expect(hintOf("os termos do plano", dialog).text).toContain("Os planos do ChatGPT são para uso pessoal.");
    await press(dialog, "Liberar para o time");
    expect(calls(state, "agents.setBrain").at(-1)?.args).toEqual([ORG_ID, ADA_ID, { onlyOwner: false }]);
    expect(answers(dialog)).toContain("A Ada responde a quem pode falar com ela.");
    await press(dialog, "Só para mim");
    expect(calls(state, "agents.setBrain").at(-1)?.args).toEqual([ORG_ID, ADA_ID, { onlyOwner: true }]);
    expect(answers(dialog)).toContain("Com o seu plano, a Ada responde só a você.");
    expect(screen().getAllByRole("dialog")).toHaveLength(1);
  });

  test("an agent that already answers others on that plan goes on doing so with another sign-in of it", async () => {
    const { state, dialog } = await connect({
      brain: { ownSignIn: true },
      computers: [{ ...MAC, own: { claude_code: { plan: "max" } } }],
      ada: { brain: { kind: "claude_code", model: "Sonnet" }, audience: { mode: "everyone", userIds: [] } },
    });
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    await click(within(panel).getByRole("button", { name: /^A conta que os seus agentes dividem/ }));
    await settle(4);
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { brain: "claude_code", account: null, onlyOwner: false }],
    ]);
    expect(answers(dialog)).toContain("A Ada responde a quem pode falar com ela.");
  });

  test("Só algumas pessoas with nobody picked: letting the team in lets nobody in, so it goes back and says to pick people", async () => {
    const { state, machines, dialog } = await connect({
      ada: { brain: { kind: "claude_code", model: "Sonnet" }, audience: { mode: "people", userIds: [] } },
    });
    machines?.endLogin("login_1", { state: "done", account: claudeMax });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(8);
    await press(dialog, "Liberar para o time");
    await settle(4);
    expect(calls(state, "agents.setBrain").at(-1)?.args).toEqual([ORG_ID, ADA_ID, { onlyOwner: false }]);
    expect(answers(dialog)).toContain("Com o seu plano, a Ada responde só a você.");
    expect(document.body.textContent).toContain(
      "A Ada só atende as pessoas escolhidas, e ninguém foi escolhido ainda. Escolha em Quem pode falar.",
    );
  });

  test("the computer's own sign-in, a Team seat there: the seat's terms, as that computer says its plan", async () => {
    const { dialog } = await connect({
      brain: { ownSignIn: true },
      computers: [{ ...MAC, own: { claude_code: { plan: "team" } } }],
    });
    await click(within(dialog).getByRole("button", { name: /^A conta que os seus agentes dividem/ }));
    await settle(4);
    expect(titleOf(dialog)).toBe("A Ada já pensa com a conta que os seus agentes dividem");
    expect(hintOf("os termos do plano", dialog).text).toBe(
      "Cada assento do Claude é de uma pessoa só. Deixar outras pessoas usarem o seu é uma zona cinzenta nos termos do Claude.",
    );
  });
});

describe("All agents: one plan for the team, a login per agent", () => {
  test("the team's first screen: whom on one line, the AIs as the list, one line each; the footer's note and Not now", async () => {
    const { dialog } = await connect({ crew: true });
    expect(titleOf(dialog)).toBe("Conectar uma IA para o time");
    const line = dialog.querySelector(".arrival-forline") as HTMLElement;
    expect(line.querySelectorAll(".ac-avatar")).toHaveLength(3);
    expect(shownText(line)).toBe("3 agentes sem IAEscolher");
    // No tabs and no select: the AIs are the list, a name each and nothing beside it (the free models say what they are). A plan that signs in once per
    // agent there says so on its steps, one agent at a time.
    expect(dialog.querySelector(".ai-picker")).toBeNull();
    expect(dialog.querySelector(".arrival-opts .ac-optrow__side")).toBeNull();
    // The footer: "Not now" alone, a plain button.
    const foot = dialog.querySelector(".ac-dialog__foot") as HTMLElement;
    expect(shownText(foot)).toBe("Agora não");
    expect(within(foot).getByRole("button", { name: "Agora não" }).classList.contains("ac-btn--ghost")).toBe(false);
  });

  test("Choose: one row per agent, all checked; the footer counts them, and the plan's steps are for those kept", async () => {
    const { dialog } = await connect({ crew: true });
    const boxes = () => [...dialog.querySelectorAll(".scope-row:not(.who-list__all) [role=checkbox]")];
    await click(within(dialog).getByRole("button", { name: "Escolher" }));
    expect(shownText(dialog)).toContain("Para quais agentes");
    expect(
      [...dialog.querySelectorAll(".scope-row:not(.who-list__all) .scope-row__text")].map((n) => n.textContent),
    ).toEqual(["Ada", "Atlas", "Lia"]);
    expect(boxes().map((b) => b.getAttribute("aria-checked"))).toEqual(["true", "true", "true"]);
    await click(boxes()[2] as HTMLElement);
    expect(shownText(dialog)).toContain("Selecionar todos2 de 3");
    // Cancel leaves it as it was, as Back does.
    await click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(shownText(dialog)).toContain("3 agentes sem IA");
    await click(within(dialog).getByRole("button", { name: "Escolher" }));
    for (const box of boxes()) await click(box);
    expect((within(dialog).getByRole("button", { name: /^Usar este/ }) as HTMLButtonElement).disabled).toBe(true);
    await click(boxes()[0] as HTMLElement);
    await click(boxes()[1] as HTMLElement);
    await click(within(dialog).getByRole("button", { name: "Usar estes 2" }));
    expect(shownText(dialog)).toContain("2 de 3 agentes sem IA");
    await pickPlan(dialog, "Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect([...panel.querySelectorAll(".ai-strip__face")].map((li) => li.getAttribute("title"))).toEqual([
      "Ada",
      "Atlas",
    ]);
    expect(shownText(panel)).toContain("1 de 2");
  });

  test("Claude for all: one sign-in per agent, the first one's account the next ones' hint, each agent its own login", async () => {
    const { state, machines, dialog } = await connect({ crew: true });
    const max = (n: number) =>
      account({
        id: `acct_${n}`,
        label: "Claude Max",
        plan: "max",
        provider: null,
        keyHint: null,
        email: "walt@acme.com",
      });
    for (const n of [1, 2, 3]) machines?.endLogin(`login_${n}`, { state: "done", account: max(n) });
    await pickPlan(dialog, "Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(facesOf(panel)).toEqual(["now", "next", "next"]);
    // One instruction at a time: how far along, whose turn, the help under it; the sign-in is the dialog's action.
    expect(hintOf("Entre com Claude para a Ada", panel).text).toBe(
      "É a mesma conta. O Claude só pede o login de novo para cada agente.",
    );
    expect(shownText(panel)).not.toContain("Um login por agente, com a mesma conta.");
    for (const [n, line] of [
      [1, "Entre com Claude para a Ada"],
      [2, "Entre com Claude para o Atlas"],
      [3, "Entre com Claude para a Lia"],
    ] as const) {
      expect(shownText(panel)).toContain(`${n} de 3`);
      expect(shownText(panel)).toContain(line);
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
      await settle(8);
    }
    // The first asks for no account; each next one names the first's to Claude's page, unseen.
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args[3])).toEqual([
      undefined,
      { email: "walt@acme.com" },
      { email: "walt@acme.com" },
    ]);
    // Each agent thinks with a login of its own, all under the account's name; none refused, none removed.
    expect(calls(state, "agents.setBrain").map((c) => [c.args[1], c.args[2]])).toEqual([
      [ADA_ID, { brain: "claude_code", account: "acct_1" }],
      [ATLAS_ID, { brain: "claude_code", account: "acct_2" }],
      [LIA_ID, { brain: "claude_code", account: "acct_3" }],
    ]);
    expect(calls(state, "machines.removeAccount")).toHaveLength(0);
    // They all woke: the team's words, every face checked, and whom they answer with the way to let the team in.
    expect(shownText(dialog)).toContain("O time acordou");
    expect(shownText(dialog)).toContain("Eles já pensam com o seu Claude");
    expect(facesOf(dialog)).toEqual(["done", "done", "done"]);
    expect(shownText(dialog)).toContain("Com o seu plano, eles respondem só a você.");
    await click(within(dialog).getByRole("button", { name: "Liberar para o time" }));
    await settle(4);
    expect(
      calls(state, "agents.setBrain")
        .slice(3)
        .map((c) => [c.args[1], c.args[2]]),
    ).toEqual([
      [ADA_ID, { onlyOwner: false }],
      [ATLAS_ID, { onlyOwner: false }],
      [LIA_ID, { onlyOwner: false }],
    ]);
  });

  test("a login that didn't end for one agent: said in its place, Skip passes over that agent, and the end says who stayed", async () => {
    const { state, machines, dialog } = await connect({ crew: true });
    const max = (n: number) =>
      account({
        id: `acct_${n}`,
        label: "Claude Max",
        plan: "max",
        provider: null,
        keyHint: null,
        email: "walt@acme.com",
      });
    machines?.endLogin("login_1", { state: "done", account: max(1) });
    machines?.endLogin("login_2", { state: "failed" });
    machines?.endLogin("login_3", { state: "done", account: max(3) });
    await pickPlan(dialog, "Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    for (const _ of [1, 2]) {
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
      await settle(8);
    }
    expect(shownText(panel)).toContain("2 de 3");
    expect(shownText(panel)).toContain("O login do Atlas não terminou");
    expect(shownText(panel)).toContain("Não deu para entrar nessa conta. Tente de novo.");
    expect(facesOf(panel)).toEqual(["done", "failed", "next"]);
    // Its way on is the footer: skip him, or try again.
    expect([...dialog.querySelectorAll(".arrival-chat__acts .ac-btn")].map((b) => b.textContent)).toEqual([
      "Pular o Atlas",
      "Tentar de novo",
    ]);
    await click(within(dialog).getByRole("button", { name: "Pular o Atlas" }));
    expect(shownText(panel)).toContain("Entre com Claude para a Lia");
    expect(facesOf(panel)).toEqual(["done", "failed", "now"]);
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(8);
    expect(calls(state, "agents.setBrain").map((c) => c.args[1])).toEqual([ADA_ID, LIA_ID]);
    expect(shownText(dialog)).toContain("2 agentes acordaram");
    expect(shownText(dialog)).toContain("O Atlas ficou sem IA: o login dele não terminou.");
    expect(facesOf(dialog)).toEqual(["done", "failed", "done"]);
    // Connecting him starts over for him alone: one agent, so no faces, only the sign-in.
    await click(within(dialog).getByRole("button", { name: "Conectar o Atlas" }));
    expect(within(dialog).getByRole("region", { name: "Seu plano do Claude" })).toBeTruthy();
    expect(dialog.querySelector(".ai-strip")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
  });

  test("Claude for all where one sign-in thinks for all of them: one sign-in, then every agent on that account", async () => {
    const SHARING: AiComputer = { ...MAC, shares: { claude_code: true, codex: true, key: true } };
    const { state, machines, dialog } = await connect({ crew: true, computers: [SHARING] });
    machines?.endLogin("login_1", { state: "done", account: { ...claudeMax, shared: true } });
    await pickPlan(dialog, "Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(hintOf("Um login só para todos.", panel).text).toBe("Todos dividem os limites do seu plano.");
    expect(shownText(panel)).not.toContain("Um login por agente");
    // No one at a time: one sign-in, its own words, and no faces.
    expect(panel.querySelector(".ai-strip")).toBeNull();
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(8);
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(1);
    expect(calls(state, "agents.setBrain").map((c) => [c.args[1], c.args[2]])).toEqual([
      [ADA_ID, { brain: "claude_code", account: "acct_max" }],
      [ATLAS_ID, { brain: "claude_code", account: "acct_max" }],
      [LIA_ID, { brain: "claude_code", account: "acct_max" }],
    ]);
    expect(shownText(dialog)).toContain("O time acordou");
    expect(shownText(dialog)).toContain("Eles já pensam com o seu Claude");
  });

  test("an account of the plan that already thinks for all of the person's agents: Use it, with no sign-in", async () => {
    const SHARING: AiComputer = { ...MAC, shares: { claude_code: true, codex: true, key: true } };
    const shared = { ...claudeMax, shared: true, usedBy: ["Atlas"], email: "walt@acme.com" };
    const { state, dialog } = await connect({ brain: { accounts: [shared] }, computers: [SHARING] });
    // On Claude's steps: which of the person's accounts, picked and one press away in the footer.
    expect(titleOf(dialog)).toBe("Qual conta do Claude a Ada vai usar?");
    const mine = within(dialog).getByRole("radiogroup", { name: "Suas contas do Claude no MacBook" });
    expect(within(mine).getAllByRole("radio")).toHaveLength(1);
    expect(shownText(mine)).toContain("Também usada por Atlas");
    // Another sign-in is behind the list's last line, and Back returns to the list.
    expect(within(dialog).queryByRole("button", { name: "Entrar com Claude" })).toBeNull();
    await click(within(dialog).getByRole("button", { name: "Entrar com outra conta do Claude" }));
    expect(within(dialog).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
    await click(within(dialog).getByRole("button", { name: "Voltar" }));
    await click(within(dialog).getByRole("button", { name: "Usar walt@acme.com" }));
    await settle(4);
    expect(calls(state, "agents.setBrain")[0]?.args).toEqual([
      ORG_ID,
      ADA_ID,
      { brain: "claude_code", account: "acct_max" },
    ]);
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(0);
    expect(titleOf(dialog)).toBe("A Ada já pensa com walt@acme.com");
  });

  test("an agent on the API key stays out of All agents: a plan would make it answer only its owner", async () => {
    const { state, dialog, choose, services } = await connect({ crew: true });
    state.aiStatus = {
      any: true,
      agents: [
        { agentId: ADA_ID, state: "no_ai", reason: "no_key" },
        { agentId: ATLAS_ID, state: "ready" },
        { agentId: LIA_ID, state: "no_ai", reason: "no_key" },
      ],
    };
    await act(async () => services.queryClient.invalidateQueries({ queryKey: keys.aiStatus(ORG_ID) }));
    await settle(4);
    await choose("Claude");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect([...panel.querySelectorAll(".ai-strip__face")].map((li) => li.getAttribute("title"))).toEqual([
      "Ada",
      "Lia",
    ]);
    expect(shownText(panel)).toContain("1 de 2");
  });

  test("GLM for all: one paste, the key sealed to one login per agent (in no request), each agent on its own", async () => {
    const { state, machines, dialog, choose } = await connect({ crew: true });
    const acct = (n: number) =>
      account({ id: `acct_${n}`, label: "GLM Coding", usedBy: [], provider: "zai", keyHint: "MnOp" });
    for (const n of [1, 2, 3]) machines?.endLogin(`login_${n}`, { state: "done", account: acct(n) });
    await choose("GLM Coding");
    const panel = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    // The steps look like one agent's: no sign-in per agent to say.
    expect(shownText(panel)).not.toContain("Um login por agente");
    expect(machines?.logins()).toEqual([]);
    const KEY = "0123456789abcdef0123456789abcdef.AbCdEfGhIjKlMnOp";
    await type(within(panel).getByLabelText("Chave do GLM Coding"), KEY);
    await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
    await sealed(panel);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual(
      [1, 2, 3].map(() => [ORG_ID, "machine_1", "claude_code", { provider: "zai" }]),
    );
    const boxes = machines?.logins().map((l) => JSON.stringify(l.box)) ?? [];
    expect(new Set(boxes).size).toBe(3);
    expect(JSON.stringify(state.calls)).not.toContain("0123456789abcdef");
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, ADA_ID, { brain: "claude_code", account: "acct_1" }],
      [ORG_ID, ATLAS_ID, { brain: "claude_code", account: "acct_2" }],
      [ORG_ID, LIA_ID, { brain: "claude_code", account: "acct_3" }],
    ]);
    // They all woke: the team's words in place of the panel.
    expect(shownText(dialog)).toContain("Eles já pensam com o seu GLM Coding");
    expect(within(dialog).queryByRole("button", { name: "Enviar ao MacBook" })).toBeNull();
    expect(calls(state, "machines.cancelAccountLogin")).toHaveLength(0);
  });

  test("GLM for all, closed midway: only the logins still running stop", async () => {
    const { state, machines, dialog, choose } = await connect({ crew: true });
    machines?.endLogin("login_1", { state: "done", account: account({ id: "acct_1" }) });
    await choose("GLM Coding");
    const panel = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    await type(
      within(panel).getByLabelText("Chave do GLM Coding"),
      "0123456789abcdef0123456789abcdef.AbCdEfGhIjKlMnOp",
    );
    await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
    await sealed(panel);
    await click(within(dialog).getByRole("button", { name: "Fechar" }));
    expect(calls(state, "machines.cancelAccountLogin").map((c) => c.args[2])).toEqual(["login_2", "login_3"]);
  });

  test("GLM for all as the server moves each agent: whom it's for and its steps hold while the logins land a poll apart", async () => {
    const { state, api, machines, dialog, choose, services } = await connect({ crew: true });
    serverMoves(state, api, GLM);
    const land = (n: number) =>
      machines?.endLogin(`login_${n}`, { state: "done", account: account({ id: `acct_${n}` }) });
    land(1);
    await choose("GLM Coding");
    const panel = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    await type(within(panel).getByLabelText("Chave do GLM Coding"), GLM_KEY);
    await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
    await sealed(panel);
    // Ada has an AI now, the first that had none: the panel stays on everyone, the key sent once.
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(3);
    // Until the last login lands, a line stands in for the key's field and its buttons.
    expect(within(panel).queryByLabelText("Chave do GLM Coding")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Enviar ao MacBook" })).toBeNull();
    expect(shownText(panel)).toContain("Chave enviada. O MacBook está terminando de entrar.");
    // Opening the key's page is no next step while it lands: the link takes no main button's look back.
    expect(within(panel).getByRole("link", { name: "Abrir z.ai" }).className).not.toContain("ac-btn--primary");
    for (const n of [2, 3]) {
      land(n);
      const poll = keys.accountLogin(ORG_ID, "machine_1", `login_${n}`);
      await act(() => services.queryClient.invalidateQueries({ queryKey: poll }));
      await settle(12);
    }
    // They all woke: the team's words in place of the panel.
    expect(shownText(dialog)).toContain("Eles já pensam com o seu GLM Coding");
    expect(calls(state, "agents.setBrain").map((c) => c.args[1])).toEqual([ADA_ID, ATLAS_ID, LIA_ID]);
    expect(calls(state, "machines.cancelAccountLogin")).toHaveLength(0);
  });

  test("GLM for all keeps the last login when AI status updates ahead of the directory", async () => {
    const { state, api, machines, dialog, choose, services } = await connect({ crew: true });
    const before = structuredClone(await api.agents.list(ORG_ID));
    api.agents.list = async () => before;
    serverMoves(state, api, GLM);
    const land = (n: number) =>
      machines?.endLogin(`login_${n}`, { state: "done", account: account({ id: `acct_${n}` }) });
    land(1);
    land(2);
    await choose("GLM Coding");
    const panel = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    await type(within(panel).getByLabelText("Chave do GLM Coding"), GLM_KEY);
    await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
    await sealed(panel);
    expect(calls(state, "agents.setBrain").map((c) => c.args[1])).toEqual([ADA_ID, ATLAS_ID]);
    expect(calls(state, "machines.cancelAccountLogin")).toHaveLength(0);
    land(3);
    const poll = keys.accountLogin(ORG_ID, "machine_1", "login_3");
    await act(() => services.queryClient.invalidateQueries({ queryKey: poll }));
    await settle(12);
    expect(shownText(dialog)).toContain("Eles já pensam com o seu GLM Coding");
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(3);
    expect(calls(state, "agents.setBrain").map((c) => c.args[1])).toEqual([ADA_ID, ATLAS_ID, LIA_ID]);
  });

  test("GLM for all, one login failing: that agent waits, and Try again signs in only that one", async () => {
    const { state, api, machines, dialog, choose } = await connect({ crew: true });
    serverMoves(state, api, GLM);
    machines?.endLogin("login_1", { state: "done", account: account({ id: "acct_1" }) });
    machines?.endLogin("login_2", { state: "done", account: account({ id: "acct_2" }) });
    machines?.endLogin("login_3", { state: "failed" });
    await choose("GLM Coding");
    const panel = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    const send = async () => {
      await type(within(panel).getByLabelText("Chave do GLM Coding"), GLM_KEY);
      await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
      await sealed(panel);
    };
    await send();
    expect(shownText(panel)).toContain("Não deu para entrar nessa conta. Tente de novo.");
    // Lia's login ended without her: nothing signs her in until the key goes again.
    expect(calls(state, "agents.setBrain").map((c) => c.args[1])).toEqual([ADA_ID, ATLAS_ID]);
    machines?.endLogin("login_4", { state: "done", account: account({ id: "acct_4" }) });
    await click(within(panel).getByRole("button", { name: "Tentar de novo" }));
    await send();
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(4);
    expect(calls(state, "agents.setBrain").map((c) => [c.args[1], (c.args[2] as { account: string }).account])).toEqual(
      [
        [ADA_ID, "acct_1"],
        [ATLAS_ID, "acct_2"],
        [LIA_ID, "acct_4"],
      ],
    );
    // They all woke: the team's words in place of the panel.
    expect(shownText(dialog)).toContain("Eles já pensam com o seu GLM Coding");
  });

  test("every agent put on the plan somewhere else meanwhile: its end says they think with it, with no key to send", async () => {
    const { state, dialog, choose, services } = await connect({ crew: true });
    const crew = [ADA_ID, ATLAS_ID, LIA_ID];
    for (const a of state.agents) if (crew.includes(a.id)) a.brain = GLM;
    state.aiStatus = { any: true, agents: crew.map((agentId) => ({ agentId, state: "ready" })) };
    await act(async () => {
      await services.queryClient.invalidateQueries({ queryKey: keys.agents(ORG_ID) });
      await services.queryClient.invalidateQueries({ queryKey: keys.aiStatus(ORG_ID) });
    });
    await settle(4);
    await choose("GLM Coding");
    expect(titleOf(dialog)).toBe("O time acordou");
    expect(shownText(dialog)).toContain("Eles já pensam com o seu GLM Coding");
    expect(within(dialog).queryByLabelText("Chave do GLM Coding")).toBeNull();
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(0);
  });

  test("ChatGPT for all, once one login per agent holds: one sign-in at a time, the faces ticking", async () => {
    const was = LOGIN_PER_AGENT.codex;
    (LOGIN_PER_AGENT as { codex: boolean }).codex = true;
    try {
      const { state, api, machines, dialog, choose } = await connect({ crew: true });
      const plus = (n: number, email: string) =>
        account({ id: `acct_${n}`, kind: "codex", label: "ChatGPT Plus", provider: null, keyHint: null, email });
      machines?.endLogin("login_1", { state: "done", account: plus(1, "walt@acme.com") });
      machines?.endLogin("login_2", { state: "done", account: plus(2, "other@acme.com") });
      await choose("ChatGPT");
      const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
      expect(facesOf(panel)).toEqual(["now", "next", "next"]);
      expect(shownText(panel)).toContain("Entre com ChatGPT para a Ada");
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
      await settle(8);
      expect(calls(state, "agents.setBrain")[0]?.args).toEqual([ORG_ID, ADA_ID, { brain: "codex", account: "acct_1" }]);
      expect(facesOf(panel)).toEqual(["done", "now", "next"]);
      expect(drawnAs(panel.querySelector('.ai-strip__face[data-state="done"] .ai-strip__badge svg'), "check")).toBe(
        true,
      );
      // Atlas lands on another account than Ada's, whose limits they all share: said in the turn's place, nothing
      // assigned until the person chooses, in the footer: skip him, use it, or try again.
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
      await settle(8);
      expect(shownText(panel)).toContain("O login do Atlas não terminou");
      expect(shownText(panel)).toContain(
        "O ChatGPT entrou como other@acme.com, não como walt@acme.com. Saia na página do ChatGPT e tente de novo.",
      );
      expect(calls(state, "agents.setBrain")).toHaveLength(1);
      expect(calls(state, "machines.removeAccount")).toHaveLength(0);
      const off = (name: string) => within(dialog).getByRole<HTMLButtonElement>("button", { name }).disabled;
      expect([off("Pular o Atlas"), off("Tentar de novo")]).toEqual([false, false]);
      // While that account is being given to him, neither skipping him nor another try.
      const setBrain = api.agents.setBrain;
      let answer = () => {};
      api.agents.setBrain = async (...args) => {
        await new Promise<void>((done) => {
          answer = done;
        });
        return setBrain(...args);
      };
      await click(within(dialog).getByRole("button", { name: "Usar other@acme.com" }));
      expect([off("Pular o Atlas"), off("Tentar de novo")]).toEqual([true, true]);
      answer();
      await settle(4);
      expect(calls(state, "agents.setBrain")[1]?.args).toEqual([
        ORG_ID,
        ATLAS_ID,
        { brain: "codex", account: "acct_2" },
      ]);
      expect(facesOf(panel)).toEqual(["done", "done", "now"]);
      expect(calls(state, "machines.removeAccount")).toHaveLength(0);
    } finally {
      (LOGIN_PER_AGENT as { codex: boolean }).codex = was;
    }
  });

  test("a turn that came back as another account than the first's: Try again removes that new login first", async () => {
    const was = LOGIN_PER_AGENT.codex;
    (LOGIN_PER_AGENT as { codex: boolean }).codex = true;
    try {
      const { state, machines, dialog, choose } = await connect({ crew: true });
      const plus = (n: number, email: string) =>
        account({ id: `acct_${n}`, kind: "codex", label: "ChatGPT Plus", provider: null, keyHint: null, email });
      machines?.endLogin("login_1", { state: "done", account: plus(1, "walt@acme.com") });
      machines?.endLogin("login_2", { state: "done", account: plus(2, "other@acme.com") });
      await choose("ChatGPT");
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
      await settle(8);
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
      await settle(8);
      await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
      expect(calls(state, "machines.removeAccount").map((c) => c.args[2])).toEqual(["acct_2"]);
      expect(calls(state, "agents.setBrain")).toHaveLength(1);
      const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
      expect(shownText(panel)).toContain("Entre com ChatGPT para o Atlas");
      expect(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })).toBeTruthy();
    } finally {
      (LOGIN_PER_AGENT as { codex: boolean }).codex = was;
    }
  });

  test("ChatGPT signs in as an account already there: said plainly, with Try again, and Use while it's free", async () => {
    const { state, machines, dialog, choose } = await connect();
    machines?.endLogin("login_1", { state: "failed", duplicate: { label: "ChatGPT Plus", account: chatgptPlus } });
    await choose("ChatGPT");
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(8);
    expect(shownText(dialog)).toContain(
      "O ChatGPT entrou como rafael@gmail.com, uma conta que você já conectou. Para usar outra, saia na página do ChatGPT e tente de novo.",
    );
    // No address the person never typed, and nothing saved until they choose.
    expect(shownText(dialog)).not.toMatch(/Para usar \S+@/);
    expect(calls(state, "agents.setBrain")).toHaveLength(0);
    // Its two buttons under the note's words; they stack when they don't fit.
    const use = within(dialog).getByRole("button", { name: "Usar rafael@gmail.com" });
    expect(use.parentElement?.className).toBe("ac-acts");
    expect(use.parentElement?.parentElement?.className).toBe("ai-panel__row");
    await click(use);
    await settle(4);
    expect(calls(state, "agents.setBrain")[0]?.args).toEqual([
      ORG_ID,
      ADA_ID,
      { brain: "codex", account: "acct_plus" },
    ]);
    expect(titleOf(dialog)).toBe("A Ada já pensa com rafael@gmail.com");
  });

  test("an account already there that thinks for another agent, or one an older server doesn't send: only Try again", async () => {
    for (const duplicate of [
      { label: "ChatGPT Plus", account: { ...chatgptPlus, usedBy: ["Theo"] } },
      { label: "ChatGPT Plus", account: { ...chatgptPlus, status: "signed_out" as const } },
      { label: "ChatGPT Plus" },
    ]) {
      const { machines, dialog, choose } = await connect();
      machines?.endLogin("login_1", { state: "failed", duplicate });
      await choose("ChatGPT");
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
      await settle(8);
      const who = "account" in duplicate ? "rafael@gmail.com" : "ChatGPT Plus";
      expect(shownText(dialog)).toContain(`O ChatGPT entrou como ${who}, uma conta que você já conectou.`);
      const retry = within(dialog).getByRole("button", { name: "Tentar de novo" });
      expect(retry.parentElement?.className).toBe("ai-panel__row");
      expect(within(dialog).queryByRole("button", { name: /^Usar / })).toBeNull();
      cleanup();
    }
  });

  test("a ChatGPT account already on the computer, signed out: Entrar de novo on it by default, Outra conta for a new one", async () => {
    const gpt = {
      ...account({ id: "acct_gpt", kind: "codex", label: "ChatGPT", provider: null, keyHint: null }),
      email: "walt@acme.com",
      status: "signed_out" as const,
      machineId: "machine_1",
      computer: "MacBook",
    };
    const { state, dialog, choose } = await connect({ accounts: [gpt] });
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(panel.textContent).toContain(
      "A sessão de walt@acme.com acabou aqui. Entre de novo nela e os agentes dela continuam com ela.",
    );
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([
      [ORG_ID, "machine_1", "codex", { accountId: "acct_gpt" }],
    ]);
    // Another account instead: the sign-in on the computer stops, and a new one starts on its button.
    await click(within(panel).getByRole("button", { name: "Outra conta" }));
    expect(calls(state, "machines.cancelAccountLogin").map((c) => c.args)).toEqual([[ORG_ID, "machine_1", "login_1"]]);
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)[1]).toEqual([ORG_ID, "machine_1", "codex"]);
  });

  test("a ChatGPT account already signed in there for no agent: Entrar de novo first, beside Outra conta, so a retry makes no new one", async () => {
    const gpt = {
      ...account({ id: "acct_gpt", kind: "codex", label: "ChatGPT", provider: null, keyHint: null }),
      email: "walt@acme.com",
      machineId: "machine_1",
      computer: "MacBook",
    };
    const { state, dialog, choose } = await connect({ accounts: [gpt] });
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(panel.textContent).toContain("Você já tem walt@acme.com aqui. Entre de novo nela, ou use outra conta.");
    expect(within(dialog).queryByRole("button", { name: "Entrar com ChatGPT" })).toBeNull();
    // Both ways on are the dialog's own, the account's first.
    const again = within(dialog).getByRole("button", { name: "Entrar de novo" });
    expect(again.className).toContain("primary");
    expect(again.previousElementSibling?.textContent).toBe("Outra conta");
    await click(again);
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([
      [ORG_ID, "machine_1", "codex", { accountId: "acct_gpt" }],
    ]);
  });

  test("another agent's own ChatGPT login is never offered again: signing in to it would sign that agent out", async () => {
    const gpt = {
      ...account({ id: "acct_gpt", kind: "codex", label: "ChatGPT", provider: null, keyHint: null }),
      email: "walt@acme.com",
      usedBy: ["Atlas"],
      shared: false,
      machineId: "machine_1",
      computer: "MacBook",
    };
    const { state, dialog, choose } = await connect({ accounts: [gpt] });
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    expect(panel.textContent).not.toContain("Você já tem ChatGPT aqui");
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([[ORG_ID, "machine_1", "codex"]]);
  });

  test("signing in again: no address asked, the account's own goes to Claude's sign-in as its hint", async () => {
    const out = { ...claudeMax, status: "signed_out" as const, email: "walt@acme.com" };
    const { state, dialog } = await connect({
      brain: { brain: "claude_code", account: "acct_max", accounts: [out] },
    });
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    expect(panel.querySelector("input")).toBeNull();
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([
      [ORG_ID, "machine_1", "claude_code", { accountId: "acct_max", email: "walt@acme.com" }],
    ]);
    // Which account it is, said as everywhere one signs in again; nothing asks for it, before the code or after.
    expect(shownText(panel)).toContain("Entre de novo como walt@acme.com.");
    expect([...panel.querySelectorAll("input")].map((i) => i.getAttribute("aria-label"))).toEqual(["Código do Claude"]);
  });

  test("signing in again as another account: the account stays, both addresses said, Usar offered, Try again signs in to it once more", async () => {
    const out = { ...claudeMax, status: "signed_out" as const, email: "walt@acme.com" };
    const pessoal = { ...claudeMax, id: "acct_pessoal", label: "Pessoal", email: "walt@gmail.com" };
    for (const duplicate of [{ label: "Pessoal", account: pessoal }, undefined]) {
      const { state, machines, dialog } = await connect({
        brain: { brain: "claude_code", account: "acct_max", accounts: [out] },
      });
      machines?.endLogin("login_1", {
        state: "failed",
        signedInAs: "walt@gmail.com",
        ...(duplicate ? { duplicate } : {}),
      });
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
      await settle(8);
      expect(shownText(dialog)).toContain(
        "O Claude entrou como walt@gmail.com, não como walt@acme.com. Saia na página do Claude e tente de novo.",
      );
      expect(calls(state, "agents.setBrain")).toHaveLength(0);
      // One the person already connected, free, may think for Ada instead; an account of its own is kept for the
      // account's agents.
      expect(within(dialog).getByRole("button", { name: "Usar walt@gmail.com" })).toBeTruthy();
      await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
      await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
      await settle(6);
      expect(calls(state, "machines.beginAccountLogin").map((c) => c.args[3])).toEqual([
        { accountId: "acct_max", email: "walt@acme.com" },
        { accountId: "acct_max", email: "walt@acme.com" },
      ]);
      expect(calls(state, "machines.removeAccount")).toHaveLength(0);
      cleanup();
    }
  });

  test("a hint the server refuses only steered Claude's page: the sign-in starts again without it", async () => {
    const out = { ...claudeMax, status: "signed_out" as const, email: "o'brien@acme.com" };
    const { state, api, dialog } = await connect({
      brain: { brain: "claude_code", account: "acct_max", accounts: [out] },
    });
    const begin = api.machines.beginAccountLogin;
    api.machines.beginAccountLogin = async (orgId, machineId, kind, options = {}) => {
      if (options.email) throw new ApiError(400, "account.invalid_email", "Use a plain email address");
      return begin(orgId, machineId, kind, options);
    };
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(6);
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args[3])).toEqual([{ accountId: "acct_max" }]);
    expect(within(dialog).getByRole("link", { name: "Abrir de novo" })).toBeTruthy();
    expect(shownText(dialog)).not.toContain("não respondeu");
  });
});

describe("A sign-in through a restart of the server or a reconnect of its computer", () => {
  afterEach(() => setSystemTime());

  /**
   * "Conectar uma IA" with the clock stopped; `ask(after, error)` asks everything again `after` ms later, each read of
   * a sign-in failing with `error`, or with what it gives for that login (none: the computer's answer).
   */
  async function reconnecting(options: Parameters<typeof connect>[0] = {}) {
    const start = Date.now();
    setSystemTime(new Date(start));
    const env = await connect(options);
    const { api, services } = env;
    const read = api.machines.accountLogin;
    const ask = async (after: number, error?: Error | ((loginId: string) => Error | undefined)) => {
      setSystemTime(new Date(start + after));
      api.machines.accountLogin = async (orgId, machineId, loginId) => {
        const failed = typeof error === "function" ? error(loginId) : error;
        if (failed) throw failed;
        return read(orgId, machineId, loginId);
      };
      await act(() => services.queryClient.invalidateQueries());
      await settle(8);
    };
    return { ...env, ask };
  }
  const offline = new ApiError(409, "machine.offline", "The computer MacBook is offline.");
  const proxy = new ApiError(502, "http_502", "Bad Gateway");
  /** Ada's view says her computer is online only while `online()` does. */
  const viewOnline = (api: ReturnType<typeof createFakeApi>, online: () => boolean) => {
    const viewOf = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => {
      const view = await viewOf(orgId, agentId);
      return { ...view, computer: view.computer && { ...view.computer, online: online() } };
    };
  };

  test("reads failing for 20 s, then signed in: Reconectando meanwhile, never a failure, and the agent thinks with it", async () => {
    const { state, machines, dialog, choose, ask } = await reconnecting();
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(6);
    expect(shownText(panel)).toContain("Esperando");
    // The server restarts: no answer, then only the proxy's, then its computer reconnecting.
    for (const [after, error] of [
      [2_000, new TypeError("Failed to fetch")],
      [9_000, new ApiError(502, "http_502", "Bad Gateway")],
      [20_000, offline],
    ] as const) {
      await ask(after, error);
      expect(shownText(panel)).toContain("Reconectando…");
      expect(within(panel).getByLabelText("Código para o ChatGPT").textContent).toBe("ABCD-1234");
      expect(shownText(panel)).not.toMatch(/Não deu para entrar|não respondeu/);
    }
    machines?.endLogin("login_1", { state: "done", account: chatgptPlus });
    await ask(22_000);
    expect(titleOf(dialog)).toBe("A Ada já pensa com rafael@gmail.com");
    expect(shownText(dialog)).not.toMatch(/Não deu para entrar|não respondeu/);
    expect(calls(state, "agents.setBrain").map((c) => c.args[2])).toEqual([{ brain: "codex", account: "acct_plus" }]);
  });

  test("reads failing for the whole wait from the first: the computer didn't answer, with Tentar de novo, which starts nothing", async () => {
    const { state, dialog, ask } = await reconnecting();
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(6);
    // The first failed read comes after five quiet minutes (a page in the background reads nothing): the wait
    // starts there.
    const quiet = 5 * 60_000;
    await ask(quiet, proxy);
    expect(shownText(panel)).toContain("Reconectando…");
    await ask(quiet + LOGIN_RECONNECT_MS - 1_000, proxy);
    expect(shownText(panel)).toContain("Reconectando…");
    expect(within(panel).getByRole("textbox", { name: "Código do Claude" })).toBeTruthy();
    await ask(quiet + LOGIN_RECONNECT_MS, proxy);
    expect(shownText(panel)).toContain("O MacBook não respondeu. Tente de novo em instantes.");
    expect(within(panel).queryByRole("textbox", { name: "Código do Claude" })).toBeNull();
    await click(within(panel).getByRole("button", { name: "Tentar de novo" }));
    // That sign-in stops on the computer; the next starts on its button.
    expect(calls(state, "machines.cancelAccountLogin").map((c) => c.args[2])).toEqual(["login_1"]);
    expect(within(dialog).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(1);
  });

  test("what the computer says while reads fail shows at once: the CLI that exited without signing in", async () => {
    const { machines, dialog, choose, ask } = await reconnecting();
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(6);
    await ask(5_000, offline);
    expect(shownText(panel)).toContain("Reconectando…");
    machines?.endLogin("login_1", { state: "failed", error: "Codex couldn't sign in" });
    await ask(6_000);
    expect(shownText(panel)).toContain("Não deu para entrar nessa conta. Tente de novo.");
    expect(within(panel).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("its computer offline for a moment mid-sign-in: the steps stay, and the same sign-in ends it, never a second", async () => {
    const { state, api, machines, dialog, choose, ask } = await reconnecting();
    let online = true;
    viewOnline(api, () => online);
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(6);
    // Its runner reconnects: the agent's view says offline, and the sign-in can't be read.
    online = false;
    await ask(10_000, offline);
    expect(shownText(panel)).toContain("Reconectando…");
    expect(within(panel).getByLabelText("Código para o ChatGPT").textContent).toBe("ABCD-1234");
    expect(shownText(panel)).not.toContain("está offline agora");
    expect(within(panel).queryByRole("button", { name: "Usar uma chave de API agora" })).toBeNull();
    expect(calls(state, "machines.cancelAccountLogin")).toHaveLength(0);
    // Back, and the person typed the code on ChatGPT's page meanwhile.
    online = true;
    machines?.endLogin("login_1", { state: "done", account: chatgptPlus });
    await ask(25_000);
    expect(titleOf(dialog)).toBe("A Ada já pensa com rafael@gmail.com");
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(1);
    expect(calls(state, "machines.cancelAccountLogin")).toHaveLength(0);
  });

  test("GLM for all while the logins can't be read: Reconectando, then each agent on its own login", async () => {
    const { state, api, machines, dialog, choose, ask } = await reconnecting({ crew: true });
    serverMoves(state, api, GLM);
    machines?.endLogin("login_1", { state: "done", account: account({ id: "acct_1" }) });
    await choose("GLM Coding");
    const panel = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    // The server restarts right after the key went to the first login.
    const read = api.machines.accountLogin;
    api.machines.accountLogin = async (orgId, machineId, loginId) => {
      if (loginId !== "login_1") throw new ApiError(502, "http_502", "Bad Gateway");
      return read(orgId, machineId, loginId);
    };
    await type(within(panel).getByLabelText("Chave do GLM Coding"), GLM_KEY);
    await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
    await sealed(panel);
    expect(shownText(panel)).toContain("Reconectando…");
    expect(shownText(panel)).not.toMatch(/Não deu para entrar|não respondeu/);
    for (const n of [2, 3]) machines?.endLogin(`login_${n}`, { state: "done", account: account({ id: `acct_${n}` }) });
    await ask(20_000);
    // They all woke: the team's words in place of the panel.
    expect(shownText(dialog)).toContain("Eles já pensam com o seu GLM Coding");
    expect(calls(state, "agents.setBrain").map((c) => c.args[1])).toEqual([ADA_ID, ATLAS_ID, LIA_ID]);
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(3);
    expect(calls(state, "machines.cancelAccountLogin")).toHaveLength(0);
  });

  test("not one read answered from the sign-in's start, for the whole wait: the computer didn't answer", async () => {
    const { api, dialog, choose, ask } = await reconnecting();
    await choose("ChatGPT");
    const panel = within(dialog).getByRole("region", { name: "Seu plano do ChatGPT" });
    api.machines.accountLogin = async () => {
      throw proxy;
    };
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com ChatGPT" })));
    await settle(6);
    expect(shownText(panel)).toContain("Reconectando…");
    await ask(LOGIN_RECONNECT_MS - 1_000, proxy);
    expect(shownText(panel)).toContain("Reconectando…");
    await ask(LOGIN_RECONNECT_MS, proxy);
    expect(shownText(panel)).toContain("O MacBook não respondeu. Tente de novo em instantes.");
  });

  test("GLM for all: a login unanswered for the whole wait and one whose read fails once, both signed in after: each agent on its own login", async () => {
    const { state, api, machines, dialog, choose, ask } = await reconnecting({ crew: true });
    serverMoves(state, api, GLM);
    machines?.endLogin("login_1", { state: "done", account: account({ id: "acct_1" }) });
    await choose("GLM Coding");
    const panel = within(dialog).getByRole("region", { name: "GLM Coding Plan" });
    // Atlas's login can't be read; Lia's first read gets the server's own error.
    const fails: Record<string, Error> = { login_2: proxy, login_3: new ApiError(500, "internal", "Internal error") };
    await ask(0, (loginId) => fails[loginId]);
    await type(within(panel).getByLabelText("Chave do GLM Coding"), GLM_KEY);
    await click(within(panel).getByRole("button", { name: "Enviar ao MacBook" }));
    await sealed(panel);
    expect(shownText(panel)).toContain("Não deu para entrar nessa conta. Tente de novo.");
    await ask(LOGIN_RECONNECT_MS, (loginId) => (loginId === "login_2" ? proxy : undefined));
    expect(shownText(panel)).toContain("O MacBook não respondeu. Tente de novo em instantes.");
    // Both went on on the computer, and an answer picks each up again.
    for (const n of [2, 3]) machines?.endLogin(`login_${n}`, { state: "done", account: account({ id: `acct_${n}` }) });
    await ask(LOGIN_RECONNECT_MS + 2_000);
    // They all woke: the team's words in place of the panel.
    expect(shownText(dialog)).toContain("Eles já pensam com o seu GLM Coding");
    expect(calls(state, "agents.setBrain").map((c) => c.args[1])).toEqual([ADA_ID, ATLAS_ID, LIA_ID]);
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(3);
    expect(calls(state, "machines.cancelAccountLogin")).toHaveLength(0);
  });

  test("Claude's code pasted while its computer is offline mid-sign-in waits for Enviar: nothing blames the code, and it goes once the computer is back", async () => {
    const { state, api, dialog, ask } = await reconnecting();
    let online = true;
    viewOnline(api, () => online);
    const panel = within(dialog).getByRole("region", { name: "Seu plano do Claude" });
    await withPopup(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
    await settle(6);
    online = false;
    const sendCode = api.machines.sendAccountCode;
    let tries = 0;
    api.machines.sendAccountCode = async () => {
      tries++;
      throw offline;
    };
    await ask(10_000, offline);
    expect(shownText(panel)).toContain("Reconectando…");
    const field = within(panel).getByRole("textbox", { name: "Código do Claude" }) as HTMLInputElement;
    await type(field, "c0de#st4te");
    await settle(6);
    expect(tries).toBe(0);
    expect(field.value).toBe("c0de#st4te");
    expect(shownText(panel)).not.toContain("Não deu para enviar o código");
    const send = within(panel).getByRole("button", { name: "Enviar ao MacBook" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    online = true;
    api.machines.sendAccountCode = sendCode;
    await ask(20_000);
    expect(send.disabled).toBe(false);
    await click(send);
    await sealed(panel, 6);
    expect(calls(state, "machines.sendAccountCode")).toHaveLength(1);
    expect(shownText(panel)).toContain("Código enviado. O MacBook está terminando de entrar.");
    expect(calls(state, "machines.beginAccountLogin")).toHaveLength(1);
  });
});
