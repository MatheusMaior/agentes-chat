import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { domWindow, setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
/** Radix menus open from the keyboard here (a pointer press, not a click, opens them with a mouse). */
const press = async (el: Element, key: string) => {
  await act(async () => {
    fireEvent.keyDown(el, { key });
    fireEvent.keyUp(el, { key });
  });
  await settle(2);
};
// The workspace card opens its dropdown: the workspace's options, then your workspaces.
const openMenu = async (trigger: HTMLElement) => {
  trigger.focus();
  await press(trigger, "Enter");
  return screen().getAllByRole("menu")[0] as HTMLElement;
};
/** An item's name without its description, count or check. */
const itemName = (el: Element) => el.querySelector(".ac-menu__label")?.firstChild?.textContent ?? "";
/** The workspace's options: the items outside Your workspaces, but Add workspace's. */
const options = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .filter((i) => !i.closest('[role="group"]') && i.getAttribute("aria-haspopup") === null)
    .map(itemName);
/** The drawing of an element's first icon. */
const drawing = (el: Element | null | undefined) => el?.querySelector("svg")?.innerHTML;
const go = async (path: string, state = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(6);
  return { ...r, state };
};

describe("finding the settings", () => {
  test("the workspace header opens into its menu without repeating the only workspace as a destination", async () => {
    const { router } = await go("issues");
    const header = screen().getByRole("button", { name: "Menu do workspace Acme" });
    const menu = await openMenu(header);
    expect(menu.getAttribute("aria-label")).toBe("Menu do workspace Acme");
    // The head is the only copy of the name. Adding another workspace is still one menu away.
    const head = menu.firstElementChild as HTMLElement;
    expect(head.matches("[data-menu-head]")).toBe(true);
    expect(head.textContent).toBe(header.textContent);
    expect(within(menu).getAllByText("Acme")).toHaveLength(1);
    expect(within(menu).queryByRole("group", { name: "Seus workspaces" })).toBeNull();
    expect(within(menu).getAllByRole("menuitem").map(itemName)).toEqual([
      "Convidar pessoas",
      "Membros",
      "Aplicativos",
      "Agentes e acesso",
      "Skills",
      "Configurações do workspace",
      "Adicionar workspace",
    ]);
    // Apps wears the app store's icon, as the sidebar's store tile draws it, never the plug (ADR 0016 addendum).
    const store = drawing(document.querySelector(".sidebar__store"));
    expect(store).toBeTruthy();
    const apps = within(menu).getByRole("menuitem", { name: /^Aplicativos/ });
    expect(drawing(apps)).toBe(store);
    await click(apps);
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/connectors`);
    // The entry's title, first in the page, its tabs under it.
    expect(document.querySelector(".settings__body .ac-pagehead h2")?.textContent).toBe("Aplicativos");
    // Settings' list draws the same icon for it.
    const sections = screen().getByRole("navigation", { name: "Seções das configurações" });
    expect(drawing(within(sections).getByRole("link", { name: /^Aplicativos/ }))).toBe(store);
  });

  test("when I can switch, the menu checks my workspace and reads the whole count beside a short badge", async () => {
    const state = seedState();
    const me = state.me;
    if (!me) throw new Error("signed in");
    me.organizations.push({ id: "org-beta", name: "Beta", role: "member" });
    state.deviceAccounts = [
      {
        current: true,
        user: { id: me.user.id, name: me.user.name, email: me.user.email, image: null },
        organizations: me.organizations,
        unread: [{ orgId: "org-beta", unread: 1280, waiting: 0 }],
      },
    ];
    await go("issues", state);
    const menu = await openMenu(screen().getByRole("button", { name: "Menu do workspace Acme" }));
    const mine = within(menu).getByRole("group", { name: "Seus workspaces" });
    const [here] = within(mine).getAllByRole("menuitem");
    expect(here && itemName(here)).toBe("Acme");
    expect(here?.getAttribute("aria-current")).toBe("true");
    // Marked by the chosen option's check at its end, never by words beside its name.
    expect(here?.querySelector(".ac-menu__check")).not.toBeNull();
    expect(here?.textContent).toBe("Acme");
    const beta = within(mine).getByRole("menuitem", { name: /Beta/ });
    expect(within(beta).getByRole("img", { name: "1280 mensagens não lidas" }).textContent).toBe("99+");
  });

  test("a warning on the only workspace stays visible", async () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (!org) throw new Error("signed in");
    org.deletion = {
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      requestedAt: new Date().toISOString(),
      requestedBy: null,
    };
    await go("issues", state);
    const menu = await openMenu(screen().getByRole("button", { name: "Menu do workspace Acme" }));
    expect(within(menu).getByRole("menuitem", { name: /Acme.*Sendo apagado/ })).toBeTruthy();
  });

  test("a failed switch explains the error and retries the same account after the menu has closed", async () => {
    const state = seedState();
    state.deviceAccounts = [
      {
        current: false,
        user: { id: "user-ana", name: "Ana", email: "ana@example.com", image: null },
        organizations: [{ id: "org-studio", name: "Studio", role: "member" }],
        unread: [],
      },
    ];
    const api = createFakeApi(state);
    const attempts: string[] = [];
    api.account.switchDeviceAccount = async (userId) => {
      attempts.push(userId);
      throw new Error("offline");
    };
    const { router } = await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(6);
    const menu = await openMenu(screen().getByRole("button", { name: "Menu do workspace Acme" }));
    await click(within(menu).getByRole("menuitem", { name: "Studio" }));
    await settle(4);
    expect(screen().queryByRole("menu")).toBeNull();
    expect(screen().getByText("Algo deu errado. Tente de novo.")).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/issues`);
    await click(screen().getByRole("button", { name: "Tentar de novo" }));
    expect(attempts).toEqual(["user-ana", "user-ana"]);
  });

  test("Add workspace says each way: create one only for whoever can make one (on agentes.chat Cloud, by invitation for now), another account", async () => {
    for (const [can, ways] of [
      [undefined, ["Criar workspace", "Adicionar outra conta"]],
      [false, null],
    ] as const) {
      const state = seedState();
      if (state.me && can === false) state.me.user.canCreateWorkspace = false;
      await go("issues", state);
      const menu = await openMenu(screen().getByRole("button", { name: "Menu do workspace Acme" }));
      const add = within(menu).queryByRole("menuitem", { name: "Adicionar workspace" });
      if (ways) {
        // Its ways in a menu beside it.
        expect(add?.getAttribute("aria-haspopup")).toBe("menu");
        add?.focus();
        await press(add as HTMLElement, "ArrowRight");
        const sub = screen().getAllByRole("menu")[1] as HTMLElement;
        expect(within(sub).getAllByRole("menuitem").map(itemName)).toEqual([...ways]);
      } else {
        // A way alone is the line itself: nothing to create here, so another account.
        expect(add).toBeNull();
        expect(within(menu).queryByRole("menuitem", { name: /Criar workspace/ })).toBeNull();
        expect(within(menu).getByRole("menuitem", { name: "Adicionar outra conta" })).toBeTruthy();
      }
      cleanup();
    }
  });

  test("members see only what they can open", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go("issues", state);
    const menu = await openMenu(screen().getByRole("button", { name: "Menu do workspace Acme" }));
    expect(options(menu)).toEqual(["Membros", "Aplicativos", "Skills", "Configurações do workspace"]);
  });

  test("one gear in the sidebar: the voice panel's, after the person's name (the column's only on the rail)", async () => {
    await go("issues");
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    const gears = within(nav).getAllByRole("link", { name: "Configurações" });
    expect(gears.map((g) => g.closest(".sidebar__foot .sidebar__me") !== null)).toEqual([true]);
  });

  test("every section has its own URL, with the sub-nav marking it", async () => {
    // Each with the entry of the list that holds it, whose name titles the page, its tabs under it.
    const sections: [string, string, string][] = [
      ["account", "Sua conta", "account"],
      ["general", "Workspace", "general"],
      ["members", "Pessoas", "members"],
      ["invites", "Pessoas", "members"],
      ["access", "Aplicativos", "connectors"],
      ["connectors", "Aplicativos", "connectors"],
      ["storage", "Armazenamento", "storage"],
      ["devices", "Dispositivos", "devices"],
      ["usage", "IA e uso", "usage"],
      ["import", "Importar e exportar", "import"],
    ];
    for (const [id, heading, entry] of sections) {
      await go(`settings/${id}`);
      expect(screen().getAllByRole("heading", { level: 2, name: heading }).length).toBeGreaterThan(0);
      const nav = screen().getByRole("navigation", { name: "Seções das configurações" });
      const current = within(nav)
        .getAllByRole("link")
        .find((l) => l.getAttribute("aria-current") === "page");
      expect(current?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings/${entry}`);
      cleanup();
    }
  });

  test("a long workspace name wraps under the nav's title beside its mark, whole, never widening the nav", async () => {
    const state = seedState();
    const name = "Cooperativa Agroindustrial dos Produtores Rurais do Vale do Jequitinhonha";
    if (state.me?.organizations[0]) state.me.organizations[0].name = name;
    await go("settings/general", state);
    const org = document.querySelector(".settings__org") as HTMLElement;
    expect(org.classList.contains("ac-iconline")).toBe(true);
    expect(org.textContent).toBe(name);
    // The pages' own header, as the inbox's: the title, and the workspace on the line under it.
    const head = org.closest(".ac-pagehead") as HTMLElement;
    expect(head.closest("nav")?.getAttribute("aria-label")).toBe("Seções das configurações");
    expect(head.querySelector("h1.ac-pagehead__title")?.textContent).toBe("Configurações");
    expect(org.parentElement?.className).toBe("ac-pagehead__meta");
  });

  test("on a phone the top bar names the workspace: the settings' header doesn't say it again", async () => {
    const media = spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query === "(max-width: 760px)",
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    try {
      await go("settings/general");
      expect(document.querySelector(".shell__bar-name")?.textContent).toBe("Acme");
      expect(document.querySelector(".settings__org")).toBeNull();
      expect(document.querySelector(".settings__head h1")?.textContent).toBe("Configurações");
    } finally {
      media.mockRestore();
    }
  });

  test("Sobre o agentes.chat: for a member too, with the license's attribution, the version and the source", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    state.instance = { version: "2026.11.06.1", sourceUrl: "https://git.example.com/fork" };
    await go("settings/about", state);
    expect(screen().getAllByRole("heading", { level: 2, name: "Sobre o agentes.chat" }).length).toBeGreaterThan(0);
    const site = screen().getByRole("link", { name: "agentes.chat" });
    expect(site.closest("h2")?.textContent).toBe("Baseado no agentes.chat da AGENTESCHAT, LLC");
    expect(site.getAttribute("href")).toBe("https://agentes.chat");
    expect(screen().getByText("2026.11.06.1")).toBeTruthy();
    expect(screen().getByRole("link", { name: "GNU Affero General Public License v3" }).getAttribute("href")).toBe(
      "https://www.gnu.org/licenses/agpl-3.0.html",
    );
    expect(
      screen()
        .getByRole("link", { name: /git\.example\.com\/fork/ })
        .getAttribute("href"),
    ).toBe("https://git.example.com/fork");
    expect(screen().getByText("Copyright © 2026 AGENTESCHAT, LLC e colaboradores")).toBeTruthy();
  });

  test("a newer server release: who configures the workspace gets its upgrade and one notice, a member neither", async () => {
    const release = { version: "0.1.19", url: "https://github.com/agentes-chat/agentes-chat/releases/tag/v0.1.19" };
    const state = seedState({ authConfig: { cloud: false } });
    state.instance = { version: "0.1.18" };
    state.serverRelease = release;
    await go("settings/about", state);
    expect(screen().getByRole("heading", { level: 2, name: "Atualize para a 0.1.19" })).toBeTruthy();
    expect(screen().getByRole("link", { name: "Saiu a 0.1.19" }).getAttribute("href")).toBe(release.url);
    const commands = [...document.querySelectorAll(".about-update .machine-command code")].map((c) => c.textContent);
    expect(commands).toEqual([
      "curl -fsSLO https://raw.githubusercontent.com/agentes-chat/agentes-chat/v0.1.19/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
      "~/.agentes/app/0.1.19/bin/agentes-server service install --data ~/.agentes",
    ]);
    expect(screen().getByText("Saiu o agentes.chat 0.1.19 para este servidor")).toBeTruthy();
    expect(state.serverReleaseAsked).toBeGreaterThan(0);
    cleanup();

    const member = seedState({ authConfig: { cloud: false } });
    if (member.me?.organizations[0]) member.me.organizations[0].role = "member";
    member.instance = { version: "0.1.18" };
    member.serverRelease = release;
    await go("settings/about", member);
    expect(screen().getByText("0.1.18")).toBeTruthy();
    expect(screen().queryByRole("heading", { level: 2, name: "Atualize para a 0.1.19" })).toBeNull();
    // Nothing asked of GitHub for whoever can't act on it.
    expect(member.serverReleaseAsked ?? 0).toBe(0);
  });

  test("Sobre o agentes.chat only on a self-hosted server: agentes.chat Cloud lists it nowhere, its link opens Sua conta", async () => {
    const nav = () => within(screen().getByRole("navigation", { name: "Seções das configurações" }));
    const license = () => screen().queryByRole("link", { name: "GNU Affero General Public License v3" });
    const inPalette = async () => {
      await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
      await type(screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" }), "sobre");
      return screen().queryByRole("option", { name: /Sobre o agentes\.chat/ }) !== null;
    };
    await go("settings/about", seedState({ authConfig: { cloud: false } }));
    expect(nav().getByRole("link", { name: "Sobre o agentes.chat" }).getAttribute("aria-current")).toBe("page");
    expect(license()).not.toBeNull();
    expect(await inPalette()).toBe(true);
    cleanup();

    await go("settings/about", seedState({ authConfig: { cloud: true } }));
    expect(nav().queryByRole("link", { name: "Sobre o agentes.chat" })).toBeNull();
    expect(screen().getByRole("heading", { level: 2, name: "Sua conta" })).toBeTruthy();
    // The Cloud has no Sobre for anyone: nothing to say about the person's role.
    expect(screen().queryByText(/não abre com o seu cargo/)).toBeNull();
    expect(license()).toBeNull();
    expect(await inPalette()).toBe(false);
  });

  test("a section the person's role doesn't open says so where it lands, never silently on Sua conta", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go("settings/access", state);
    expect(screen().getByText(/não abre com o seu cargo/).textContent).toBe(
      "Agentes e acesso não abre com o seu cargo neste workspace. Quem gerencia os cargos pode liberar para você.",
    );
    cleanup();
    // Opened from its own nav, the section says nothing more.
    await go("settings/account", state);
    expect(screen().queryByText(/não abre com o seu cargo/)).toBeNull();
  });

  test("Configurações with no section named, opened by a member, lands on their first section with nothing to explain", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go("settings", state);
    const nav = screen().getByRole("navigation", { name: "Seções das configurações" });
    expect(nav.querySelector('[aria-current="page"]')).toBeTruthy();
    expect(screen().queryByText(/não abre com o seu cargo/)).toBeNull();
  });

  test("an unknown section goes back to Geral", async () => {
    const { router } = await go("settings/nada");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings`);
  });

  test("Sua conta: Perfil and Fuso horário edit my handle and time zone", async () => {
    const { state } = await go("settings/account");
    const nav = screen().getByRole("navigation", { name: "Seções das configurações" });
    // Mine, in the "Você" group: my own face, not an icon.
    const link = within(nav).getByRole("link", { name: "Sua conta" });
    expect(link.querySelector(".ac-avatar")?.textContent).toBe("W");
    expect(link.querySelector(".ac-icon")).toBeNull();
    await click(screen().getByRole("button", { name: /^Perfil/ }));
    await settle(2);
    const dialog = screen().getByRole("dialog", { name: "Seu perfil neste workspace" });
    await type(within(dialog).getByLabelText("Seu @"), "walt");
    // Our zone selector: search by city, Enter picks.
    const zoneBox = within(dialog).getByRole("combobox", { name: "Fuso horário" });
    expect(zoneBox.textContent).toContain("UTC");
    await click(zoneBox);
    await settle(2);
    const search = screen().getByRole("combobox", { name: "Buscar fuso" });
    await type(search, "lisboa");
    await act(async () => fireEvent.keyDown(search, { key: "Enter" }));
    await settle(2);
    expect(within(dialog).getByRole("combobox", { name: "Fuso horário" }).textContent).toContain("Lisboa");
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "orgs.updateMe")?.args).toEqual([
      ORG_ID,
      { handle: "walt", timezone: "Europe/Lisbon" },
    ]);
    expect(screen().getByText("Perfil salvo.")).toBeTruthy();
  });

  test("Usar o fuso do workspace: the locked selector shows the workspace's zone, not my own, and saving clears mine", async () => {
    const state = seedState();
    const me = state.members.find((m) => m.userId === state.me?.user.id);
    if (me) me.timezone = "Europe/Lisbon";
    await go("settings/account", state);
    await click(screen().getByRole("button", { name: /^Perfil/ }));
    await settle(2);
    const dialog = screen().getByRole("dialog", { name: "Seu perfil neste workspace" });
    const zone = () => within(dialog).getByRole("combobox", { name: "Fuso horário" });
    const useOrg = () => within(dialog).getByRole("checkbox", { name: "Usar o fuso do workspace" });
    expect(zone().textContent).toContain("Lisboa");
    await click(useOrg());
    expect(zone().textContent).toContain("Horário de Brasília");
    await click(useOrg());
    expect(zone().textContent).toContain("Lisboa");
    await click(useOrg());
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "orgs.updateMe")?.args.at(-1)).toMatchObject({ timezone: null });
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });

  test("Fuso horário in Sua conta says my zone in words under its name, as the selector does, never its id", async () => {
    for (const [zone, words] of [
      ["Europe/Lisbon", "Lisboa"],
      ["Asia/Kathmandu", "Horário do Nepal"],
    ] as const) {
      const state = seedState();
      const me = state.members.find((m) => m.userId === state.me?.user.id);
      if (me) me.timezone = zone;
      await go("settings/account", state);
      const item = screen().getByRole("button", { name: /^Fuso horário/ });
      // On a line of its own, as Perfil's: a long name ("Los Angeles (Pacífico dos EUA)") has the row's width.
      const line = item.querySelector(".ac-setrow__status")?.textContent;
      expect({ zone, line }).toEqual({ zone, line: words });
      cleanup();
    }
  });
});

