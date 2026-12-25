import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, keys, type Message, type SurfaceLink } from "@agenteschat/client";
import { LOCALE_CODES } from "@agenteschat/i18n/locale";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs, withRightHand } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

/** The longest name `SURFACE_NAME` allows (32 characters), with one long unbroken word. */
const LONG_SURFACE = "Example Chat Longunbrokenwordxyz";
const LONG_DISPLAY = "+1 555 0100 0100 0100 0100 0100 0100 0100 0100 0100 0100 0100 01";
const LONG_HANDLE = "@ana.theo.example.chat.handle.without.any.space.to.break.at.all.x";
const LONG_PROFILE = "Ana 🌟 مرحبا بالعالم من مساحة العمل Theo 🚀 שלום עולם ומה שלומכם";
const LONG_WORKSPACE = "Northwind Industries Holdings and Partners Worldwide Operations";

const link = (over: Partial<SurfaceLink> = {}): SurfaceLink => ({
  nudge: { on: true, afterHours: 4, quietFrom: 22, quietTo: 8 },
  id: "link-1",
  status: "pending",
  display: "5511900000001",
  profileName: "Ana",
  orgId: ORG_ID,
  orgName: "Acme",
  createdAt: new Date().toISOString(),
  confirmedAt: null,
  expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
  ...over,
});

/** Configurações › Sua conta › Contas vinculadas, with the server bridging `name`, for someone also in each of `others`. */
async function linkedAccounts(
  surface: NonNullable<ReturnType<typeof seedState>["surface"]> | undefined,
  others: { id: string; name: string }[] = [],
) {
  const state = seedState();
  state.surface = surface;
  state.me?.organizations.push(...others.map((o) => ({ ...o, role: "member" as const })));
  const app = await renderApp(`/org/${ORG_ID}/settings/links`, { api: createFakeApi(state) });
  await settle(6);
  const row = () => document.querySelector("#notice-surface-help, #notice-surface-status")?.closest(".ac-setrow");
  return { state, app, row: () => (row() as HTMLElement | undefined) ?? null };
}

const reload = async (app: Awaited<ReturnType<typeof renderApp>>) => {
  await act(async () => app.services.queryClient.invalidateQueries({ queryKey: keys.surfaceLinks }));
  await settle(6);
};
const dialogOf = (name: string | RegExp) => screen().getByRole("dialog", { name });
const calls = (state: ReturnType<typeof seedState>, method: string) =>
  state.calls.filter((c) => c.method === method).map((c) => c.args);

/** Desconectar, in the ⋯ of a linked account's row. */
const disconnect = async (row: HTMLElement) => {
  const trigger = within(row).getByRole("button", { name: /^Mais de / });
  trigger.focus();
  await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
  await settle(2);
  await click(screen().getByRole("menuitem", { name: "Desconectar" }));
};

