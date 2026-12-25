import { afterEach, describe, expect, test } from "bun:test";
import type { AiAccounts, AiComputer } from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { aiRows, rowMain, rowState, rowSub, accountRows as rows, rowTitle, rowUses } from "./ai-rows";
import { ADA_ID, createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { shownText } from "./hint";
import { afterSealing, renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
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
const base = {
  kind: "claude_code" as const,
  plan: null,
  status: "active" as const,
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
};
const WORK: AiAccounts["accounts"][number] = {
  ...base,
  id: "acct_work",
  label: "Trabalho",
  email: "walt@acme.com",
  plan: "team",
  usedBy: ["Ada"],
  usage: {
    windows: [{ kind: "five_hour", usedPercent: 84, resetsAt: "2099-01-01T15:40:00.000Z" }],
    source: "probe",
    at: new Date().toISOString(),
  },
};
const MINIMAX: AiAccounts["accounts"][number] = {
  ...base,
  id: "acct_mm",
  label: "MiniMax",
  email: null,
  usedBy: [],
  provider: "minimax",
  keyHint: "MnOp",
};

async function page(accounts: AiAccounts["accounts"], role: "owner" | "member" = "owner", computers = [MAC]) {
  const state = seedState();
  if (state.me?.organizations[0]) state.me.organizations[0].role = role;
  const api = createFakeApi(state);
  fakeMachinesOf.get(api)?.setAiAccounts({ accounts, computers });
  // The old address of Contas de IA: it opens IA e uso, where the accounts are now.
  await renderApp(`/org/${ORG_ID}/settings/keys`, { api });
  await settle(6);
  return { state, api };
}

/** An account opened from its row: its detail. */
async function opened(row: HTMLElement | undefined) {
  await click(rowMain(row));
  return screen().getAllByRole("dialog").at(-1) as HTMLElement;
}

/** Its ⋯ opened, as the keys open it. */
async function more(detail: HTMLElement) {
  const button = within(detail).getByRole("button", { name: /^Mais sobre / });
  button.focus();
  await act(async () => {
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(2);
}

/** What its ⋯ offers, by name. */
async function action(detail: HTMLElement, name: string) {
  await more(detail);
  return within(screen().getByRole("menu")).getByRole("menuitem", { name });
}

/** Every item its ⋯ offers. */
async function actions(detail: HTMLElement) {
  await more(detail);
  const items = within(screen().getByRole("menu"))
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  await settle(2);
  return items;
}

describe("IA e uso: the viewer's own accounts", () => {
  test("a Gemini account's detail not read yet says its limits weren't read, never that Google doesn't share them", async () => {
    const gemini: AiAccounts["accounts"][number] = {
      ...base,
      kind: "antigravity",
      id: "acct_gemini",
      label: "Gemini",
      email: "ana@example.com",
      usedBy: ["Ada"],
    };
    await page([gemini]);
    const detail = await opened(rows()[0]);
    expect(detail.textContent).toContain("Os limites ainda não foram lidos.");
    expect(detail.textContent).not.toContain("não mostra o uso");
  });

  test("the old address opens IA e uso; Conectar uma IA is on the page's header (or in its empty state), and opens the one flow", async () => {
    // Walter's agents all think, and he has an account already.
    const state = seedState();
    for (const a of state.agents) a.ownerUserId = "u-walter";
    state.aiStatus = { any: true, agents: state.agents.map((a) => ({ agentId: a.id, state: "ready" as const })) };
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.setAiAccounts({ accounts: [WORK], computers: [MAC] });
    const { router } = await renderApp(`/org/${ORG_ID}/settings/keys`, { api });
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/usage`);
    // One way to add an AI: on the page's header, or in its empty state with nothing at all.
    const [connect, ...more] = screen().getAllByRole("button", { name: "Conectar uma IA" });
    expect(more).toEqual([]);
    expect(connect?.closest(".ac-empty, .settings__head-acts")).not.toBeNull();
    await act(async () => fireEvent.click(connect as HTMLElement));
    await settle(4);
    // Every agent already thinks: the makers one line each, with nobody to choose before one is in.
    const dialog = screen().getAllByRole("dialog", { name: "Conectar uma IA" }).at(-1) as HTMLElement;
    expect(within(dialog).getByRole("button", { name: "Claude" })).toBeTruthy();
    expect(within(dialog).queryByRole("group", { name: "Qual IA eles vão usar?" })).toBeNull();
  });

  test("a member sees their own accounts, one line each, and which keys there are; an admin manages the keys there", async () => {
    const member = await page([WORK, MINIMAX], "member");
    // Looking at the plans asks the computers for fresh usage.
    expect(member.state.calls.some((c) => c.method === "machines.refreshAccountUsage")).toBe(true);
    const [work, mm] = rows();
    // Its name, its plan alone (the viewer's own), its window closest to the limit, then who uses it.
    expect(rowTitle(work)).toBe("Trabalho");
    expect(rowSub(work)).toBe("Team");
    expect(rowState(work)).toContain("5 horas 84% usado");
    expect(within(work as HTMLElement).getAllByRole("meter")).toHaveLength(1);
    expect(rowUses(work).textContent).toContain("1 agente");
    // A coding plan's key: its maker's mark; opened, its key's end and the way to a new key.
    expect(mm?.querySelector('[data-mark="minimax"]')).not.toBeNull();
    const detail = await opened(mm);
    expect(detail.textContent).toContain("chave …MnOp");
    expect(await action(detail, "Trocar a chave")).toBeTruthy();
    // The workspace's key after them, with nothing to press.
    const keys = () => aiRows().filter((r) => rowSub(r)?.startsWith("Chave de API"));
    const buttons = () => keys().map((r) => r.querySelectorAll("button").length);
    expect(buttons()).toEqual([0]);
    cleanup();
    await page([WORK]);
    // The admin's is on the same list, after the accounts: who uses it and its ⋯.
    expect(screen().getByRole("region", { name: "Contas" })).toBeTruthy();
    expect(buttons()).toEqual([2]);
    expect(aiRows().indexOf(keys()[0] as HTMLElement)).toBeGreaterThan(aiRows().indexOf(rows()[0] as HTMLElement));
  });

  test("an OpenCode key and a Gemini Enterprise seat each show their maker's logo, never a letter", async () => {
    const zen = {
      ...MINIMAX,
      id: "acct_zen",
      kind: "opencode" as const,
      label: "OpenCode",
      provider: "zen",
      keyHint: "Q7f2",
    };
    const seat = { ...WORK, id: "acct_seat", kind: "antigravity" as const, label: "Gemini", provider: "enterprise" };
    await page([zen, seat], "owner", [{ ...MAC, brains: { ...MAC.brains, opencode: true, antigravity: true } }]);
    const [oc, gemini] = rows();
    expect(oc?.textContent).toContain("OpenCode");
    expect(oc?.querySelector(".ac-brand")?.getAttribute("data-mark")).toBe("opencode");
    expect(gemini?.querySelector(".ac-brand")?.getAttribute("data-mark")).toBe("gemini");
    expect(document.querySelectorAll(".ai-row .ac-brand__initial")).toHaveLength(0);
  });

  test("a signed-out account its computer couldn't check says so, and still signs in again", async () => {
    await page([{ ...WORK, status: "signed_out" as const, statusKnown: false }]);
    const row = await opened(rows()[0]);
    expect(row.textContent).toContain("O computador não conseguiu confirmar o login desta vez.");
    expect(row.textContent).not.toContain("Sessão encerrada.");
    expect(await action(row, "Entrar de novo")).toBeTruthy();
  });

  test("signed out, the way back in leads the detail: no limits from before, its email said once", async () => {
    // Its last limits were near the top: a signed-out account thinks for nobody, so they stay out.
    await page([{ ...WORK, label: "walt@acme.com", status: "signed_out" as const }]);
    const detail = await opened(rows()[0]);
    const body = detail.querySelector(".ac-dialog__body") as HTMLElement;
    const note = body.querySelector(".aa-notes")?.firstElementChild as HTMLElement;
    expect(note.classList.contains("ac-setnote-line")).toBe(true);
    expect(note.textContent).toContain("Sessão encerrada.");
    expect(within(note).getByRole("button", { name: "Entrar de novo" }).classList.contains("ac-btn--primary")).toBe(
      true,
    );
    expect(within(detail).queryByRole("heading", { name: "Limites" })).toBeNull();
    expect(detail.querySelectorAll('[role="meter"]')).toHaveLength(0);
    expect(detail.textContent?.split("walt@acme.com")).toHaveLength(2);
    expect(within(detail).getByRole("button", { name: /^Quem gerencia/ })).toBeTruthy();
    // Its button opens the same sign-in again as the ⋯'s.
    await click(within(note).getByRole("button", { name: "Entrar de novo" }));
    const again = screen().getByRole("dialog", { name: "Entrar de novo no Claude" });
    expect(again.textContent).toContain("Entrar com Claude");
  });

  test("an account Claude put on hold says so on its row and in its detail, with its appeal link and Try again", async () => {
    const appealUrl = "https://claude.ai/restricted?ref=TS-TEST";
    const { state } = await page([{ ...WORK, hold: { at: new Date().toISOString(), appealUrl } }]);
    expect(rows()[0]?.textContent).toContain("Em espera");
    const detail = await opened(rows()[0]);
    expect(detail.textContent).toContain(
      "O Claude colocou esta conta em espera. Recorra, ou escolha outra conta para os agentes dela.",
    );
    expect(within(detail).getByRole("link", { name: "Recorrer" }).getAttribute("href")).toBe(appealUrl);
    await click(within(detail).getByRole("button", { name: "Tentar de novo" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "machines.retryAccount")?.args).toEqual([
      ORG_ID,
      "machine_1",
      "acct_work",
    ]);
    expect(document.body.textContent).toContain("A próxima mensagem tenta esta conta de novo.");
  });

  test("Sign in again: the account's own email goes to Claude's sign-in unseen; another account coming back is said, and Usar keeps it for the account's agents", async () => {
    const out = { ...WORK, status: "signed_out" as const };
    const free = { ...WORK, id: "acct_pessoal", label: "Pessoal", email: "walt@gmail.com", usedBy: [], usage: null };
    const { state, api } = await page([out, free]);
    fakeMachinesOf.get(api)?.endLogin("login_1", {
      state: "failed",
      signedInAs: "walt@gmail.com",
      duplicate: { label: "Pessoal", account: free },
    });
    await click(await action(await opened(rows()[0]), "Entrar de novo"));
    const dialog = screen().getByRole("dialog", { name: "Entrar de novo no Claude" });
    const realOpen = window.open;
    window.open = (() => ({ closed: false, opener: {}, location: { href: "" }, close: () => {} })) as never;
    try {
      await click(within(dialog).getByRole("button", { name: "Entrar com Claude" }));
      await settle(8);
    } finally {
      window.open = realOpen;
    }
    expect(state.calls.filter((c) => c.method === "machines.beginAccountLogin").map((c) => c.args[3])).toEqual([
      { accountId: "acct_work", email: "walt@acme.com" },
    ]);
    expect(shownText(dialog)).toContain(
      "O Claude entrou como walt@gmail.com, não como walt@acme.com. Saia na página do Claude e tente de novo.",
    );
    expect(within(dialog).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    // Usar keeps the one that came back for this account's agents; signed out there meanwhile, it says so.
    const keep = api.machines.keepSignedInAccount;
    api.machines.keepSignedInAccount = async () => {
      throw new ApiError(409, "account.signed_in_as_gone", "gone", { email: "walt@gmail.com" });
    };
    await click(within(dialog).getByRole("button", { name: "Usar walt@gmail.com" }));
    await settle(4);
    expect(shownText(dialog)).toContain("walt@gmail.com não está mais conectada naquele computador. Entre de novo.");
    api.machines.keepSignedInAccount = keep;
    await click(within(dialog).getByRole("button", { name: "Usar walt@gmail.com" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "machines.keepSignedInAccount")?.args).toEqual([
      ORG_ID,
      "machine_1",
      "acct_work",
      "walt@gmail.com",
    ]);
    // Done: the sign-in's dialog closes.
    expect(screen().queryByRole("button", { name: "Usar walt@gmail.com" })).toBeNull();
  });

  test("a sign-in the server refuses says why, not that the computer didn't answer; one it can't explain still does", async () => {
    const out = { ...WORK, status: "signed_out" as const };
    const { api } = await page([out]);
    api.machines.beginAccountLogin = async () => {
      throw new ApiError(409, "account.method_unsupported", "This computer can't connect Claude this way yet.");
    };
    await click(await action(await opened(rows()[0]), "Entrar de novo"));
    const dialog = screen().getByRole("dialog", { name: "Entrar de novo no Claude" });
    const realOpen = window.open;
    window.open = (() => ({ closed: false, opener: {}, location: { href: "" }, close: () => {} })) as never;
    const signIn = async () => {
      await click(within(dialog).getByRole("button", { name: "Entrar com Claude" }));
      await settle(8);
    };
    try {
      await signIn();
      expect(shownText(dialog)).toContain(
        "Este computador ainda não conecta o Claude desse jeito. Atualize o programa do agentes.chat nele, ou use uma chave de API.",
      );
      expect(shownText(dialog)).not.toContain("não respondeu");
      api.machines.beginAccountLogin = async () => {
        throw new ApiError(409, "account.runner_old", "The runner on MacBook is too old for accounts. Update it.");
      };
      await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
      await signIn();
      expect(shownText(dialog)).toContain("O app do computador é antigo demais para isso. Atualize e tente de novo.");
      // A code the app has no words for: the computer didn't answer.
      api.machines.beginAccountLogin = async () => {
        throw new ApiError(400, "account.invalid_kind", "Unknown account kind");
      };
      await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
      await signIn();
      expect(shownText(dialog)).toContain("O MacBook não respondeu. Tente de novo em instantes.");
    } finally {
      window.open = realOpen;
    }
  });

  test("disconnecting where its owner has another of its kind there, signed in for all agents: the agents move to it", async () => {
    const pessoal = {
      ...WORK,
      id: "acct_pessoal",
      label: "Pessoal",
      email: "walt@gmail.com",
      usedBy: [],
      shared: true,
    };
    await page([{ ...WORK, shared: true }, pessoal]);
    await click(await action(await opened(rows()[0]), "Desconectar"));
    const confirm = screen().getAllByRole("dialog", { name: "Desconectar Trabalho?" }).at(-1) as HTMLElement;
    expect(confirm.textContent).toContain(
      "Ada passa a pensar com Pessoal. O MacBook sai da conta e apaga o login salvo.",
    );
  });

  test("disconnecting names the agent that thinks with it; renaming saves the new name", async () => {
    const { state } = await page([WORK, MINIMAX]);
    await click(await action(await opened(rows()[0]), "Desconectar"));
    const confirm = screen().getAllByRole("dialog", { name: "Desconectar Trabalho?" }).at(-1) as HTMLElement;
    expect(confirm.textContent).toContain("Ada deixa de pensar com ela. O MacBook sai da conta e apaga o login salvo.");
    await click(within(confirm).getByRole("button", { name: "Desconectar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "machines.removeAccount")?.args).toEqual([
      ORG_ID,
      "machine_1",
      "acct_work",
    ]);
    expect(document.body.textContent).toContain("Trabalho desconectada.");
    expect(rows()).toHaveLength(1);

    await click(await action(await opened(rows()[0]), "Renomear"));
    const rename = screen().getAllByRole("dialog", { name: "Renomear MiniMax" }).at(-1) as HTMLElement;
    await act(async () =>
      fireEvent.change(within(rename).getByLabelText("Nome"), { target: { value: "MiniMax do Walt" } }),
    );
    await click(within(rename).getByRole("button", { name: "Salvar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "machines.renameAccount")?.args).toEqual([
      ORG_ID,
      "machine_1",
      "acct_mm",
      "MiniMax do Walt",
    ]);
  });
});

describe("IA e uso: a ChatGPT plan's credits", () => {
  const CHATGPT: AiAccounts["accounts"][number] = {
    ...base,
    kind: "codex",
    id: "acct_gpt",
    label: "ChatGPT",
    email: "walt@acme.com",
    plan: "plus",
    usedBy: ["Ada"],
  };
  const credits = (detail: HTMLElement) =>
    within(detail).getByRole("switch", { name: "Usar créditos do ChatGPT após o limite" }) as HTMLButtonElement;

  test("off by default; its owner turns it on, and the card it may charge is behind its ⓘ", async () => {
    const { state } = await page([CHATGPT]);
    const detail = await opened(rows()[0]);
    const sw = credits(detail);
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw.disabled).toBe(false);
    expect(shownText(detail)).not.toContain("Automatic Reload");
    await click(sw);
    expect(state.calls.find((c) => c.method === "machines.setPlanCredits")?.args).toEqual([
      ORG_ID,
      { accountId: "acct_gpt" },
      true,
    ]);
    expect(credits(detail).getAttribute("aria-checked")).toBe("true");
  });

  test("someone else's plan: the switch shows its state and can't be changed", async () => {
    await page([{ ...CHATGPT, mine: false, email: null, creditsOn: true }]);
    const sw = credits(await opened(rows()[0]));
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.disabled).toBe(true);
  });

  test("a Claude plan has no such switch", async () => {
    await page([WORK]);
    const detail = await opened(rows()[0]);
    expect(within(detail).queryByRole("switch", { name: /créditos/ })).toBeNull();
  });
});

describe("IA e uso: the same account signed in again and again", () => {
  const copy = (id: string, over: Partial<AiAccounts["accounts"][number]> = {}): AiAccounts["accounts"][number] => ({
    ...base,
    kind: "codex",
    id,
    label: "ChatGPT",
    email: "walt@acme.com",
    plan: "plus",
    usedBy: [],
    ...over,
  });

  test("one row, its logins with no agent flagged, and Remover takes only those: the agents keep theirs", async () => {
    const { state } = await page([
      copy("gpt_ada", { usedBy: ["Ada"] }),
      copy("gpt_2", { status: "signed_out" }),
      copy("gpt_3"),
      copy("gpt_4", { status: "signed_out" }),
    ]);
    expect(rows()).toHaveLength(1);
    const row = await opened(rows()[0]);
    expect(row.textContent).toContain("Mais 3 logins desta conta, sem nenhum agente.");
    await click(await action(row, "Remover"));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "machines.removeAccount").map((c) => c.args.slice(1))).toEqual([
      ["machine_1", "gpt_2"],
      ["machine_1", "gpt_3"],
      ["machine_1", "gpt_4"],
    ]);
    expect(screen().getByText("3 logins sem uso removidos.")).toBeTruthy();
  });

  test("none with an agent: the signed-in one stays; a single login is never flagged", async () => {
    await page([copy("gpt_1", { status: "signed_out" }), copy("gpt_2")]);
    expect((await opened(rows()[0])).textContent).toContain("Mais 1 login desta conta, sem nenhum agente.");
    cleanup();
    await page([copy("gpt_1")]);
    const one = await opened(rows()[0]);
    expect(one.textContent).not.toContain("desta conta, sem nenhum agente");
    expect(await actions(one)).toEqual(["Renomear", "Desconectar"]);
  });
});

describe("IA e uso: a plan with a login per agent", () => {
  const usage = (percent: number, at: string) => ({
    windows: [{ kind: "five_hour" as const, usedPercent: percent, resetsAt: "2099-01-01T15:40:00.000Z" }],
    source: "probe" as const,
    at,
  });
  /** One GLM key signed in for Ada, Theo and Lia: three logins, one account. */
  type Row = AiAccounts["accounts"][number];
  const glm = (id: string, agent: string, over: Partial<Row> = {}): Row => ({
    ...MINIMAX,
    id,
    label: "GLM Coding",
    provider: "zai",
    keyHint: "4f2a",
    usedBy: [agent],
    ...over,
  });
  const LOGINS = [
    // Read within the last hours: a reading older than 6 hours shows only its age.
    glm("acct_ada", "Ada", { usage: usage(40, new Date(Date.now() - 2 * 3_600_000).toISOString()) }),
    glm("acct_theo", "Theo", { usage: usage(62, new Date(Date.now() - 3_600_000).toISOString()) }),
    glm("acct_lia", "Lia"),
  ];

  test("one row for the account, one meter from the newest usage; opened, its key's end and what its owner does", async () => {
    await page(LOGINS);
    expect(rows()).toHaveLength(1);
    expect(rowState(rows()[0])).toContain("5 horas 62% usado");
    const detail = await opened(rows()[0]);
    expect(detail.textContent).toContain("chave …4f2a");
    expect(await actions(detail)).toEqual(["Renomear", "Trocar a chave", "Desconectar"]);
  });

  test("one login signed out: whose, said under the facts", async () => {
    const [ada, theo, lia] = LOGINS as [Row, Row, Row];
    await page([ada, { ...theo, status: "signed_out" }, lia]);
    expect((await opened(rows()[0])).textContent).toContain("Theo ficou sem login.");
  });

  test("Disconnect takes every login of the account, and the dialog names every agent", async () => {
    const { state } = await page(LOGINS);
    await click(await action(await opened(rows()[0]), "Desconectar"));
    const confirm = screen().getAllByRole("dialog", { name: "Desconectar GLM Coding?" }).at(-1) as HTMLElement;
    expect(confirm.textContent).toContain(
      "Ada, Theo e Lia deixam de pensar com ela. O MacBook sai da conta e apaga o login salvo.",
    );
    await click(within(confirm).getByRole("button", { name: "Desconectar" }));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "machines.removeAccount").map((c) => c.args[2])).toEqual([
      "acct_ada",
      "acct_theo",
      "acct_lia",
    ]);
  });

  test("two accounts with the same name stay two rows: a name is anyone's to repeat", async () => {
    const other = glm("acct_bo", "Bo", { keyHint: "9z9z" });
    const { state } = await page([...LOGINS, other]);
    expect(rows()).toHaveLength(2);
    const second = await opened(rows()[1]);
    expect(second.textContent).toContain("chave …9z9z");
    await click(await action(second, "Desconectar"));
    await click(
      within(screen().getAllByRole("dialog").at(-1) as HTMLElement).getByRole("button", { name: "Desconectar" }),
    );
    await settle(4);
    expect(state.calls.filter((c) => c.method === "machines.removeAccount").map((c) => c.args[2])).toEqual(["acct_bo"]);
  });

  test("Replace the key: the new key goes to every login of the account, sealed to each", async () => {
    const { state, api } = await page(LOGINS);
    const machines = fakeMachinesOf.get(api);
    for (const [n, l] of LOGINS.entries()) machines?.endLogin(`login_${n + 1}`, { state: "done", account: l });
    await click(await action(await opened(rows()[0]), "Trocar a chave"));
    const dialog = screen().getByRole("dialog", { name: "Trocar a chave" });
    await act(async () =>
      fireEvent.change(within(dialog).getByLabelText("Chave do GLM Coding"), {
        target: { value: "0123456789abcdef0123456789abcdef.AbCdEfGhIjKlMnOp" },
      }),
    );
    await click(within(dialog).getByRole("button", { name: "Enviar ao MacBook" }));
    // Sealed for each login in turn (WebCrypto, off the JS thread): waited for, not counted in ticks.
    await afterSealing(() =>
      expect(state.calls.filter((c) => c.method === "machines.beginAccountLogin").map((c) => c.args[3])).toEqual([
        { accountId: "acct_ada", provider: "zai" },
        { accountId: "acct_theo", provider: "zai" },
        { accountId: "acct_lia", provider: "zai" },
      ]),
    );
    expect(new Set(machines?.logins().map((l) => JSON.stringify(l.box))).size).toBe(3);
    // Each took it: its dialog closes, back on the account.
    await afterSealing(() => expect(screen().queryAllByRole("dialog")).toHaveLength(1));
  });

  test("Replace the key, one login failing: Try again sends the key only to that login", async () => {
    const { state, api } = await page(LOGINS);
    const machines = fakeMachinesOf.get(api);
    const [ada, theo, lia] = LOGINS as [Row, Row, Row];
    machines?.endLogin("login_1", { state: "done", account: ada });
    machines?.endLogin("login_2", { state: "done", account: theo });
    machines?.endLogin("login_3", { state: "failed" });
    machines?.endLogin("login_4", { state: "done", account: lia });
    await click(await action(await opened(rows()[0]), "Trocar a chave"));
    const dialog = screen().getByRole("dialog", { name: "Trocar a chave" });
    const send = async () => {
      await act(async () =>
        fireEvent.change(within(dialog).getByLabelText("Chave do GLM Coding"), {
          target: { value: "0123456789abcdef0123456789abcdef.AbCdEfGhIjKlMnOp" },
        }),
      );
      await click(within(dialog).getByRole("button", { name: "Enviar ao MacBook" }));
    };
    await send();
    // Sealed for each login in turn (WebCrypto, off the JS thread): waited for, not counted in ticks.
    await afterSealing(() => expect(within(dialog).queryByRole("button", { name: "Tentar de novo" })).not.toBeNull());
    await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
    await send();
    await afterSealing(() =>
      expect(state.calls.filter((c) => c.method === "machines.beginAccountLogin").map((c) => c.args[3])).toEqual([
        { accountId: "acct_ada", provider: "zai" },
        { accountId: "acct_theo", provider: "zai" },
        { accountId: "acct_lia", provider: "zai" },
        { accountId: "acct_lia", provider: "zai" },
      ]),
    );
    await afterSealing(() => expect(screen().queryAllByRole("dialog")).toHaveLength(1));
  });

  test("an account for all of Walter's agents there: Disconnect says to revoke the token on Claude", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const machines = fakeMachinesOf.get(api);
    machines?.pair({ id: "machine_1", name: "MacBook", mode: "system", agents: [] });
    const all = {
      ...base,
      id: "acct_all",
      label: "Claude",
      email: null,
      usedBy: ["Ada"],
      usedByIds: [ADA_ID],
      shared: true,
    };
    machines?.setAiAccounts({ accounts: [all], computers: [MAC] });
    await renderApp(`/org/${ORG_ID}/settings/keys`, { api });
    await settle(6);
    await click(await action(await opened(rows()[0]), "Desconectar"));
    const dialog = screen().getAllByRole("dialog").at(-1) as HTMLElement;
    expect(dialog.textContent).toContain("Para encerrar também no Claude, revogue nas configurações do Claude.");
  });
});

describe("Desconectar todos os logins do Grok (issue #319)", () => {
  const grok = (id: string, over: Partial<AiAccounts["accounts"][number]> = {}) =>
    ({
      ...base,
      id,
      kind: "grok" as const,
      label: "Grok",
      email: "walt@acme.com",
      usedBy: [],
      ...over,
    }) as AiAccounts["accounts"][number];

  test("one confirmation takes every Grok login the viewer owns, on every computer, and never someone else's", async () => {
    const { state } = await page([
      grok("acct_g1"),
      grok("acct_g2", { usedBy: ["Ada"] }),
      grok("acct_ada", { ownerId: "u_ada", ownerName: "Ada", mine: false }),
      WORK,
    ]);
    // On Contas de IA, under the accounts it cleans up.
    await click(screen().getByRole("button", { name: "Desconectar todos os logins do Grok" }));
    const confirm = screen()
      .getAllByRole("dialog", { name: "Desconectar todos os 2 logins do Grok?" })
      .at(-1) as HTMLElement;
    expect(confirm.textContent).toContain("Seus agentes em MacBook param de usar o Grok.");
    await click(within(confirm).getByRole("button", { name: "Desconectar" }));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "machines.removeAccount").map((c) => c.args[2])).toEqual([
      "acct_g1",
      "acct_g2",
    ]);
    expect(document.body.textContent).toContain("2 logins do Grok desconectados.");
  });

  test("with a single Grok login the row's own Desconectar is enough: no batch action", async () => {
    await page([grok("acct_only"), WORK]);
    expect(screen().queryByRole("button", { name: "Desconectar todos os logins do Grok" })).toBeNull();
  });
});
