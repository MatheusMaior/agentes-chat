import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CodeSession } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import type { TFunction } from "i18next";
import { STACKED } from "@/components/code/layout";
import { codeSession, withCodeSessions } from "./code-session-fixture";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * A code session's page (ADR 0215 §15, §17): the line under a conversation's composer while another conversation or a
 * task changes the worktree's files, and the header's menu that closes the session.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const ROOT = "m-code-root-1";
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** The session's page, its main conversation a thread in #eng. */
async function sessionPage(over: Partial<CodeSession> = {}) {
  const state = seedState();
  state.messages.push({
    id: ROOT,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "Review the sign-in",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: ago(30),
  });
  const api = createFakeApi(state);
  const session = codeSession({ channelId: ENG_ID, rootId: ROOT, ...over });
  withCodeSessions(api, [session]);
  const closed: unknown[][] = [];
  api.code.close = async (...args) => {
    closed.push(args);
  };
  const page = await renderApp(`/org/${ORG_ID}/code/${session.id}`, { api });
  await settle(10);
  return { ...page, session, closed, t: page.services.i18n.t };
}

/** Opens the header's menu ("More") and gives its entries. */
async function headerMenu(t: TFunction) {
  // The header's own (the tab row has a "More" of its own).
  const head = document.querySelector<HTMLElement>(".code-head");
  if (!head) throw new Error("no session header");
  const trigger = within(head).getByRole("button", { name: t("codeSessions.view.more") });
  trigger.focus();
  await act(async () => void fireEvent.keyDown(trigger, { key: "Enter" }));
  await settle(6);
  return within(screen().getByRole("menu"));
}

const writing = (n: number): NonNullable<CodeSession["writer"]> => ({
  kind: "conversation",
  n,
  threadId: `m-thread-${n}`,
  waits: null,
  runId: `run-${n}`,
});

describe("the line under a conversation's composer", () => {
  test("while another conversation changes the files, it says which and that this one only reads", async () => {
    const { container, t } = await sessionPage({
      writer: writing(2),
      conversations: [
        { rootId: ROOT, n: 1, createdBy: null, createdAt: "2026-12-01T09:00:00Z", work: "idle" },
        {
          rootId: "m-thread-2",
          n: 2,
          createdBy: null,
          createdAt: "2026-12-01T10:00:00Z",
          work: "working",
          title: "Tests",
        },
      ],
    });
    // By its name, as its tab says it.
    expect(container.textContent).toContain(t("codeSessions.writer.other", { name: "Tests", agent: "Ada" }));
  });

  test("while a task changes the files, it names the task", async () => {
    const { container, t } = await sessionPage({
      writer: { kind: "task", n: 1, threadId: "m-task-1", taskId: "task-1", title: "Update the docs", queued: false },
    });
    expect(container.textContent).toContain(t("codeSessions.writer.task", { title: "Update the docs", agent: "Ada" }));
  });

  test("the conversation that writes keeps its status line, with no note", async () => {
    const { container, t } = await sessionPage({ writer: writing(1) });
    const said = container.textContent ?? "";
    expect(said).not.toContain(t("codeSessions.writer.main", { agent: "Ada" }));
    expect(said).not.toContain(t("codeSessions.writer.other", { n: 1, agent: "Ada" }));
    expect(container.querySelector(".code-status")).not.toBeNull();
  });
});

describe("closing the session", () => {
  test("Close says the uncommitted changes go with the worktree, closes it and goes back to the list", async () => {
    const { router, session, closed, t } = await sessionPage();
    const menu = await headerMenu(t);
    const close = menu.getByRole("menuitem", { name: new RegExp(t("codeSessions.view.close")) });
    expect(close.textContent).toContain(t("codeSessions.view.closeHint"));
    expect(close.textContent).not.toContain(t("codeSessions.view.closeHintKeeps"));
    // No pull request, no "Open PR".
    expect(menu.getAllByRole("menuitem")).toHaveLength(1);
    await act(async () => void fireEvent.click(close));
    await settle(8);
    expect(closed).toEqual([[ORG_ID, session.id]]);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/code`);
  });

  test("where the computer keeps what wasn't committed, the hint says so", async () => {
    const { t } = await sessionPage({ savesOnClose: true });
    const menu = await headerMenu(t);
    const close = menu.getByRole("menuitem", { name: new RegExp(t("codeSessions.view.close")) });
    expect(close.textContent).toContain(t("codeSessions.view.closeHintKeeps"));
  });

  test("with a pull request, the menu opens it first", async () => {
    const { t } = await sessionPage({ pr: { number: 42, url: "https://example.test/pr/42" } });
    const menu = await headerMenu(t);
    const items = menu.getAllByRole("menuitem").map((i) => i.textContent ?? "");
    expect(items).toHaveLength(2);
    expect(items[0]).toContain(t("codeSessions.view.openPr", { number: 42 }));
  });
});

describe("a worktree that couldn't be made", () => {
  test("the banner says so once, and no pane says it is still being prepared", async () => {
    const { t } = await sessionPage({
      work: "failed",
      worktree: { state: "failed", error: "The repository could not be cloned.", errorCode: "github_access" },
    });
    const overview = document.querySelector<HTMLElement>(".code-ov");
    if (!overview) throw new Error("no overview");
    expect(within(overview).queryByText(t("codeSessions.panel.notReady"))).toBeNull();
    expect(within(document.body).getAllByText(t("codeSessions.view.failed"))).toHaveLength(1);
  });
});

describe("in a narrow window", () => {
  test("the overview is a tab: it takes the conversation's place, and the conversation comes back", async () => {
    const real = window.matchMedia.bind(window);
    const media = spyOn(window, "matchMedia").mockImplementation((query: string) =>
      query === STACKED ? ({ ...real(query), matches: true } as MediaQueryList) : real(query),
    );
    try {
      const { t } = await sessionPage();
      const panes = document.querySelector(".code-panes");
      const tab = screen().getByRole("tab", { name: t("codeSessions.overview.title") });
      expect(tab.getAttribute("aria-selected")).toBe("false");
      expect(panes?.hasAttribute("data-overview")).toBe(false);
      await act(async () => void fireEvent.click(tab));
      expect(tab.getAttribute("aria-selected")).toBe("true");
      expect(panes?.hasAttribute("data-overview")).toBe(true);
      expect(document.querySelector<HTMLElement>(".code-tabview")?.hidden).toBe(true);
      const [talk] = screen().getAllByRole("tab");
      if (!talk) throw new Error("no conversation tab");
      await act(async () => void fireEvent.click(talk));
      expect(panes?.hasAttribute("data-overview")).toBe(false);
      expect(document.querySelector<HTMLElement>(".code-tabview")?.hidden).toBe(false);
    } finally {
      media.mockRestore();
    }
  });

  test("a wide window has no tab for it: it stands beside the conversation", async () => {
    const { t } = await sessionPage();
    expect(screen().queryByRole("tab", { name: t("codeSessions.overview.title") })).toBeNull();
  });
});