describe("the outside chat app's row in Contas vinculadas", () => {
  test("a surface whose replies stay in the app: its own words, its own code, no unread reminder", async () => {
    const { state, app } = await linkedAccounts({ name: "Example Social", reply: "app", links: [] });
    const help = document.getElementById("notice-surface-example-social-help");
    expect(help?.textContent).toBe("Seu braço direito pode receber pedidos dos seus posts no Example Social");
    const r = help?.closest(".ac-setrow") as HTMLElement;
    await click(within(r).getByRole("button", { name: "Vincular" }));
    // The emailed links are the chat surface's: this one opens in place, with no `?link`.
    expect(app.router.state.location.search).not.toHaveProperty("link");
    expect(calls(state, "surfaces.mintCode")).toEqual([[ORG_ID, "example social"]]);
    const dialog = dialogOf("Fale com seu braço direito pelo Example Social");
    expect(dialog.textContent).toContain("Abra a página e entre com o Example Social");
    cleanup();

    const active = link({ status: "active", expiresAt: null, confirmedAt: new Date().toISOString() });
    await linkedAccounts({ name: "Example Social", reply: "app", links: [active] });
    expect(document.getElementById("notice-surface-example-social-help")?.textContent).toBe(
      "Seu braço direito recebe aqui os posts que mencionam nossa conta no Example Social. As respostas ficam no agentes.chat.",
    );
    expect(document.getElementById("notice-surface-nudge-help")).toBeNull();
  });

  test("back from the surface's own sign-in page: its dialog in Contas vinculadas, on what happened there", async () => {
    const X = "\u{1D54F}";
    const surface = { id: "social", name: X, reply: "app" as const, links: [] as SurfaceLink[] };
    for (const [result, line] of [
      ["denied", `Você não permitiu no ${X}, então nada foi vinculado. Abra de novo quando quiser.`],
      ["expired", `Esse login expirou antes de terminar. Abra o ${X} de novo para recomeçar.`],
      ["failed", `O ${X} não terminou o login. Abra de novo para tentar outra vez.`],
    ] as const) {
      const state = seedState();
      state.surface = surface;
      const app = await renderApp(`/surface-link?surface=social&result=${result}`, { api: createFakeApi(state) });
      await settle(6);
      expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/links`);
      const dialog = dialogOf(`Fale com seu braço direito pelo ${X}`);
      expect(dialog.querySelector(".ac-alert")?.textContent).toBe(line);
      // Its sign-in page brings the person back here: it opens in this tab, with no code to type or scan.
      const open = within(dialog).getByRole("link", { name: `Abrir o ${X}` });
      expect(open.getAttribute("target")).toBeNull();
      expect(dialog.querySelector(".phone-code__qr, .surface-link__code")).toBeNull();
      // Closed, the address forgets it, so a reload doesn't open it again.
      await click(within(dialog).getByRole("button", { name: "Fechar" }));
      expect(app.router.state.location.search).not.toHaveProperty("surface");
      expect(app.router.state.location.search).not.toHaveProperty("result");
      cleanup();
    }

    // Waiting on the confirm: the account with its picture, loaded with no referrer.
    const state = seedState();
    const avatarUrl = "https://images.example.com/ana_400x400.jpg";
    state.surface = { ...surface, links: [link({ display: "@ana_example", profileName: "Ana Example", avatarUrl })] };
    await renderApp("/surface-link?surface=social&result=pending", { api: createFakeApi(state) });
    await settle(6);
    const confirm = dialogOf(`Este é o seu ${X}?`);
    const img = confirm.querySelector(".surface-sender .ac-mediarow__face img");
    expect(img?.getAttribute("src")).toBe(avatarUrl);
    expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer");
    // The kit's face line: the name and the handle on one line beside it.
    expect(confirm.querySelector(".surface-sender .ac-mediarow__head")?.textContent).toBe("Ana Example@ana_example");
    await click(within(confirm).getByRole("button", { name: "Sim, vincular" }));
    await click(within(dialogOf(`${X} vinculado`)).getByRole("button", { name: "Pronto" }));
    // Linked: the picture beside the handle on the row, the surface's mark leading it.
    const help = document.getElementById("notice-surface-social-help");
    const status = document.getElementById("notice-surface-social-status");
    expect(status?.querySelector("img")?.getAttribute("src")).toBe(avatarUrl);
    expect(status?.textContent).toBe("@ana_example · Ana Example");
    expect(help?.closest(".ac-setrow")?.querySelector(".ac-setrow__title")?.textContent).toBe(X);
  });

  test("back waiting on a confirm: no code while the list loads; a confirm no longer waiting says it expired", async () => {
    const X = "\u{1D54F}";
    const surface = { id: "social", name: X, reply: "app" as const, links: [] as SurfaceLink[] };
    const waiting = seedState();
    waiting.surface = { ...surface, links: [link({ display: "@ana_example" })] };
    await renderApp("/surface-link?surface=social&result=pending", { api: createFakeApi(waiting) });
    await settle(6);
    expect(dialogOf(`Este é o seu ${X}?`)).toBeTruthy();
    // The first step never showed before the list came: no code was made for it.
    expect(calls(waiting, "surfaces.mintCode")).toEqual([]);
    cleanup();

    const gone = seedState();
    gone.surface = surface;
    await renderApp("/surface-link?surface=social&result=pending", { api: createFakeApi(gone) });
    await settle(6);
    expect(dialogOf(`Fale com seu braço direito pelo ${X}`).querySelector(".ac-alert")?.textContent).toBe(
      `Esse login expirou antes de terminar. Abra o ${X} de novo para recomeçar.`,
    );
  });

  test("in the desktop app, the sign-in page opens in the browser and the dialog waits for the confirm", async () => {
    const X = "\u{1D54F}";
    const win = window as { __agentesDesktop?: unknown };
    win.__agentesDesktop = { version: "0.6.0" };
    try {
      const state = seedState();
      state.surface = { id: "social", name: X, reply: "app", links: [] };
      const app = await renderApp("/surface-link?surface=social&result=denied", { api: createFakeApi(state) });
      await settle(6);
      const dialog = dialogOf(`Fale com seu braço direito pelo ${X}`);
      const open = within(dialog).getByRole("link", { name: `Abrir o ${X}` });
      expect(open.getAttribute("target")).toBe("_blank");
      open.addEventListener("click", (e) => e.preventDefault());
      await click(open);
      expect(dialog.textContent).toContain("Isto avança sozinho quando você entrar.");
      // Signed in on the network meanwhile: reading the links again brings the confirm step.
      state.surface = { ...state.surface, links: [link({ display: "@ana_example" })] };
      await reload(app);
      expect(dialogOf(`Este é o seu ${X}?`)).toBeTruthy();
    } finally {
      delete win.__agentesDesktop;
    }
  });

  test("⌘K lists Contas vinculadas only for an account some surface lets link", async () => {
    for (const [allowed, listed] of [
      [true, true],
      [false, false],
    ] as const) {
      const state = seedState();
      state.surface = { name: "Example Chat", allowed, links: [] };
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
      await settle(6);
      await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
      const palette = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
      await act(async () => fireEvent.change(palette, { target: { value: "Contas vinculadas" } }));
      await settle(2);
      expect(
        screen()
          .queryAllByRole("option")
          .some((o) => o.textContent?.startsWith("Contas vinculadas")),
      ).toBe(listed);
      cleanup();
    }
  });

  test("signed out, back from the surface's sign-in page: sign-in first, then the same place", async () => {
    const state = seedState();
    state.me = null;
    const app = await renderApp("/surface-link?surface=social&result=denied", { api: createFakeApi(state) });
    await settle(4);
    expect(app.router.state.location.pathname).toBe("/login");
    expect(app.router.state.location.search).toMatchObject({ redirect: "/surface-link?surface=social&result=denied" });
  });

  test("hidden where the server bridges none, and for an account it may not link", async () => {
    const none = await linkedAccounts(undefined);
    expect(none.row()).toBeNull();
    expect(calls(none.state, "surfaces.list")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Example Chat");
    cleanup();
    const closed = await linkedAccounts({ name: "Example Chat", allowed: false, links: [] });
    expect(closed.row()).toBeNull();
    expect(calls(closed.state, "surfaces.list")).toHaveLength(1);
  });

  test("none: Vincular opens the code, its QR, its time and the three steps, then waits and confirms", async () => {
    const { state, app, row } = await linkedAccounts({ name: "Example Chat", links: [] });
    const r = row() as HTMLElement;
    expect(r.querySelector(".ac-setrow__title")?.textContent).toBe("Example Chat");
    // What linking does is the ⓘ's, as on the rows beside it; nothing under the name while nothing is linked, and the
    // button keeps the name's line.
    expect(document.getElementById("notice-surface-help")?.textContent).toBe(
      "Seu braço direito pode mandar mensagens para você lá",
    );
    expect(document.getElementById("notice-surface-status")).toBeNull();
    await click(within(r).getByRole("button", { name: "Vincular" }));
    expect(app.router.state.location.search).toMatchObject({ link: 1 });
    expect(calls(state, "surfaces.mintCode")).toEqual([[ORG_ID]]);

    const dialog = dialogOf("Fale com seu braço direito no Example Chat");
    expect(
      within(dialog).getByRole("img", { name: "QR code que abre o Example Chat com o seu código digitado" }),
    ).toBeTruthy();
    expect(dialog.textContent).toContain("Seu código KQ7M-3XP1");
    expect(dialog.textContent).toMatch(/Vale por (10:00|9:5\d)/);
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.getAttribute("data-state")),
    ).toEqual(["current", "waiting", "waiting"]);
    const open = within(dialog).getByRole("link", { name: "Abrir o Example Chat" });
    expect(open.getAttribute("href")).toBe("https://chat.example.com/send?text=KQ7M-3XP1");
    expect(open.getAttribute("target")).toBe("_blank");

    // Opened: the wait, which moves on by itself.
    open.addEventListener("click", (e) => e.preventDefault());
    await click(open);
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.getAttribute("data-state")),
    ).toEqual(["done", "current", "waiting"]);
    expect(dialog.textContent).toContain("Isto avança sozinho quando sua mensagem chegar.");
    expect(dialog.querySelector(".phone-code__qr")).toBeNull();

    // The sender's message arrives: the confirm step, with who sent it and the consent above Confirm.
    state.surface?.links.push(link());
    await reload(app);
    const confirm = dialogOf("Este é o seu Example Chat?");
    expect(confirm.querySelector(".surface-sender")?.textContent).toBe(
      "Este remetente enviou seu código+55 (11) 90000-0001AnaResponde em Acme",
    );
    expect(confirm.querySelector(".surface-sender + p")?.textContent).toBe("Vincule só se for você.");
    const consent = confirm.querySelector(".surface-link > p:last-child")?.textContent;
    expect(consent).toBe(
      "Seu braço direito do agentes.chat pode mandar mensagens no Example Chat sobre seus workspaces, e ligar só quando for urgente e você permitir. Escreva parar para desativar.",
    );
    await click(within(confirm).getByRole("button", { name: "Sim, vincular" }));
    expect(calls(state, "surfaces.confirm")).toEqual([["link-1"]]);
    const done = dialogOf("Example Chat vinculado");
    expect(done.textContent).toContain("Seu braço direito responde você por lá a partir de agora.");
    await click(within(done).getByRole("button", { name: "Pronto" }));
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(app.router.state.location.search).not.toHaveProperty("link");

    // Linked: the sender, with its ⋯.
    expect(document.getElementById("notice-surface-status")?.textContent).toBe("+55 (11) 90000-0001 · Ana");
    expect(within(row() as HTMLElement).getByRole("button", { name: "Mais de Example Chat" })).toBeTruthy();
  });

  test("a sender waiting: the row opens the dialog at its confirm step, and Não sou eu cancels it for a new code", async () => {
    const { state, row } = await linkedAccounts({ name: "Example Chat", links: [link()] });
    const r = row() as HTMLElement;
    expect(r.tagName).toBe("BUTTON");
    expect(r.textContent).toContain("Um remetente espera a sua confirmação");
    await click(r);
    const dialog = dialogOf("Este é o seu Example Chat?");
    expect(calls(state, "surfaces.mintCode")).toEqual([]);
    expect(within(dialog).queryAllByRole("listitem")).toEqual([]);
    await click(within(dialog).getByRole("button", { name: "Não sou eu" }));
    expect(calls(state, "surfaces.remove")).toEqual([["link-1"]]);
    expect(dialogOf(/Fale com/).textContent).toContain("Seu código KQ7M-3XP1");
    expect(within(row() as HTMLElement).getByRole("button", { name: "Vincular", hidden: true })).toBeTruthy();
  });

  test("a sender who asked from the chat app: the email's link opens the confirm step, which takes the two digits", async () => {
    const state = seedState();
    state.surface = { name: "Example Chat", digits: "42", links: [link({ asked: true })] };
    // The email names Notificações, where linking was before: it opens Contas vinculadas.
    const app = await renderApp(`/org/${ORG_ID}/settings/notifications?link=asked`, { api: createFakeApi(state) });
    await settle(6);
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/links`);
    const dialog = dialogOf("Este é o seu Example Chat?");
    expect(calls(state, "surfaces.mintCode")).toEqual([]);
    expect(dialog.querySelector(".surface-sender")?.textContent).toBe(
      "Este remetente pediu para vincular sua conta+55 (11) 90000-0001AnaResponde em Acme",
    );
    expect(dialog.querySelector(".surface-sender + p")?.textContent).toBe(
      "Vincule só se for você e se você pediu isso no Example Chat agora há pouco.",
    );
    // The code's three steps say nothing of a link nobody made a code for.
    expect(within(dialog).queryAllByRole("listitem")).toEqual([]);
    expect(dialog.textContent).toContain(
      "Digite os dois dígitos que o Example Chat mostra para você. Você tem uma tentativa.",
    );
    const boxes = () =>
      within(within(dialog).getByRole("group", { name: "Os dois dígitos da conversa" })).getAllByRole(
        "textbox",
      ) as HTMLInputElement[];
    expect(boxes()).toHaveLength(2);
    const yes = () => within(dialog).getByRole("button", { name: "Sim, vincular" }) as HTMLButtonElement;
    expect(yes().disabled).toBe(true);
    await act(async () => fireEvent.change(boxes()[0] as HTMLInputElement, { target: { value: "4" } }));
    expect(yes().disabled).toBe(true);
    await act(async () => fireEvent.change(boxes()[1] as HTMLInputElement, { target: { value: "2" } }));
    expect(boxes().map((b) => b.value)).toEqual(["4", "2"]);
    expect(yes().disabled).toBe(false);
    await click(yes());
    expect(calls(state, "surfaces.confirm")).toEqual([["link-1", "42"]]);
    expect(dialogOf("Example Chat vinculado")).toBeTruthy();
  });

  test("the request's email after the request ran out: the code step says so first; the row's Vincular doesn't", async () => {
    const state = seedState();
    state.surface = { name: "Example Chat", links: [] };
    await renderApp(`/org/${ORG_ID}/settings/notifications?link=asked`, { api: createFakeApi(state) });
    await settle(6);
    const dialog = dialogOf(/Fale com/);
    expect(dialog.querySelector(".surface-link > :first-child")?.textContent).toBe(
      "Esse pedido já expirou (vale 10 minutos). Peça de novo no Example Chat, ou vincule por aqui:",
    );
    cleanup();
    const { app } = await linkedAccounts({ name: "Example Chat", links: [] });
    await click(screen().getByRole("button", { name: "Vincular" }));
    expect(app.router.state.location.search).toMatchObject({ link: 1 });
    expect(dialogOf(/Fale com/).textContent).not.toContain("expirou");
  });

  test("an asked link's one try: wrong digits say the request was canceled, and offer a code instead", async () => {
    const state = seedState();
    state.surface = { name: "Example Chat", digits: "42", links: [link({ asked: true })] };
    const app = await renderApp(`/org/${ORG_ID}/settings/notifications?link=asked`, { api: createFakeApi(state) });
    await settle(6);
    const dialog = dialogOf("Este é o seu Example Chat?");
    const group = within(dialog).getByRole("group", { name: "Os dois dígitos da conversa" });
    await act(async () =>
      fireEvent.paste(within(group).getAllByRole("textbox")[0] as HTMLInputElement, {
        clipboardData: { getData: () => "17" },
      }),
    );
    await click(within(dialog).getByRole("button", { name: "Sim, vincular" }));
    expect(calls(state, "surfaces.confirm")).toEqual([["link-1", "17"]]);
    const failed = screen().getByRole("dialog");
    expect(failed.textContent).toContain(
      "Esses não eram os dígitos certos, então o pedido foi cancelado. Peça de novo pelo app de chat ou gere um código aqui.",
    );
    await click(within(failed).getByRole("button", { name: "Gerar um novo código" }));
    // Canceled by the wrong digits, not expired: the fresh code says nothing of the email's request.
    const fresh = dialogOf(/Fale com/);
    expect(fresh.textContent).toContain("Seu código KQ7M-3XP1");
    expect(fresh.textContent).not.toContain("expirou");
    expect(app.router.state.location.search).toMatchObject({ link: 1 });
  });

  test("an asked link the person says isn't theirs: the fresh code says nothing of an expired request", async () => {
    const state = seedState();
    state.surface = { name: "Example Chat", digits: "42", links: [link({ asked: true })] };
    const app = await renderApp(`/org/${ORG_ID}/settings/notifications?link=asked`, { api: createFakeApi(state) });
    await settle(6);
    await click(within(dialogOf("Este é o seu Example Chat?")).getByRole("button", { name: "Não sou eu" }));
    expect(calls(state, "surfaces.remove")).toEqual([["link-1"]]);
    const fresh = dialogOf(/Fale com/);
    expect(fresh.textContent).toContain("Seu código KQ7M-3XP1");
    expect(fresh.textContent).not.toContain("expirou");
    expect(app.router.state.location.search).toMatchObject({ link: 1 });
  });

  test("a code made in another workspace: the consent names that workspace's right hand", async () => {
    const state = withRightHand(seedState());
    state.surface = { name: "Example Chat", links: [link({ orgId: "org-other", orgName: "Northwind" })] };
    const hand = state.agents.find((a) => a.builtin === "right_hand");
    if (hand) state.agentsOf = { "org-other": [{ ...hand, id: "agent-iris", name: "Iris" }] };
    await renderApp(`/org/${ORG_ID}/settings/links`, { api: createFakeApi(state) });
    await settle(6);
    await click(document.querySelector("#notice-surface-status")?.closest(".ac-setrow") as HTMLElement);
    const consent = dialogOf("Este é o seu Example Chat?").querySelector(".surface-link > p:last-child");
    expect(consent?.textContent).toStartWith("Iris do agentes.chat pode mandar mensagens no Example Chat");
  });

  test("confirmed on another device while the code shows: the dialog says linked, and makes no other code", async () => {
    const { state, app } = await linkedAccounts({ name: "Example Chat", links: [] });
    await click(screen().getByRole("button", { name: "Vincular" }));
    expect(dialogOf(/Fale com/).textContent).toContain("Seu código KQ7M-3XP1");
    state.surface?.links.push(link({ status: "active", expiresAt: null, confirmedAt: new Date().toISOString() }));
    await reload(app);
    expect(dialogOf("Example Chat vinculado").textContent).toContain("Seu braço direito responde você por lá");
    expect(calls(state, "surfaces.mintCode")).toHaveLength(1);
  });

  test("a sender linked to another account too: the confirm step says so, and unlinking says only this account's link ends", async () => {
    const waiting = await linkedAccounts({ name: "Example Chat", links: [link({ shared: true })] });
    await click(waiting.row() as HTMLElement);
    const confirm = dialogOf("Este é o seu Example Chat?");
    // Between who may link and the consent, which stays the last line above Confirm.
    expect([...confirm.querySelectorAll(".surface-link > p")].map((p) => p.textContent)).toEqual([
      "Vincule só se for você.",
      "Este remetente já está vinculado a outra conta. As duas continuam vinculadas, e no Example Chat você escolhe com qual fala.",
      "Seu braço direito do agentes.chat pode mandar mensagens no Example Chat sobre seus workspaces, e ligar só quando for urgente e você permitir. Escreva parar para desativar.",
    ]);
    cleanup();

    const linked = await linkedAccounts({
      name: "Example Chat",
      links: [link({ status: "active", shared: true, expiresAt: null, confirmedAt: new Date().toISOString() })],
    });
    await disconnect(linked.row() as HTMLElement);
    expect(dialogOf("Desconectar o Example Chat?").textContent).toContain(
      "Seu braço direito para de responder você por lá nesta conta. A outra conta vinculada ao mesmo remetente continua vinculada.",
    );
    cleanup();
    // Not shared: the words are the usual ones.
    const alone = await linkedAccounts({
      name: "Example Chat",
      links: [link({ status: "active", expiresAt: null, confirmedAt: new Date().toISOString() })],
    });
    await disconnect(alone.row() as HTMLElement);
    expect(dialogOf("Desconectar o Example Chat?").textContent).toContain(
      "Seu braço direito para de responder você por lá. Você pode vincular de novo quando quiser.",
    );
  });

  test("linked: Desconectar asks first, then the row goes back to Vincular", async () => {
    const { state, row } = await linkedAccounts({
      name: "Example Chat",
      links: [link({ status: "active", expiresAt: null, confirmedAt: new Date().toISOString() })],
    });
    await disconnect(row() as HTMLElement);
    const dialog = dialogOf("Desconectar o Example Chat?");
    await click(within(dialog).getByRole("button", { name: "Desconectar" }));
    expect(calls(state, "surfaces.remove")).toEqual([["link-1"]]);
    expect(document.body.textContent).toContain("Example Chat desconectado");
    expect(within(row() as HTMLElement).getByRole("button", { name: "Vincular" })).toBeTruthy();
  });

  test("linked: the unread reminder, on by default; its delay and quiet hours save at once (ADR 0234)", async () => {
    const { state } = await linkedAccounts({
      name: "Example Chat",
      links: [link({ status: "active", expiresAt: null, confirmedAt: new Date().toISOString() })],
    });
    const toggle = screen().getByRole("switch", { name: "Lembrete de não lidas" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const after = screen().getByRole("combobox", { name: "Lembrar depois de" });
    expect(after.textContent).toBe("4 h");
    after.focus();
    await act(async () => fireEvent.keyDown(after, { key: "Enter" }));
    await click(screen().getByRole("option", { name: "8 h" }));
    expect(screen().getByRole("combobox", { name: "De" }).textContent).toBe("22:00");
    expect(screen().getByRole("combobox", { name: "Até" }).textContent).toBe("08:00");
    await click(toggle);
    expect(calls(state, "surfaces.setNudge")).toEqual([
      ["link-1", { afterHours: 8 }],
      ["link-1", { on: false }],
    ]);
    expect(screen().queryByRole("combobox", { name: "Lembrar depois de" })).toBeNull();
  });

  test("linked, in several workspaces: Responde em shows the one that answers and changes it at once", async () => {
    const active = link({ status: "active", expiresAt: null, confirmedAt: new Date().toISOString() });
    // One workspace, and it answers: nothing to choose.
    const alone = await linkedAccounts({ name: "Example Chat", links: [active] });
    expect(document.getElementById("notice-surface-workspace-help")).toBeNull();
    expect(alone.row()).toBeTruthy();
    cleanup();

    const { state } = await linkedAccounts({ name: "Example Chat", links: [{ ...active }] }, [
      { id: "org-other", name: "Northwind" },
    ]);
    const row = document.getElementById("notice-surface-workspace-help")?.closest(".ac-setrow") as HTMLElement;
    expect(row.querySelector(".ac-setrow__title")?.textContent).toBe("Responde em");
    expect(document.getElementById("notice-surface-workspace-help")?.textContent).toBe(
      "No Example Chat você fala com um workspace por vez.",
    );
    // Right under the app's own row, before its reminder.
    expect(row.previousElementSibling?.querySelector("#notice-surface-status")).toBeTruthy();
    expect(row.nextElementSibling?.querySelector("#notice-surface-nudge-help")).toBeTruthy();
    const choice = within(row).getByRole("combobox", { name: "Responde em" });
    expect(choice.textContent).toBe("Acme");
    choice.focus();
    await act(async () => fireEvent.keyDown(choice, { key: "Enter" }));
    expect(
      screen()
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Acme", "Northwind"]);
    await click(screen().getByRole("option", { name: "Northwind" }));
    expect(calls(state, "surfaces.setWorkspace")).toEqual([["link-1", "org-other"]]);
    expect(within(row).getByRole("combobox", { name: "Responde em" }).textContent).toBe("Northwind");
    // The link itself stays: its sender, its reminder.
    expect(document.getElementById("notice-surface-status")?.textContent).toBe("+55 (11) 90000-0001 · Ana");
    expect(calls(state, "surfaces.remove")).toEqual([]);

    // Refused there: the cause, and the choice stays where it was.
    if (state.surface) state.surface.workspaceError = new ApiError(409, "surface.no_assistant", "no assistant");
    const again = within(row).getByRole("combobox", { name: "Responde em" });
    again.focus();
    await act(async () => fireEvent.keyDown(again, { key: "Enter" }));
    await click(screen().getByRole("option", { name: "Acme" }));
    expect(document.body.textContent).toContain("Escolha outro workspace para vincular.");
    expect(within(row).getByRole("combobox", { name: "Responde em" }).textContent).toBe("Northwind");
    cleanup();

    // The workspace that answered is gone: the one left is offered, and the select says to choose.
    await linkedAccounts({ name: "Example Chat", links: [{ ...active, orgId: null, orgName: null }] });
    expect(screen().getByRole("combobox", { name: "Responde em" }).textContent).toBe("Escolha um workspace");
    cleanup();

    // Only the workspaces whose assistant may talk to the person are offered: in three, answered in two.
    const others = [
      { id: "org-other", name: "Northwind" },
      { id: "org-closed", name: "Closed Co" },
    ];
    const reachable = [
      { orgId: ORG_ID, name: "Acme" },
      { orgId: "org-other", name: "Northwind" },
    ];
    await linkedAccounts({ name: "Example Chat", links: [{ ...active }], workspaces: reachable }, others);
    const offered = screen().getByRole("combobox", { name: "Responde em" });
    offered.focus();
    await act(async () => fireEvent.keyDown(offered, { key: "Enter" }));
    expect(
      screen()
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Acme", "Northwind"]);
    cleanup();
    // Answered in the link's own alone: nothing to choose, whatever else the person is a member of.
    await linkedAccounts({ name: "Example Chat", links: [{ ...active }], workspaces: reachable.slice(0, 1) }, others);
    expect(document.getElementById("notice-surface-workspace-help")).toBeNull();
  });

  test("each failure says what happened with one way out", async () => {
    // A code the server won't make here: its cause, and only Fechar, since a retry can't pass.
    const final = await linkedAccounts({
      name: "Example Chat",
      links: [],
      mintError: new ApiError(409, "surface.no_assistant", "no assistant"),
    });
    await click(within(final.row() as HTMLElement).getByRole("button", { name: "Vincular" }));
    let dialog = dialogOf(/Fale com/);
    expect(within(dialog).getByRole("alert").textContent).toContain("Escolha outro workspace para vincular.");
    expect(within(dialog).queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    await click(within(dialog).getAllByRole("button", { name: "Fechar" }).at(-1) as HTMLElement);
    expect(screen().queryByRole("dialog")).toBeNull();
    cleanup();

    // One that may pass later: Tentar de novo.
    const mint = await linkedAccounts({
      name: "Example Chat",
      links: [],
      mintError: new ApiError(429, "rate_limited", "slow down"),
    });
    await click(within(mint.row() as HTMLElement).getByRole("button", { name: "Vincular" }));
    dialog = dialogOf(/Fale com/);
    expect(within(dialog).getByRole("alert")).toBeTruthy();
    if (mint.state.surface) mint.state.surface.mintError = undefined;
    await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
    expect(dialog.textContent).toContain("Seu código KQ7M-3XP2");
    cleanup();

    // The sender is linked to as many accounts as it can be: once one is unlinked, a new code is the way on.
    const full = await linkedAccounts({
      name: "Example Chat",
      links: [link({ shared: true })],
      confirmError: new ApiError(409, "surface.accounts_full", "full"),
    });
    await click(full.row() as HTMLElement);
    await click(within(dialogOf(/Example Chat\?/)).getByRole("button", { name: "Sim, vincular" }));
    dialog = screen().getByRole("dialog");
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Esse remetente já está vinculado a todas as contas que pode ter. Desvincule uma delas e depois gere um novo código.",
    );
    if (full.state.surface) {
      full.state.surface.confirmError = undefined;
    }
    await click(within(dialog).getByRole("button", { name: "Gerar um novo código" }));
    expect(calls(full.state, "surfaces.remove")).toEqual([["link-1"]]);
    expect(dialogOf(/Fale com/).textContent).toContain("Seu código KQ7M-3XP1");
    cleanup();

    // No longer in that workspace: only Fechar, the words say where to go.
    const gone = await linkedAccounts({
      name: "Example Chat",
      links: [link()],
      confirmError: new ApiError(409, "surface.no_workspace", "gone"),
    });
    await click(gone.row() as HTMLElement);
    await click(within(dialogOf(/Example Chat\?/)).getByRole("button", { name: "Sim, vincular" }));
    dialog = screen().getByRole("dialog");
    expect(within(dialog).getByRole("alert").textContent).toContain("Você não está mais neste workspace.");
    expect(within(dialog).queryByRole("button", { name: "Gerar um novo código" })).toBeNull();
    await click(within(dialog).getAllByRole("button", { name: "Fechar" }).at(-1) as HTMLElement);
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("worst case: long names, a display with nothing to break at, right-to-left words, in German", async () => {
    const worst = await linkedAccounts({
      name: LONG_SURFACE,
      links: [link({ display: LONG_HANDLE, profileName: LONG_PROFILE, orgName: LONG_WORKSPACE })],
    });
    await showIn(worst.app.services, "de");
    await click(worst.row() as HTMLElement);
    const dialog = screen().getByRole("dialog");
    expect(dialog.textContent).toContain(LONG_HANDLE);
    expect(dialog.textContent).toContain(LONG_PROFILE);
    // Untrusted words are text, isolated for their own direction.
    expect(dialog.querySelectorAll(".surface-sender bdi")).toHaveLength(2);
    cleanup();

    const code = await linkedAccounts({ name: LONG_SURFACE, links: [] });
    await showIn(code.app.services, "de");
    await click(
      within(code.row() as HTMLElement)
        .getAllByRole("button")
        .at(-1) as HTMLElement,
    );
    expect(screen().getByRole("dialog").textContent).toContain(LONG_SURFACE);
    cleanup();

    const active = await linkedAccounts({
      name: LONG_SURFACE,
      links: [link({ status: "active", display: LONG_HANDLE, profileName: LONG_PROFILE, expiresAt: null })],
    });
    await showIn(active.app.services, "de");
    expect(document.getElementById("notice-surface-status")?.textContent).toBe(`${LONG_HANDLE} · ${LONG_PROFILE}`);
    cleanup();

    // With a picture: beside the same words, in the confirm step and on the row.
    const face = "https://images.example.com/x.jpg";
    const pictured = await linkedAccounts({
      name: LONG_SURFACE,
      links: [link({ display: LONG_HANDLE, profileName: LONG_PROFILE, orgName: LONG_WORKSPACE, avatarUrl: face })],
    });
    await showIn(pictured.app.services, "de");
    await click(pictured.row() as HTMLElement);
    const withFace = screen().getByRole("dialog");
    expect(withFace.querySelector(".ac-mediarow__face img")?.getAttribute("src")).toBe(face);
    expect(withFace.querySelectorAll(".surface-sender bdi")).toHaveLength(2);
    cleanup();
    await linkedAccounts({
      name: LONG_SURFACE,
      links: [
        link({ status: "active", display: LONG_HANDLE, profileName: LONG_PROFILE, expiresAt: null, avatarUrl: face }),
      ],
    });
    expect(document.querySelector("#notice-surface-status img")?.getAttribute("src")).toBe(face);
    cleanup();

    const spaced = await linkedAccounts({
      name: LONG_SURFACE,
      links: [link({ status: "active", display: LONG_DISPLAY, profileName: LONG_PROFILE, expiresAt: null })],
    });
    await showIn(spaced.app.services, "de");
    expect(document.getElementById("notice-surface-status")?.textContent).toBe(`${LONG_DISPLAY} · ${LONG_PROFILE}`);
  });

  test("the app's logo leads its row in the glyphs' box and color, a plain glyph without one", async () => {
    // The test DOM loads no image: this one says every logo loaded, as a browser does for a file that exists.
    const RealImage = globalThis.Image;
    globalThis.Image = class {
      onload: (() => void) | null = null;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;
    try {
      await linkedAccounts({ name: "Examplechat", links: [] });
      await settle(4);
      const glyphOf = (id: string) =>
        document.getElementById(id)?.closest(".ac-setrow")?.querySelector<SVGElement>(".ac-setrow__lead > svg");
      const mark = glyphOf("notice-surface-help");
      expect(mark?.querySelector("image")?.getAttribute("href")).toBe("/connectors/examplechat.svg");
      expect(mark?.querySelector("rect")?.getAttribute("fill")).toBe("currentColor");
      expect(mark?.getAttribute("class")).toBe("ac-icon");
      // The other rows of the card carry no icon at all: only a maker's mark leads a row.
      expect(glyphOf("notice-email-help")).toBeFalsy();
      expect(document.querySelector(".ac-setrow__lead .connector-icon")).toBeNull();
      const width = mark?.style.width;
      cleanup();
      await linkedAccounts({ name: "Example Chat", links: [] });
      await settle(4);
      expect(glyphOf("notice-surface-help")?.querySelector("image")).toBeNull();
      expect(glyphOf("notice-surface-help")?.style.width).toBe(width ?? "");
    } finally {
      globalThis.Image = RealImage;
    }
  });

  test("at the longest name, in every language: the steps leave the name to the button under them", async () => {
    const { app, row } = await linkedAccounts({ name: LONG_SURFACE, links: [] });
    await click(
      within(row() as HTMLElement)
        .getAllByRole("button")
        .at(-1) as HTMLElement,
    );
    const open = screen().getByRole("dialog").querySelector("a[href]") as HTMLElement;
    open.addEventListener("click", (e) => e.preventDefault());
    await click(open);
    // The wait: every step on screen, the send step with its line.
    for (const lang of LOCALE_CODES) {
      await showIn(app.services, lang);
      const dialog = screen().getByRole("dialog");
      expect(dialog.querySelectorAll(".dv-step__text")).toHaveLength(1);
      for (const step of dialog.querySelectorAll(".dv-step")) expect(step.textContent).not.toContain(LONG_SURFACE);
      expect(open.textContent).toContain(LONG_SURFACE);
    }
  });

  // The asked confirm step at its worst, for CI's geometry check: the longest name in its two lines, the longest
  // sender, every language's words around the two boxes.
  test("at the longest name, in every language: an asked link's confirm keeps its two boxes and names the app", async () => {
    const { app, row } = await linkedAccounts({
      name: LONG_SURFACE,
      links: [link({ asked: true, display: LONG_HANDLE, profileName: LONG_PROFILE, orgName: LONG_WORKSPACE })],
    });
    await click(row() as HTMLElement);
    for (const lang of LOCALE_CODES) {
      await showIn(app.services, lang);
      const dialog = screen().getByRole("dialog");
      const group = within(dialog).getByRole("group");
      expect(group.getAttribute("aria-label")?.trim()).toBeTruthy();
      expect(within(group).getAllByRole("textbox")).toHaveLength(2);
      const lines = [...dialog.querySelectorAll(".surface-link > p")].map((p) => p.textContent ?? "");
      // Who may link, the digits' line, the consent: the first two name the app, none is left in English's place.
      expect(lines).toHaveLength(3);
      expect(lines.slice(0, 2).every((line) => line.includes(LONG_SURFACE))).toBe(true);
      expect(dialog.querySelector(".dv-steps")).toBeNull();
    }
  });

  // The same step for a sender linked to another account too: one more line, which names the app in every language.
  test("at the longest name, in every language: an asked link of a shared sender says so before the digits", async () => {
    const { app, row } = await linkedAccounts({
      name: LONG_SURFACE,
      links: [
        link({ asked: true, shared: true, display: LONG_HANDLE, profileName: LONG_PROFILE, orgName: LONG_WORKSPACE }),
      ],
    });
    await click(row() as HTMLElement);
    const seen = new Set<string>();
    for (const lang of LOCALE_CODES) {
      await showIn(app.services, lang);
      const dialog = screen().getByRole("dialog");
      const lines = [...dialog.querySelectorAll(".surface-link > p")].map((p) => p.textContent ?? "");
      expect(lines).toHaveLength(4);
      expect(lines.slice(0, 3).every((line) => line.includes(LONG_SURFACE))).toBe(true);
      expect(within(within(dialog).getByRole("group")).getAllByRole("textbox")).toHaveLength(2);
      seen.add(lines[1] ?? "");
    }
    // Each language says it in its own words.
    expect(seen.size).toBe(LOCALE_CODES.length);
  });

  // The worst case for CI's geometry check (the capture keeps each language's list): the longest name with its long
  // word, the longest sender, every language's words on the buttons. Each row's one button is on its name's line at the
  // row's end, or under the name at the end when the name's longest word and it can't share the line (`endline`).
  test("in every language, the list's buttons end their names' lines: the help behind the ⓘ, a state under the name", async () => {
    for (const links of [
      [],
      [
        link({
          status: "active",
          display: LONG_DISPLAY,
          profileName: LONG_PROFILE,
          expiresAt: null,
          orgId: "org-long",
          orgName: LONG_WORKSPACE,
        }),
      ],
    ]) {
      const { app, row } = await linkedAccounts({ name: LONG_SURFACE, links }, [
        { id: "org-long", name: LONG_WORKSPACE },
      ]);
      for (const lang of LOCALE_CODES) {
        await showIn(app.services, lang);
        expect(row()?.querySelector(".ac-setrow__end > .ac-btn:last-child")).toBeTruthy();
        expect(document.getElementById("notice-surface-status")?.textContent ?? null).toBe(
          links.length ? `${LONG_DISPLAY} · ${LONG_PROFILE}` : null,
        );
        // The workspace row under the app's own: its name alone, the workspace's in its select at the row's end.
        const answers = document.getElementById("notice-surface-workspace-help")?.closest(".ac-setrow");
        expect(Boolean(answers)).toBe(links.length > 0);
        expect(answers?.querySelector(".ac-setrow__title")?.textContent ?? "").not.toContain(LONG_SURFACE);
        expect(answers?.querySelector(".ac-setrow__end > .ac-select:last-child")?.textContent ?? null).toBe(
          links.length ? LONG_WORKSPACE : null,
        );
      }
      cleanup();
    }
  });
});

describe("a message written on the outside chat app", () => {
  const seeded = (style: "bubbles" | "comfortable" | "left") => {
    const state = withChatPrefs(seedState(), { channelStyle: style, dmStyle: style });
    const me = state.me?.user.id ?? "";
    state.surface = { name: "Example Chat", links: [] };
    const message = (id: string, via: Record<string, unknown>) =>
      ({
        id,
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person", id: me },
        body: `mensagem ${id}`,
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        meta: { via },
      }) as Message;
    state.messages = [
      message("m1", { kind: "surface", surface: "example chat", linkId: "link-1" }),
      message("m2", { kind: "surface", surface: "example chat", linkId: "link-1", forwarded: true }),
      message("m3", { kind: "surface", surface: "otherchat", linkId: "link-2" }),
    ];
    return state;
  };
  const marks = () => [...document.querySelectorAll<HTMLElement>(".ac-msg__via")];

  test("its glyph and words before the time say via the app, forwarded ones say so, the name falling back to the id", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seeded("bubbles")) });
    await settle(8);
    const tags = marks();
    expect(tags.map((tag) => tag.querySelector(".ac-msg__via-label")?.textContent)).toEqual([
      "via Example Chat",
      "encaminhada via Example Chat",
      "via Otherchat",
    ]);
    const tip = (tag: HTMLElement | undefined) =>
      document.getElementById(tag?.getAttribute("aria-describedby") ?? "")?.textContent;
    expect(tip(tags[0])).toBe("Enviada por Walter pelo Example Chat");
    expect(tip(tags[1])).toBe("Walter encaminhou isto do Example Chat. As palavras são de outra pessoa.");
  });

  test("a forwarded message with its post's address opens the post and keeps the quote glyph", async () => {
    const state = seeded("comfortable");
    state.messages.push({
      ...(state.messages[1] as Message),
      id: "m4",
      createdAt: new Date().toISOString(),
      meta: {
        via: {
          kind: "surface",
          surface: "example chat",
          linkId: "link-1",
          forwarded: true,
          url: "https://chat.example.com/post/4",
        },
      },
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const [plain, forwarded, , linked] = marks();
    expect(linked?.tagName).toBe("A");
    expect(linked?.getAttribute("href")).toBe("https://chat.example.com/post/4");
    expect(linked?.querySelector(".ac-msg__via-label")?.textContent).toBe("encaminhada via Example Chat");
    const glyph = (tag: HTMLElement | undefined) => tag?.querySelector("svg")?.innerHTML;
    expect(glyph(linked)).toBeTruthy();
    expect(glyph(linked)).toBe(glyph(forwarded));
    expect(glyph(linked)).not.toBe(glyph(plain));
  });

  test("my own rows show it in every look, grouped ones too, never only to screen readers", async () => {
    for (const style of ["bubbles", "comfortable", "left"] as const) {
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seeded(style)) });
      await settle(8);
      const tags = marks();
      expect(tags).toHaveLength(3);
      for (const tag of tags) expect(tag.closest(".ac-visually-hidden")).toBeNull();
      if (style === "bubbles") for (const tag of tags) expect(tag.closest(".ac-msg__stamp")).toBeTruthy();
      cleanup();
    }
  });
});

test("the posts a public surface's message replied to or quoted show as quotes on it, with nothing to open", async () => {
  for (const style of ["bubbles", "comfortable"] as const) {
    const state = withChatPrefs(seedState(), { channelStyle: style, dmStyle: style });
    state.messages = [
      {
        id: "m-post",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person", id: state.me?.user.id ?? "" },
        body: "send it to Bea please",
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        meta: {
          via: { kind: "surface", surface: "example social", linkId: "link-9" },
          outsideContext: [{ kind: "quoted", author: "@someone_else", text: "Our launch is on Friday." }],
        },
      } as Message,
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const quote = document.querySelector(".msg-quote--outside");
    expect(quote?.tagName).toBe("SPAN");
    expect(quote?.textContent).toBe("@someone_elseOur launch is on Friday.");
    expect(quote?.querySelector("a")).toBeNull();
    cleanup();
  }
});

test("a public post's via line opens the post, its quote the post it quoted and the handle its author's profile", async () => {
  const state = withChatPrefs(seedState(), { channelStyle: "comfortable", dmStyle: "comfortable" });
  state.messages = [
    {
      id: "m-post",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: state.me?.user.id ?? "" },
      body: "send it to Bea please",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      meta: {
        via: {
          kind: "surface",
          surface: "example social",
          linkId: "link-9",
          url: "https://social.example.com/walter/status/1001",
        },
        outsideContext: [
          {
            kind: "quoted",
            author: "@someone_else",
            text: "Our launch is on Friday.",
            url: "https://social.example.com/someone_else/status/900",
          },
        ],
      },
    } as Message,
    // The worst a service may send: the longest handle and post, the longest address, a name that is no handle of
    // the address (no profile link), in a script that runs right to left.
    {
      id: "m-post-worst",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: state.me?.user.id ?? "" },
      body: "",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(Date.now() - 30_000).toISOString(),
      meta: {
        via: {
          kind: "surface",
          surface: "example social",
          linkId: "link-9",
          url: `https://social.example.com/walter/status/${"9".repeat(470)}`,
        },
        outsideContext: [
          {
            kind: "replied_to",
            author: `@${"aleksandra_wisniewska_kowalczyk_".repeat(2)}`,
            text: `${"Bartholomew asked whether the northwind-industries-holdings rollout slips to the next quarter. ".repeat(40)}`,
            url: `https://social.example.com/${"aleksandra_wisniewska_kowalczyk_".repeat(2)}/status/1`,
          },
          {
            kind: "quoted",
            author: "@فريق_المبيعات",
            text: "إطلاقنا يوم الجمعة 🚀",
            url: "https://social.example.com/i/web/status/2",
          },
        ],
      },
    } as Message,
  ];
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  const worst = [...document.querySelectorAll<HTMLAnchorElement>(".msg-quote--outside a")].slice(2);
  expect(worst.map((a) => a.className)).toEqual(["msg-quote__who", "msg-quote__excerpt", "msg-quote__excerpt"]);
  const via = document.querySelector<HTMLAnchorElement>("a.ac-msg__via");
  expect(via?.getAttribute("href")).toBe("https://social.example.com/walter/status/1001");
  expect([via?.target, via?.rel]).toEqual(["_blank", "noopener noreferrer"]);
  expect(via?.getAttribute("aria-description")).toBe("Enviada por Walter pelo Example social");
  const links = [...document.querySelectorAll<HTMLAnchorElement>(".msg-quote--outside a")].slice(0, 2);
  expect(links.map((a) => [a.textContent, a.getAttribute("href"), a.rel])).toEqual([
    ["@someone_else", "https://social.example.com/someone_else", "noopener noreferrer"],
    ["Our launch is on Friday.", "https://social.example.com/someone_else/status/900", "noopener noreferrer"],
  ]);
});

describe("the linked email's undo", () => {
  const undoPage = async (undo: NonNullable<ReturnType<typeof seedState>["surface"]>["undo"], token = "tok-1") => {
    const state = seedState({ me: null });
    state.surface = { name: "Example Chat", links: [], undo };
    await renderApp(`/email-undo?kind=surface${token ? `&token=${token}` : ""}`, { api: createFakeApi(state) });
    return state;
  };

  test("only its button unlinks; it names the app and the sender", async () => {
    const state = await undoPage({ unlinked: true, display: "5511900000001" });
    expect(screen().getByRole("heading", { name: "Desvincular o app de chat?" })).toBeTruthy();
    expect(calls(state, "surfaces.undo")).toEqual([]);
    await click(screen().getByRole("button", { name: /Desvincular/ }));
    expect(calls(state, "surfaces.undo")).toHaveLength(1);
    expect(screen().getByRole("heading", { name: "Example Chat desvinculado." })).toBeTruthy();
    expect(document.body.textContent).toContain("+55 (11) 90000-0001 não alcança mais a sua conta.");
    expect(screen().getByRole("link", { name: "Abrir o agentes.chat" })).toBeTruthy();
  });

  test("already ended, a link that no longer works, and too many tries", async () => {
    await undoPage({ unlinked: false, display: null });
    await click(screen().getByRole("button", { name: /Desvincular/ }));
    expect(screen().getByRole("heading", { name: "Já desvinculado." })).toBeTruthy();
    // Said as what it means now, not that it happened before: the title says that.
    expect(document.body.textContent).toContain("Esse remetente no Example Chat não alcança mais a sua conta.");
    cleanup();

    await undoPage(undefined);
    await click(screen().getByRole("button", { name: /Desvincular/ }));
    expect(screen().getByRole("heading", { name: "Este link para desfazer não funciona mais." })).toBeTruthy();
    expect(document.body.textContent).toContain("configurações de notificações");
    cleanup();

    await undoPage(undefined, "");
    expect(screen().getByRole("heading", { name: "Este link para desfazer não funciona mais." })).toBeTruthy();
    expect(screen().queryByRole("button", { name: /Desvincular/ })).toBeNull();
    cleanup();

    await undoPage(new ApiError(429, "rate_limited", "slow down"));
    await click(screen().getByRole("button", { name: /Desvincular/ }));
    expect(screen().getByRole("alert")).toBeTruthy();
    expect(screen().getByRole("button", { name: /Desvincular/ })).toBeTruthy();
  });

  test("worst case: a long app name and a display with nothing to break at, in German", async () => {
    const state = seedState({ me: null });
    state.surface = { name: LONG_SURFACE, links: [], undo: { unlinked: false, display: LONG_HANDLE } };
    const app = await renderApp("/email-undo?kind=surface&token=tok-w", { api: createFakeApi(state) });
    await showIn(app.services, "de");
    await click(screen().getByRole("button"));
    expect(document.body.textContent).toContain(LONG_HANDLE);
  });
});
