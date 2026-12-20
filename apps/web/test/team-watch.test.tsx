import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

test("what the right hand found: the problem itself as the headline, in the reader's language, and a button that names the way out", async () => {
  const state = seedState({
    // The seed's proposals would be rows among what waits (ADR 0218): this is about what the right hand found.
    proposals: [],
    notifications: [
      notification({
        id: "n-apps",
        kind: "team_watch",
        waiting: true,
        actors: [{ type: "agent", id: ADA_ID }],
        count: 4,
        latest: {
          reason: "connector",
          names: ["Slack", "Notion", "Linear"],
          text: "Slack, Notion, Linear, and 1 more need reconnecting.",
        },
      }),
      notification({
        id: "n-plan",
        kind: "team_watch",
        waiting: true,
        actors: [{ type: "agent", id: ADA_ID }],
        latest: { reason: "sign_in", names: ["Claude da Ana"], text: "The sign-in for Claude da Ana ended." },
      }),
      notification({
        id: "n-out",
        kind: "team_watch",
        waiting: true,
        actors: [{ type: "agent", id: ADA_ID }],
        source: { agentId: ADA_ID },
        latest: { reason: "budget_out", names: ["Ada"], text: "Ada is out of budget." },
      }),
      notification({
        id: "n-pc",
        kind: "team_watch",
        waiting: true,
        actors: [{ type: "agent", id: ADA_ID }],
        latest: { reason: "computer", names: ["Mac do escritório"], text: "The computer is offline." },
      }),
      notification({
        id: "n-budget",
        kind: "team_watch",
        actors: [{ type: "agent", id: ADA_ID }],
        source: { agentId: ADA_ID },
        latest: { reason: "budget_low", names: ["Ada"], text: "Ada is about to run out of budget." },
      }),
      // A cause from a newer server: its own sentence stands.
      notification({
        id: "n-new",
        kind: "team_watch",
        waiting: true,
        actors: [{ type: "agent", id: ADA_ID }],
        latest: { reason: "something_new", names: ["X"], text: "Algo novo parou. Veja em Configurações" },
      }),
    ],
  });
  await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
  await settle(8);
  const waiting = screen().getByRole("region", { name: "Precisa da sua atenção" });
  const row = (id: string) => document.querySelector(`.ib-list [data-n="${id}"]`) as HTMLElement;
  /** A click on a row opens it beside the list (ADR 0218). */
  const open = async (id: string) => {
    await act(async () => fireEvent.click(row(id)));
    await settle(4);
    return document.querySelector("section.ib-read") as HTMLElement;
  };
  const headline = (id: string) => row(id).querySelector(".ib-row__line")?.textContent;
  /** The open item's one button: the way out of its cause, never a plain Abrir. */
  const button = async (id: string) =>
    within((await open(id)).querySelector(".ib-decide") as HTMLElement)
      .getAllByRole("button")
      .map((b) => b.textContent);
  for (const id of ["n-apps", "n-plan", "n-out", "n-pc", "n-new"]) expect(waiting.contains(row(id))).toBe(true);
  // The headline is the problem, said for how many there are. Nothing under it says it again: the line under it is
  // only where it is fixed.
  expect(headline("n-apps")).toBe("Slack, Notion, Linear e mais 1 precisam ser reconectados.");
  expect(headline("n-apps")).not.toContain("Ada");
  expect(row("n-apps").querySelector(".ib-row__sub")?.textContent).toBe("Aplicativos");
  // Open: who found it is named once, on the line over the headline, and no words repeat it under.
  const apps = await open("n-apps");
  expect(apps.querySelector(".ib-read__who")?.textContent).toMatch(/^Ada · Aplicativos · /);
  expect(apps.querySelector("h2.ib-read__title")?.textContent).toBe(
    "Slack, Notion, Linear e mais 1 precisam ser reconectados.",
  );
  expect(apps.querySelector(".ib-read__say")).toBeNull();
  expect(await button("n-apps")).toEqual(["Reconectar"]);
  expect(headline("n-plan")).toBe("O login de Claude da Ana acabou.");
  expect(await button("n-plan")).toEqual(["Entrar de novo"]);
  expect(headline("n-out")).toBe("O orçamento de Ada acabou.");
  expect(await button("n-out")).toEqual(["Aumentar orçamento"]);
  expect(headline("n-pc")).toBe("Mac do escritório está offline com agentes esperando.");
  expect(await button("n-pc")).toEqual(["Trocar computador"]);
  // A cause this build doesn't know: the server's sentence is the headline, and its button only opens.
  expect(headline("n-new")).toBe("Algo novo parou. Veja em Configurações");
  expect(row("n-new").querySelector(".ib-row__sub")).toBeNull();
  expect(await button("n-new")).toEqual(["Abrir"]);
  expect(document.querySelector("section.ib-read .ib-read__say")).toBeNull();

  // A budget about to end waits on nobody: a plain row, its sentence said once.
  const budget = row("n-budget");
  expect(waiting.contains(budget)).toBe(false);
  expect(headline("n-budget")).toBe("O orçamento de Ada está quase no fim.");
  // Its sentence isn't said again: the line under it is only where it's fixed, in plain words.
  expect(budget.querySelector(".ib-row__sub")?.textContent).toBe("IA e uso");
  expect((await open("n-budget")).querySelector(".ib-read__say")).toBeNull();
});

