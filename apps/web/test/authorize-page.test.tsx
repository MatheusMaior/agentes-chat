import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { LEAVE_MS } from "@/pages/AuthorizePage";
import { createFakeApi, type FakeState, fakeAppsOf, ORG_ID, seedState } from "./fake-api";
import type { FakeApps } from "./fakes/apps";
import { shownText } from "./hint";
import { pick } from "./new-agent-flow";
import { renderApp, settle } from "./render";

const REQ = "0192f0a0-0000-7000-8000-000000000001";
let assign: Mock<(url: string | URL) => void>;
beforeEach(() => {
  assign = spyOn(window.location, "assign").mockImplementation(() => {});
});
afterEach(() => {
  assign.mockRestore();
  cleanup();
});

const open = async (
  setup?: (apps: FakeApps) => void,
  state: FakeState = seedState(),
  path = `/autorizar?req=${REQ}`,
) => {
  const api = createFakeApi(state);
  const apps = fakeAppsOf.get(api) as FakeApps;
  setup?.(apps);
  const r = await renderApp(path, { api });
  await settle(6);
  return { ...r, state, apps };
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const page = () => document.querySelector(".consent-page") as HTMLElement;
const title = () => within(page()).getByRole("heading", { level: 1 });
const calls = (state: FakeState, method: string) => state.calls.filter((c) => c.method === method).map((c) => c.args);
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

describe("/autorizar: an AI app asks to act as this person (ADR 0119)", () => {
  test("signed out: sign in first, then come back to the same request", async () => {
    const { router } = await renderApp(`/autorizar?req=${REQ}`, { api: createFakeApi(seedState({ me: null })) });
    expect(router.state.location.pathname).toBe("/login");
    expect(String((router.state.location.search as { redirect?: string }).redirect)).toContain(`req=${REQ}`);
  });

  test("a verified app: its mark on the sky, its name in bold, where it proved itself, the account and the access", async () => {
    await open((apps) => apps.addConsent(REQ));
    expect(title().textContent).toBe("Claude quer acessar sua conta");
    expect(title().querySelector("b")?.textContent).toBe("Claude");
    expect(page().querySelector(".consent__band .ac-brand")?.getAttribute("data-mark")).toBe("claude");
    // The team asleep on the night sky until Permitir.
    expect(page().querySelector(".consent__band .team-scene__cast[data-awake]")).toBeNull();
    expect(page().querySelectorAll(".consent__band .team-scene__agent")).toHaveLength(3);
    expect(page().textContent).toContain("Identidade confirmada em claude.ai");
    // One workspace: its name joins the account's line, the email only.
    expect(page().querySelector(".consent__account")?.textContent).toBe("Acmewalter@acme.testTrocar de conta");
    expect(within(page()).getByRole("button", { name: "Trocar de conta" })).toBeTruthy();
    expect(within(page()).queryByRole("combobox", { name: "Workspace" })).toBeNull();
    expect(
      within(page())
        .getByRole("radio", { name: /Ler e mandar tarefas aos agentes/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    // Each option says what it gives in its own line; that it never passes the person's own reach stays in sight under
    // them, what that covers behind the label's ⓘ.
    expect(shownText(page())).toContain("Ele nunca pode fazer mais do que você.");
    expect(shownText(page())).not.toContain("Nunca mais do que você mesmo pode fazer");
    expect([...page().querySelectorAll(".ac-optrow__desc")].map((d) => d.textContent)).toEqual([
      "Manda mensagens e arquivos em seu nome e lê as respostas.",
      "Vê agentes, canais, páginas da wiki, arquivos e respostas, sem mandar nada.",
    ]);
    expect(within(page()).getByRole("button", { name: "Sobre Acesso" })).toBeTruthy();
    expect(page().querySelector(".consent__note")?.textContent).toBe("Continue só se você começou esta conexão agora.");
    // Said once: where it returns is the address it proved itself at.
    expect(page().textContent).not.toContain("Volta para");
    expect(within(page()).queryByRole("alert")).toBeNull();
  });

  test("Permitir: the chosen workspace and access go once; Pronto, then back to the app once, even after a re-render", async () => {
    const { state, rerender } = await open((apps) => apps.addConsent(REQ));
    await click(within(page()).getByRole("radio", { name: /Só ler/ }));
    await click(within(page()).getByRole("button", { name: "Permitir" }));
    expect(calls(state, "apps.decide")).toEqual([[REQ, { decision: "allow", orgId: ORG_ID, access: "read" }]]);
    expect(page().textContent).toContain("Pronto");
    expect(page().textContent).toContain("Pode voltar ao Claude.");
    // Day comes and the team gets up.
    expect(page().querySelector(".consent__band .team-scene__cast[data-awake]")).not.toBeNull();
    expect(assign).not.toHaveBeenCalled();
    await wait(LEAVE_MS + 50);
    expect(assign).toHaveBeenCalledTimes(1);
    const to = new URL(String(assign.mock.calls[0]?.[0]));
    expect([to.searchParams.get("code"), to.searchParams.get("state"), to.searchParams.get("iss")]).toEqual([
      "c0de",
      "st4te",
      "https://agentes.example",
    ]);
    // A custom scheme leaves the page open: nothing goes twice.
    rerender(<div />);
    await wait(LEAVE_MS + 50);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  test("Cancelar: the app hears access_denied at once; nothing was shared", async () => {
    const { state } = await open((apps) => apps.addConsent(REQ));
    await click(within(page()).getByRole("button", { name: "Cancelar" }));
    expect(calls(state, "apps.decide")).toEqual([[REQ, { decision: "deny" }]]);
    expect(page().textContent).toContain("Conexão cancelada");
    expect(page().textContent).toContain("Nada foi compartilhado.");
    await wait(10);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(new URL(String(assign.mock.calls[0]?.[0])).searchParams.get("error")).toBe("access_denied");
  });

  test("an unverified site: its address in bold, the name it gives itself, and a warning when it borrows a known one", async () => {
    await open((apps) =>
      apps.addConsent(REQ, {
        displayKind: "https",
        name: "Claude",
        host: "claude-mcp.example",
        brand: null,
        returnsTo: "claude-mcp.example",
        reservedNameWarning: true,
      }),
    );
    expect(title().textContent).toBe("Um app em claude-mcp.example quer acessar sua conta");
    expect(title().querySelector("b")?.textContent).toBe("claude-mcp.example");
    expect(page().textContent).toContain("Ele se apresenta como Claude, sem verificação");
    expect(within(page()).getByRole("alert").textContent).toBe(
      "Este nome não foi confirmado. Confira o endereço acima.",
    );
    // No mark from a name: the initial.
    expect(page().querySelector(".consent__band .ac-brand")?.getAttribute("data-mark")).toBeNull();
    expect(page().querySelector(".consent__band .ac-brand__initial")?.textContent).toBe("C");
  });

  test("a hostile name is text, never markup, and shown whole", async () => {
    const hostile = "**Claude**<b>oi</b><img src=x onerror=alert(1)>";
    await open((apps) =>
      apps.addConsent(REQ, {
        displayKind: "https",
        name: hostile,
        host: "x.example",
        brand: null,
        returnsTo: "x.example",
      }),
    );
    expect(page().querySelector("img[src='x']")).toBeNull();
    const second = page().querySelector(".consent__second");
    expect(second?.textContent).toContain(hostile);
    expect(second?.textContent).not.toContain("…");
    expect(title().querySelectorAll("b")).toHaveLength(1);
  });

  test("a program on this computer: named as it calls itself, where it runs under it, calm, and its port in where it returns", async () => {
    await open((apps) =>
      apps.addConsent(REQ, {
        displayKind: "loopback",
        name: "Claude Code",
        host: null,
        brand: null,
        returnsTo: "localhost:33418\u200b",
        reservedNameWarning: false,
      }),
    );
    expect(title().textContent).toBe("Claude Code quer acessar sua conta");
    expect(title().querySelector("b")?.textContent).toBe("Claude Code");
    expect(page().querySelector(".consent__second")?.textContent).toBe("Um programa neste computador");
    // The computer's own mark, never a brand from a name nothing confirmed.
    expect(page().querySelector(".consent__band .ac-brand svg")).not.toBeNull();
    expect(page().querySelector(".consent__band .ac-brand")?.getAttribute("data-mark")).toBeNull();
    // One quiet note, no alarm: no alert and no notice box. It names the program: any program on this computer could
    // start this under that name, so the person checks they just did it there.
    expect(within(page()).queryByRole("alert")).toBeNull();
    expect(page().querySelector(".ac-alert")).toBeNull();
    // One line: when to go on, then where the browser goes back.
    expect(page().querySelector(".consent__note")?.textContent).toBe(
      "Continue só se você acabou de pedir isto no Claude Code. Volta para localhost:33418\\u{200b}",
    );
    expect(page().textContent).not.toContain("Apps de IA");
  });

  test("a program on this computer with no name: the computer is the title", async () => {
    await open((apps) =>
      apps.addConsent(REQ, { displayKind: "loopback", name: "", host: null, brand: null, returnsTo: "127.0.0.1:4100" }),
    );
    expect(title().textContent).toBe("Um programa neste computador quer acessar sua conta");
    expect(page().querySelector(".consent__second")).toBeNull();
    // Nothing names it, so no line names it, and it is "the program" once done.
    expect(page().textContent).toContain("Continue só se você começou esta conexão agora.");
    await click(within(page()).getByRole("button", { name: "Permitir" }));
    expect(page().textContent).toContain("Pode voltar ao programa.");
    expect(page().textContent).not.toContain("neste computador.");
  });

  test("a program with a long name and no space in it, in German: every line shows it whole and wraps it", async () => {
    const long = "northwind_industries_holdings_internal_mcp_bridge_client_v2";
    await open((apps) =>
      apps.addConsent(REQ, {
        displayKind: "loopback",
        name: long,
        host: null,
        brand: null,
        returnsTo: "127.0.0.1:53682",
        reservedNameWarning: false,
      }),
    );
    await pick(within(document.body).getByRole("combobox", { name: "Idioma" }), "Deutsch");
    await settle(6);
    expect(title().textContent).toBe(`${long} möchte auf dein Konto zugreifen`);
    expect(page().querySelector(".consent__note")?.textContent).toContain(
      `Mach nur weiter, wenn du das gerade eben in ${long} gestartet hast.`,
    );
  });

  test("Cursor's own scheme: Cursor, its mark, and back to the app on this computer", async () => {
    await open((apps) =>
      apps.addConsent(REQ, {
        displayKind: "app_scheme",
        name: "Cursor",
        host: null,
        brand: "cursor",
        returnsTo: "cursor://anysphere.cursor-mcp",
      }),
    );
    expect(title().textContent).toBe("Cursor quer acessar sua conta");
    expect(page().textContent).toContain("Volta para o app Cursor neste computador");
    expect(page().querySelector(".consent__band .ac-brand")?.getAttribute("data-mark")).toBe("cursor");
    // Said once, in words: the raw scheme never shows.
    expect(page().textContent?.match(/Volta para/g)).toHaveLength(1);
    expect(page().textContent).not.toContain("cursor://");
  });

  test("an app that asks only to read: no sending to choose", async () => {
    await open((apps) =>
      apps.addConsent(
        REQ,
        {},
        {
          request: {
            id: REQ,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            access: { requested: ["read"] },
            client: {
              displayKind: "verified",
              name: "Claude",
              host: "claude.ai",
              brand: "claude",
              returnsTo: "claude.ai",
              reservedNameWarning: false,
            },
          },
        },
      ),
    );
    // One access is no choice: said as the workspace is, with no card to pick.
    expect(within(page()).queryByRole("radio")).toBeNull();
    expect(page().querySelector(".consent__only")?.textContent).toBe(
      "Só lerVê agentes, canais, páginas da wiki, arquivos e respostas, sem mandar nada.",
    );
  });

  test("an app that asks to manage: creating agents, routines and skills is offered but not picked, said plainly, and goes once", async () => {
    const { state } = await open((apps) =>
      apps.addConsent(
        REQ,
        {},
        {
          request: {
            id: REQ,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            access: { requested: ["read", "write", "manage"] },
            client: {
              displayKind: "verified",
              name: "Claude",
              host: "claude.ai",
              brand: "claude",
              returnsTo: "claude.ai",
              reservedNameWarning: false,
            },
          },
        },
      ),
    );
    expect(
      within(page())
        .getByRole("radio", { name: /Ler e mandar tarefas/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(page().textContent).toContain(
      "Também muda agentes, rotinas, canais e configurações por você, só onde as suas permissões deixam.",
    );
    await click(within(page()).getByRole("radio", { name: /Tudo o que você pode fazer/ }));
    await click(within(page()).getByRole("button", { name: "Permitir" }));
    expect(calls(state, "apps.decide")).toEqual([[REQ, { decision: "allow", orgId: ORG_ID, access: "manage" }]]);
  });

  test("several workspaces: a picker, paused ones shown and not choosable; a workspace paused meanwhile says so", async () => {
    const OTHER = "00000000-0000-4000-8000-0000000000f2";
    const PAUSED = "00000000-0000-4000-8000-0000000000f3";
    const { state, apps } = await open((fake) =>
      fake.addConsent(
        REQ,
        {},
        {
          workspaces: [
            { id: ORG_ID, name: "Acme", logo: null, paused: false, current: true },
            { id: OTHER, name: "Estúdio", logo: null, paused: false, current: false },
            { id: PAUSED, name: "Antiga", logo: null, paused: true, current: false },
          ],
        },
      ),
    );
    const picker = within(page()).getByRole("combobox", { name: "Workspace" });
    expect(picker.textContent).toContain("Acme");
    const consent = apps.consents.get(REQ);
    if (consent) consent.workspaces[0] = { ...consent.workspaces[0], paused: true } as (typeof consent.workspaces)[0];
    await click(within(page()).getByRole("button", { name: "Permitir" }));
    expect(calls(state, "apps.decide")).toHaveLength(1);
    expect(within(page()).getByRole("alert").textContent).toBe("Este workspace está pausado. Escolha outro.");
    // The picker agrees with the alert: the chosen one now reads paused, and Permitir waits for another.
    expect(within(page()).getByRole("combobox", { name: "Workspace" }).textContent).toContain("Acme (pausado)");
    expect(within(page()).getByRole("button", { name: "Permitir" })).toHaveProperty("disabled", true);
    expect(assign).not.toHaveBeenCalled();
  });

  test("one being deleted says so with its date, not that it's paused", async () => {
    const dueAt = new Date(Date.now() + 5 * 86_400_000).toISOString();
    await open((fake) =>
      fake.addConsent(
        REQ,
        {},
        { workspaces: [{ id: ORG_ID, name: "Acme", logo: null, paused: true, current: true, deletion: { dueAt } }] },
      ),
    );
    expect(page().textContent).toContain("Acme (Sendo apagado, some em");
    expect(page().textContent).not.toContain("Acme (pausado)");
  });

  test("the only workspace paused: said once, with the way to it; nothing to allow, so no Permitir", async () => {
    const { state } = await open((apps) =>
      apps.addConsent(REQ, {}, { workspaces: [{ id: ORG_ID, name: "Acme", logo: null, paused: true, current: true }] }),
    );
    expect(page().textContent).not.toContain("Acme (pausado)");
    expect(within(page()).getByRole("alert").textContent).toContain(
      "Este workspace está pausado. Ative-o para conectar apps.",
    );
    const way = within(page()).getByRole("link", { name: "Abrir o workspace" });
    expect(way.getAttribute("href")).toBe(`/org/${ORG_ID}`);
    expect(way.classList.contains("ac-btn--primary")).toBe(true);
    // What it would allow is moot: no access to pick, no lists, no Permitir.
    expect(within(page()).queryByRole("radio")).toBeNull();
    expect(within(page()).queryByRole("button", { name: "Sobre Acesso" })).toBeNull();
    expect(within(page()).queryByRole("button", { name: "Permitir" })).toBeNull();
    await click(within(page()).getByRole("button", { name: "Cancelar" }));
    expect(calls(state, "apps.decide")).toEqual([[REQ, { decision: "deny" }]]);
  });

  test("every workspace paused: says so above the picker", async () => {
    await open((apps) =>
      apps.addConsent(
        REQ,
        {},
        {
          workspaces: [
            { id: ORG_ID, name: "Acme", logo: null, paused: true, current: true },
            { id: "00000000-0000-4000-8000-0000000000f2", name: "Estúdio", logo: null, paused: true, current: false },
          ],
        },
      ),
    );
    expect(within(page()).getByRole("alert").textContent).toContain("Todos os seus workspaces estão pausados.");
  });

  test("no workspace yet: says so, with Criar workspace", async () => {
    await open((apps) => apps.addConsent(REQ, {}, { workspaces: [] }));
    expect(page().textContent).toContain("Você ainda não está em um workspace");
    expect(within(page()).getByRole("link", { name: "Criar workspace" }).getAttribute("href")).toBe("/onboarding");
  });

  test("a request unknown, already answered or expired: back to the app; it never revokes anything", async () => {
    const { state } = await open();
    expect(page().textContent).toContain("Este pedido expirou");
    expect(within(page()).getByRole("link", { name: "Abrir o agentes.chat" }).getAttribute("href")).toBe("/");
    expect(page().textContent).toContain("Volte ao app e conecte de novo.");
    expect(calls(state, "apps.decide")).toEqual([]);
    cleanup();

    await open((apps) => {
      apps.addConsent(REQ);
      apps.nextError = new ApiError(410, "request_expired", "Expired");
    });
    expect(page().textContent).toContain("Este pedido expirou");
  });

  test("the server out of reach: Tentar de novo asks again", async () => {
    await open((apps) => {
      apps.addConsent(REQ);
      apps.nextError = new ApiError(503, "unavailable", "Down");
    });
    expect(page().textContent).toContain("Não foi possível continuar agora");
    await click(within(page()).getByRole("button", { name: "Tentar de novo" }));
    expect(title().textContent).toBe("Claude quer acessar sua conta");
  });

  test("the server's own refusals before a request: shown without signing in, nothing of the request echoed", async () => {
    const cases: [string, string][] = [
      ["app_desconhecido", "No Claude Code, digite /mcp, escolha agentes e Clear authentication."],
      ["pedido_invalido", "O app mandou um pedido de conexão incompleto."],
      [
        "endereco_de_retorno",
        "Este app pediu para voltar a um endereço que ele não registrou. Por segurança, paramos aqui.",
      ],
      ["muitas_tentativas", "Muitas tentativas"],
      ["indisponivel", "Não foi possível continuar agora"],
      ["<script>", "Não foi possível continuar agora"],
    ];
    for (const [code, says] of cases) {
      const { router } = await open(undefined, seedState({ me: null }), `/autorizar?erro=${encodeURIComponent(code)}`);
      expect(router.state.location.pathname).toBe("/autorizar");
      expect(page().textContent).toContain(says);
      expect(page().textContent).not.toContain("<script>");
      if (code === "app_desconhecido") {
        // What happened and the way out on the card; how in each app waits behind the ⓘ at the line's end.
        expect(page().querySelector(".auth__lead .ac-hintline > :first-child")?.textContent).toBe(
          "O app guardou um registro que não vale mais. Apague a conexão salva nele e conecte de novo.",
        );
        expect(within(page()).getByRole("button", { name: "Sobre Não reconhecemos este app." })).toBeTruthy();
      }
      cleanup();
    }
  });

  test("the language switch changes this page only", async () => {
    await open((apps) => apps.addConsent(REQ));
    // The app's own language on this browser (matched with the server's at sign-in) stays as it was.
    const kept = localStorage.getItem("agentes.locale");
    await pick(within(document.body).getByRole("combobox", { name: "Idioma" }), "English");
    await settle(6);
    expect(title().textContent).toBe("Claude wants to access your account");
    expect(within(page()).getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(localStorage.getItem("agentes.locale")).toBe(kept);
  });
});