describe("the current section in the nav", () => {
  test("is the agent page's current tab, a raised key with its edge, so light shows it as dark does", async () => {
    const css = (await Bun.file(new URL("../src/layout.css", import.meta.url).pathname).text()).replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const body = (selector: string) => css.split(`\n${selector} {`)[1]?.split("}")[0] ?? "";
    const of = (selector: string, prop: string) => new RegExp(`\\s${prop}: ([^;]+);`).exec(body(selector))?.[1];
    const current = '.settings__link[aria-current="page"]';
    const tab = '.agp-subnav__item[aria-current="true"]';
    for (const prop of ["background", "box-shadow"]) expect(of(current, prop)).toBe(of(tab, prop));
    expect(of(current, "box-shadow")).toContain("var(--e1)");
  });
});

describe("the sections' strip on a phone", () => {
  /**
   * A 390px strip (`across`) of 120px keys (`wide`) 4px apart from x = 16, moved by its own sideways scroll; each
   * scroll it's asked for is kept. Patched on Element.prototype, where the methods live, and put back there.
   */
  const real = { rect: Element.prototype.getBoundingClientRect, scrollTo: Element.prototype.scrollTo };
  const asked: (ScrollBehavior | undefined)[] = [];
  const box = (left: number, width: number) => ({ left, right: left + width, top: 0, bottom: 40, width, height: 40 });
  let wide = 120;
  let across = 390;
  function phone() {
    asked.length = 0;
    wide = 120;
    across = 390;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.classList.contains("settings__groups")) return box(0, across) as DOMRect;
      const strip = this.closest(".settings__groups");
      if (!strip || !this.classList.contains("settings__link")) return real.rect.call(this);
      const i = [...strip.querySelectorAll(".settings__link")].indexOf(this);
      return box(16 + i * (wide + 4) - strip.scrollLeft, wide) as DOMRect;
    };
    // The strip is only ever asked with options (a section's own tabs centre theirs too: not counted). happy-dom's own
    // scroll lands a smooth one on the next timer tick.
    Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions) {
      if (this.classList.contains("settings__groups")) asked.push(options?.behavior);
      Reflect.apply(real.scrollTo, this, [options]);
    } as typeof Element.prototype.scrollTo;
  }
  afterEach(() => {
    Element.prototype.getBoundingClientRect = real.rect;
    Element.prototype.scrollTo = real.scrollTo;
    domWindow().happyDOM.settings.device.prefersReducedMotion = "reduce";
    delete (document as { fonts?: unknown }).fonts;
  });
  /** Where the current section's key has its middle. */
  const middle = () => {
    const r = document.querySelector('.settings__link[aria-current="page"]')?.getBoundingClientRect();
    return r ? r.left + r.width / 2 : null;
  };

  test("opens with the current section's key in its middle, at once: Armazenamento, under Advanced", async () => {
    phone();
    await go("settings/storage");
    expect(middle()).toBe(195);
    expect(asked).toEqual(["instant"]);
  });

  test("a web font that arrives after it opened, changing every key's width, puts the key back in the middle", async () => {
    phone();
    let arrive = () => {};
    const ready = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    // As WebKit does: `ready` settles, and no `loadingdone` comes.
    const fonts = Object.assign(new EventTarget(), { status: "loading", ready });
    Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
    await go("settings/storage");
    expect(middle()).toBe(195);
    wide = 108;
    expect(middle()).not.toBe(195);
    await act(async () => arrive());
    expect(middle()).toBe(195);
    expect(asked).toEqual(["instant", "instant"]);
  });

  test("the strip's width changing (a phone turned, a window narrowed to a strip) puts the key back in the middle", async () => {
    phone();
    const g = globalThis as unknown as { ResizeObserver: unknown };
    const saved = g.ResizeObserver;
    const reports: (() => void)[] = [];
    g.ResizeObserver = class {
      report: () => void;
      constructor(report: () => void) {
        this.report = report;
      }
      observe(target: Element) {
        if (target.classList.contains("settings__groups")) reports.push(this.report);
      }
      unobserve() {}
      disconnect() {}
    };
    const report = () =>
      act(async () => {
        for (const r of reports) r();
      });
    try {
      across = 844;
      await go("settings/storage");
      expect(middle()).toBe(422);
      // The first report, at the width it opened with, moves nothing: a glide under way goes on.
      await report();
      expect(asked).toEqual(["instant"]);
      across = 390;
      await report();
      expect(middle()).toBe(195);
      expect(asked).toEqual(["instant", "instant"]);
    } finally {
      g.ResizeObserver = saved;
    }
  });

  test("another section glides its key to the middle; with reduced motion it moves at once", async () => {
    phone();
    domWindow().happyDOM.settings.device.prefersReducedMotion = "no-preference";
    const { router } = await go("settings/connectors");
    expect(middle()).toBe(195);
    await act(() =>
      router.navigate({ to: "/org/$orgId/settings/$section", params: { orgId: ORG_ID, section: "storage" } }),
    );
    await settle(2);
    expect(asked).toEqual(["instant", "smooth"]);
    expect(middle()).toBe(195);
    domWindow().happyDOM.settings.device.prefersReducedMotion = "reduce";
    await act(() =>
      router.navigate({ to: "/org/$orgId/settings/$section", params: { orgId: ORG_ID, section: "import" } }),
    );
    expect(asked.at(-1)).toBe("instant");
    expect(middle()).toBe(195);
  });
});
