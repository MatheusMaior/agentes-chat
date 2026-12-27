import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * An agent with no internet (ADR 0237, amendment 2026-12-10): its line in the reader's words, marked Automatic, the
 * way out for who may use it, the card it ends as, and the computers' pages. Made-up names only.
 */

afterEach(cleanup);

const LAPTOP = "00000000-0000-4000-8000-0000000009d1";
const BOX = "00000000-0000-4000-8000-0000000009d2";
const DESK = "00000000-0000-4000-8000-0000000009d3";
const click = (el: Element) => act(async () => fireEvent.click(el));

function setup() {
  const state = seedState();
  const api = createFakeApi(state);
  const machines = fakeMachinesOf.get(api);
  machines?.pair({ id: LAPTOP, name: "MacBook Air da Ana", kind: "connected", online: false });
  machines?.pair({
    id: BOX,
    name: "Computador da Acme",
    kind: "managed",
    os: "other",
    online: true,
    egressOffline: { machineId: LAPTOP, name: "MacBook Air da Ana", userName: "Walter", userId: "u-walter" },
  });
  machines?.pair({ id: DESK, name: "PC do escritório", kind: "connected", online: true, noInternet: "own" });
  machines?.setOutages({
    outages: [],
    targets: [],
    noInternet: [{ machineId: LAPTOP, cause: "lent_offline", agentIds: [ADA_ID] }],
  });
  const base = state.messages[0] as (typeof state.messages)[number];
  const line = (id: string, cause: string, computer: string, extra: Record<string, unknown> = {}) =>
    state.messages.push({
      ...base,
      id,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "…",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: {
        bodyCode: "no_internet",
        bodyParams: { computer },
        noInternet: {
          cause,
          key: `${cause}:${id}`,
          computerId: cause === "own" ? DESK : LAPTOP,
          agentId: ADA_ID,
          ...extra,
        },
      },
      createdAt: new Date().toISOString(),
    });
  line("m-own", "own", "PC do escritório", { backAt: "2026-10-14T13:40:00.000Z" });
  line("m-lent", "lent_offline", "MacBook Air da Ana");
  return { state, api };
}

describe("an agent with no internet", () => {
  test("its line in the reader's words, with no tag, with the way out, and an ended one as a card", async () => {
    const { state, api } = setup();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const body = document.body.textContent ?? "";
    expect(body).toContain(
      "Estou sem internet. Uso só a internet de MacBook Air da Ana, e ele não está compartilhando agora.",
    );
    expect(body).toContain("PC do escritório está sem internet, então não alcanço minha IA.");
    expect(body).not.toMatch(/EAI_AGAIN|Anthropic|suporte/);
    // No "Automática" tag beside the name: the line's own words already say it.
    expect(document.querySelectorAll(".ac-msg__note")).toHaveLength(0);
    // The line that ended: its words kept, a done card under them.
    const back = [...document.querySelectorAll<HTMLElement>(".rq-done")].find((e) =>
      e.textContent?.includes("Internet de volta ·"),
    );
    expect(back).toBeTruthy();
    expect(within(back as HTMLElement).queryByRole("button")).toBeNull();
    // The one still cut off: one tap, the lent computer's owner gets Undo.
    const use = screen().getAllByRole("button", { name: "Usar a conexão de sempre" });
    expect(use).toHaveLength(1);
    await click(use[0] as HTMLElement);
    await settle(4);
    const call = state.calls.find((c) => c.method === "devices.updateComputer");
    expect(call?.args).toEqual([ORG_ID, LAPTOP, { internetOnly: false }]);
    expect(document.body.textContent).toContain("Os agentes voltaram à conexão de sempre.");
    expect(screen().getByRole("button", { name: "Desfazer" })).toBeTruthy();
  });

  test("never an outage: no offline banner and no waiting card for a computer that is online", async () => {
    const { api } = setup();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    expect(screen().queryByRole("region", { name: "Computadores desconectados" })).toBeNull();
    expect(document.querySelector(".rq-open")).toBeNull();
  });

  test("the workspace's computer's page names the computer lent only, with the way out", async () => {
    const { api } = setup();
    await renderApp(`/org/${ORG_ID}/settings/computers/${BOX}`, { api });
    await settle(10);
    expect(document.body.textContent).toContain("Agentes sem internet: MacBook Air da Ana está offline");
    expect(screen().getAllByRole("button", { name: "Usar a conexão de sempre" }).length).toBeGreaterThan(0);
  });

  test("the workspace's computer's page says the computer lent only was removed, with nothing to press", async () => {
    const api = createFakeApi(seedState());
    fakeMachinesOf.get(api)?.pair({
      id: BOX,
      name: "Computador da Acme",
      kind: "managed",
      os: "other",
      online: true,
      egressOnlyEnded: { name: "MacBook Air da Ana", at: "2026-12-20T10:00:00.000Z" },
    });
    await renderApp(`/org/${ORG_ID}/settings/computers/${BOX}`, { api });
    await settle(10);
    expect(document.body.textContent).toContain(
      "MacBook Air da Ana foi removido, então os agentes não usam mais só a internet dele.",
    );
    expect(document.body.textContent).not.toContain("Agentes sem internet");
    expect(screen().queryByRole("button", { name: "Usar a conexão de sempre" })).toBeNull();
  });

  test("a person's computer with no internet of its own says so on its page", async () => {
    const { api } = setup();
    await renderApp(`/org/${ORG_ID}/settings/computers/${DESK}`, { api });
    await settle(10);
    expect(document.body.textContent).toContain("Sem internet neste computador. Os agentes esperam até ela voltar.");
  });
});
