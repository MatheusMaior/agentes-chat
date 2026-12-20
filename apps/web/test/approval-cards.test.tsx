import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/* Requests are decided in the inbox, on the conversation's own card open beside the list (ADR 0218). */

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
/** A request waiting on me: its notification, the inbox's row. */
const asked = (approvalId: string, agentId = ADA_ID) =>
  notification({
    id: `n-${approvalId}`,
    kind: "approval",
    waiting: true,
    actors: [{ type: "agent", id: agentId }],
    source: { approvalId, channelId: ENG_ID },
  });
/** The fake backend's state with these requests waiting in my inbox, and no proposal among them. */
const inbox = (...items: ReturnType<typeof asked>[]) => seedState({ notifications: items, proposals: [] });
const row = (approvalId: string) => document.querySelector(`.ib-row[data-n="n-${approvalId}"]`) as HTMLElement;
/** Requests sharing a card open beside the list as that card. */
const card = () => document.querySelector(".ib-read .rq") as HTMLElement;
const title = () => card().querySelector(".rq__heading b")?.textContent;
/** One request open beside the list: the inbox's own read of it (ADR 0273). */
const read = () => document.querySelector(".ib-read .rqp") as HTMLElement;
/** The request the read is about: its Approve button says which. */
const readId = () => read()?.querySelector("[data-approve]")?.getAttribute("data-approve") ?? null;
const ids = (el: Element) => [...el.querySelectorAll("[data-approve]")].map((b) => b.getAttribute("data-approve"));

describe("The inbox: requests sharing a card", () => {
  test("come together on one card with 'Approve all', which decides exactly them", async () => {
    const state = inbox(asked("ap-g1"), asked("ap-deploy", ATLAS_ID));
    const [merge] = state.approvals;
    if (!merge) throw new Error("no approval");
    const goal = (id: string, month: string, minutes: number) => ({
      ...merge,
      id,
      tool: "goal_upsert",
      title: `Meta de ${month}`,
      detail: `panel.goal_upsert · month=${month}`,
      params: { month },
      createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    });
    state.approvals.splice(0, 1, goal("ap-g1", "2026-11", 3), goal("ap-g2", "2026-12", 2));
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(4);
    // The request without a card stands alone, read on its own.
    await click(row("ap-deploy"));
    expect(readId()).toBe("ap-deploy");
    expect(card()).toBeNull();
    await click(row("ap-g1"));
    const group = card();
    expect(title()).toBe("Ada pede 2 aprovações");
    // Each request one line of the card, never with the values it runs with (its call's own line,
    // "panel.goal_upsert · month=2026-11", kept after its connection went): its details show them, with its own
    // decision.
    const items = [...group.querySelectorAll(".rq__items > .rq__item")];
    expect(items.map((li) => ids(li))).toEqual([[], []]);
    expect(items.map((li) => li.querySelector(".rq__wt small")?.textContent ?? null)).toEqual([null, null]);
    expect(group.textContent).not.toContain("month=");
    await click(within(items[0] as HTMLElement).getByRole("button", { name: "Ver detalhes" }));
    expect(ids(card().querySelector(".rq__items > .rq__item") as HTMLElement)).toEqual(["ap-g1"]);
    // Its two buttons over them all are one group, in the card's footer.
    const foot = group.querySelector(".rq__foot") as HTMLElement;
    expect([...foot.querySelectorAll(":scope > button")].map((b) => b.textContent)).toEqual([
      "Aprovar tudo",
      "Recusar todos",
    ]);
    await click(within(foot).getByRole("button", { name: "Aprovar tudo" }));
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args).toEqual([
      ORG_ID,
      ["ap-g1", "ap-g2"],
      "approve",
    ]);
    expect(state.approvals.filter((a) => a.id.startsWith("ap-g")).map((a) => a.status)).toEqual([
      "approved",
      "approved",
    ]);
  });

  test("waiting requests of one kind: one line each, 'Approve all' over them", async () => {
    const state = inbox(asked("ap-s1"));
    const [merge] = state.approvals;
    if (!merge) throw new Error("no approval");
    const sql = (id: string, query: string, minutes: number) => ({
      ...merge,
      id,
      tool: "supabase_execute_sql",
      title: "Supabase: Execute sql",
      detail: `execute_sql · query=${query}`,
      params: { query },
      createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    });
    state.approvals.splice(0, 1, sql("ap-s1", "select 1", 4), sql("ap-s2", "select 2", 3), sql("ap-s3", "select 3", 2));
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(4);
    await click(row("ap-s1"));
    const group = card();
    expect(title()).toBe("Ada pede 3 aprovações");
    // One line each, the decision for all of them at the foot: no request a button of its own on the face.
    expect(group.querySelectorAll(".rq__items > .rq__item")).toHaveLength(3);
    expect(ids(group)).toEqual(["all-ap-s1"]);
    await click(within(group).getByRole("button", { name: "Aprovar tudo" }));
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args).toEqual([
      ORG_ID,
      ["ap-s1", "ap-s2", "ap-s3"],
      "approve",
    ]);
  });
});