test("where the team trips over itself: plain rows that say what rubs and open where it is fixed", async () => {
  const state = seedState({
    proposals: [],
    notifications: [
      notification({
        id: "n-gap",
        kind: "team_watch",
        actors: [{ type: "agent", id: ADA_ID }],
        source: { agentId: ADA_ID },
        latest: {
          reason: "access_gap",
          names: ["Sentry"],
          text: "Your agents keep hitting the same refusal from Sentry.",
        },
      }),
      notification({
        id: "n-always",
        kind: "team_watch",
        actors: [{ type: "agent", id: ADA_ID }],
        source: { agentId: ADA_ID },
        latest: { reason: "always_candidate", names: ["Ada"], text: "This week you approved every request from Ada." },
      }),
      notification({
        id: "n-limit",
        kind: "team_watch",
        actors: [{ type: "agent", id: ADA_ID }],
        latest: { reason: "plan_limit", names: ["Claude da Ana"], text: "Claude da Ana hit its limit." },
      }),
      notification({
        id: "n-orphan",
        kind: "team_watch",
        actors: [{ type: "agent", id: ADA_ID }],
        latest: { reason: "routines_orphaned", names: ["Atlas"], text: "Atlas was archived." },
      }),
    ],
  });
  const { router } = await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
  await settle(8);
  const row = (id: string) => document.querySelector(`.ib-list [data-n="${id}"]`) as HTMLElement;
  const headline = (id: string) => row(id).querySelector(".ib-row__line")?.textContent;
  const open = async (id: string) => {
    await act(async () => fireEvent.click(row(id)));
    await settle(4);
    return within(document.querySelector("section.ib-read .ib-decide") as HTMLElement).getAllByRole("button");
  };
  expect(headline("n-gap")).toBe(
    "Seus agentes continuam recebendo a mesma recusa de Sentry. Tentar de novo não muda nada, então dê o acesso ou diga a eles quem pode.",
  );
  expect(headline("n-always")).toBe("Nesta semana você aprovou todos os pedidos de Ada e não recusou nenhum.");
  expect(headline("n-limit")).toBe("Claude da Ana chegou ao limite hoje com vários agentes esperando.");
  expect(headline("n-orphan")).toBe(
    "Atlas foi arquivado e as atualizações dos painéis dele pararam. Passe para outro agente.",
  );
  // The line under says only where it is fixed: an agent's own wall has none (the face says whose).
  const sub = (id: string) => row(id).querySelector(".ib-row__sub")?.textContent ?? null;
  expect([sub("n-gap"), sub("n-always"), sub("n-limit"), sub("n-orphan")]).toEqual([
    null,
    "Aprovações",
    "IA e uso",
    "Rotina",
  ]);
  expect((await open("n-orphan")).map((b) => b.textContent)).toEqual(["Ver rotinas"]);
  expect((await open("n-limit")).map((b) => b.textContent)).toEqual(["Ver contas de IA"]);
  expect((await open("n-always")).map((b) => b.textContent)).toEqual(["Ajustar aprovações"]);
  const [see] = await open("n-gap");
  expect(see?.textContent).toBe("Ver acesso");
  await act(async () => fireEvent.click(see as HTMLElement));
  await settle(4);
  expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/${ADA_ID}`);
});