describe("The inbox: the request beside the list", () => {
  /** The seed's first request as a GitHub comment whose server title is only the tool's name. */
  function withComment() {
    const state = inbox(asked("ap-merge"), asked("ap-deploy", ATLAS_ID));
    const merge = state.approvals.find((a) => a.id === "ap-merge");
    if (!merge) throw new Error("no approval");
    Object.assign(merge, {
      tool: "add_issue_comment",
      scope: "github:issues.write",
      title: "GitHub: add_issue_comment",
      detail: "add_issue_comment · acme/loja · issue 45",
      connector: "github",
      params: { owner: "acme", repo: "loja", issue_number: 45, body: "Os testes passaram. Pode revisar?" },
    });
    return state;
  }

  test("one row per request; the selected one opens beside it with its action in words and the decision", async () => {
    const state = withComment();
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(6);
    const list = screen().getByRole("region", { name: "Precisa da sua atenção" });
    expect(list.contains(row("ap-merge"))).toBe(true);
    expect(list.contains(row("ap-deploy"))).toBe(true);
    await click(row("ap-merge"));
    expect(row("ap-merge").getAttribute("aria-current")).toBe("true");
    expect(row("ap-deploy").getAttribute("aria-current")).toBeNull();
    expect(readId()).toBe("ap-merge");
    expect(read().querySelector(".ib-read__who")?.textContent).toStartWith("Ada pede sua aprovação");
    // The server's title was only the tool's name: the action with its object, and the comment it will publish.
    expect(read().querySelector(".ib-read__title")?.textContent).toBe("Comentar na issue #45");
    expect(read().textContent).toContain("Os testes passaram. Pode revisar?");
    // The decision alone at its foot: Approve and Refuse, nothing counting down (ADR 0273).
    const acts = read().querySelector(".rqp__acts") as HTMLElement;
    expect(within(acts).getByRole("button", { name: "Recusar" })).toBeTruthy();
    expect(read().textContent).not.toContain("para decidir");
    await click(acts.querySelector('[data-approve="ap-merge"]') as HTMLElement);
    expect(state.calls.find((c) => c.method === "approvals.approve")?.args).toEqual([ORG_ID, "ap-merge", undefined]);
  });

  test("public access, the file, duration and replacement are visible before approval, ids stay in technical details", async () => {
    const state = inbox(asked("ap-merge"));
    const item = state.approvals.find((a) => a.id === "ap-merge");
    if (!item) throw new Error("missing approval");
    Object.assign(item, {
      tool: "request_public_link",
      scope: "drive:write",
      title: "Create a temporary public Drive link",
      connector: null,
      params: {
        file_id: "file-private-id",
        minutes: 90,
        snapshot: { title: "reel.mp4", count: 1, digest: "private-digest", replaces: true },
      },
      why: "Compartilhar o vídeo com o cliente.",
    });
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(6);
    await click(row("ap-merge"));
    expect(read().textContent).toContain("reel.mp4");
    expect(read().textContent).toContain("sem login por 90 min");
    expect(read().textContent).toContain("substitui");
    expect(read().textContent).not.toContain("file-private-id");
    expect(read().textContent).not.toContain("private-digest");
    expect(state.calls.some((c) => c.method === "approvals.approve")).toBe(false);
  });

  test("a move to the Drive's trash says what goes, warns of nothing, takes one click, and names its files", async () => {
    const state = inbox(asked("ap-merge"));
    const merge = state.approvals.find((a) => a.id === "ap-merge");
    if (!merge) throw new Error("no approval");
    Object.assign(merge, {
      tool: "delete_files",
      scope: "drive:write",
      title: "Move 2 files and the folder Rascunhos antigos to the Drive's trash",
      detail: "Rascunho do 3º trimestre, relatorio_final_consolidado_campanha_black_friday_2026_versao_revisada.png",
      connector: null,
      params: {
        artifact_ids: ["0c7d9f4e-1111-4a5b-9c3d-000000000001", "0c7d9f4e-1111-4a5b-9c3d-000000000002"],
        folders: ["Rascunhos antigos"],
      },
      why: "O Walter pediu para limpar os rascunhos antigos.",
    });
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(6);
    await click(row("ap-merge"));
    expect(read().querySelector(".ib-read__title")?.textContent).toBe("Mover 3 itens para a lixeira do Drive");
    // The trash keeps them 30 days: no "can't be undone", and a click approves (no hold).
    expect(read().querySelector(".rqp__warning")).toBeNull();
    expect(read().querySelector(".ap-hold")).toBeNull();
    await click(within(read()).getByRole("button", { name: "Ver detalhes" }));
    // Its files by title, never by id (the technical details keep the call as it was sent).
    expect(read().querySelector(".ap-exact__rows")?.textContent).toBe(
      "FilesRascunho do 3º trimestre, relatorio_final_consolidado_campanha_black_friday_2026_versao_revisada.pngFoldersRascunhos antigos",
    );
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
    const acts = read().querySelector(".rqp__acts") as HTMLElement;
    await click(acts.querySelector('[data-approve="ap-merge"]') as HTMLElement);
    expect(state.calls.find((c) => c.method === "approvals.approve")?.args).toEqual([ORG_ID, "ap-merge", undefined]);
  });

  test("a request that names no place it acts has no line with the service's mark alone under its title", async () => {
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(inbox(asked("ap-deploy", ATLAS_ID))) });
    await settle(6);
    await click(row("ap-deploy"));
    expect(readId()).toBe("ap-deploy");
    expect(read().querySelector(".ap-conn-mark")).toBeNull();
    expect(read().querySelector(".rqp__target")).toBeNull();
  });

  test("J and K walk the requests; Escape in the reason backs out of refusing", async () => {
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(withComment()) });
    await settle(6);
    const key = async (target: Element, k: string) => {
      await act(async () => fireEvent.keyDown(target, { key: k }));
      await settle(4);
    };
    const rows = [...document.querySelectorAll<HTMLElement>(".ib-list .ib-row")];
    const [first, second] = rows.map((r) => (r.dataset.n ?? "").replace(/^n-/, ""));
    if (!first || !second) throw new Error("two requests");
    // From the summary, J opens the first request.
    expect(readId()).toBeNull();
    await key(document.body, "j");
    expect(readId()).toBe(first);
    await key(document.body, "j");
    expect(readId()).toBe(second);
    expect(document.activeElement).toBe(row(second));
    expect(row(second).getAttribute("aria-current")).toBe("true");
    await key(document.body, "k");
    expect(readId()).toBe(first);
    await click(row("ap-merge"));
    await click(within(read()).getByRole("button", { name: "Recusar" }));
    const reason = within(read()).getByLabelText("Por que não?");
    // Escape inside the reason backs out of refusing.
    await key(reason, "Escape");
    expect(within(read()).queryByLabelText("Por que não?")).toBeNull();
    expect(read().querySelector('[data-approve="ap-merge"]')).not.toBeNull();
  });
});
