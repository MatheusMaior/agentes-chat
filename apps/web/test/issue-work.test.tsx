import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type Issue, type Message, type WorkView } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { type ChannelActions, ChannelActionsContext } from "@/components/channel-actions";
import { InPlaceContext } from "@/components/InPlace";
import { IssueTakenLine, IssueWorkCard } from "@/components/IssueWork";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderPage, settle } from "./render";

afterEach(() => cleanup());

describe("asking an agent to implement an issue", () => {
  test("the DM thread's root is a card: who asked, the number, the title, the live status and 'Ver issue'", async () => {
    const api = createFakeApi(seedState());
    const issue = await api.issues.create(ORG_ID, { title: "Login quebra no Safari" });
    await renderPage(
      <IssueWorkCard
        work={{ issueId: issue.id, number: issue.number, title: "Título antigo", agentId: ADA_ID }}
        authorId={null}
      />,
      { api, org: true },
    );
    await settle(3);
    const card = document.querySelector(".iw-card") as HTMLElement;
    expect(card.textContent).toContain("Você pediu a tarefa");
    expect(card.textContent).toContain(`#${issue.number}`);
    // The issue's current title and status, not the copy in the message.
    expect(card.textContent).toContain("Login quebra no Safari");
    expect(card.textContent).toContain("A fazer");
    const open = [...card.querySelectorAll("a")].find((a) => a.textContent?.includes("Ver tarefa"));
    expect(open?.getAttribute("href")).toBe(`/org/${ORG_ID}/issues/${issue.number}`);
    // Nothing internal: no ids, no instructions.
    expect(card.textContent).not.toContain(issue.id);
    expect(card.textContent).not.toContain("comment_issue");
  });

  describe("where the task came from: its line, live until it ends", () => {
    const work = (over: Partial<WorkView> = {}): WorkView => ({
      id: "w1",
      agentId: ADA_ID,
      channelId: "ch-task",
      title: "Corrigir o checkout",
      status: "live",
      state: "working",
      how: "agent",
      anchorMessageId: "start",
      threadId: "talk",
      homeThreadId: "talk",
      runId: "r1",
      requestedByUserId: "u-walter",
      startedAt: new Date(Date.now() - 4_000_000).toISOString(),
      finishedAt: null,
      nextUpdateAt: null,
      lastUpdate: { text: "Achei a causa no cupom.", at: new Date().toISOString(), seq: 1 },
      question: null,
      plan: [],
      issue: { id: "i24", number: 24 },
      resultMessageId: null,
      queuePosition: null,
      pausedUntil: null,
      canceledByUserId: null,
      errorCode: null,
      ...over,
    });

    async function taken(backgroundWork: WorkView | null, task: Partial<Issue> | "gone" = {}) {
      const dm = { channelId: "dm-ada", with: { type: "agent" as const, id: ADA_ID, name: "Ada", handle: "ada" } };
      const api = createFakeApi(seedState({ dms: [dm] }));
      const issue = await api.issues.create(ORG_ID, { title: "Checkout quebra" });
      const get = api.issues.get;
      const conversation = {
        channelId: "ch-task",
        rootId: "talk",
        count: 1,
        lastAt: null,
        participants: [],
        working: false,
      };
      let now = backgroundWork;
      api.issues.get = async (...args) => {
        if (task === "gone") throw new ApiError(404, "not_found", "Issue not found");
        const read = await get(...args);
        return { ...read, status: "in_progress", conversation, backgroundWork: now, ...task };
      };
      const message: Message = {
        id: "m-taken",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: `Took issue #${issue.number}: Checkout quebra`,
        mentionedAgentIds: [],
        agentRunId: null,
        meta: {
          issueTaken: { issueId: issue.id, number: issue.number, title: "Checkout quebra", agentId: ADA_ID },
          bodyCode: "issue_taken",
          bodyParams: { number: issue.number },
        },
        createdAt: new Date().toISOString(),
      };
      const opened: unknown[][] = [];
      const list: string[] = [];
      const actions = {
        letGo: () => list.push("letGo"),
        followAgain: () => list.push("followAgain"),
      } as Partial<ChannelActions> as ChannelActions;
      const { router, services } = await renderPage(
        <ChannelActionsContext.Provider value={actions}>
          <InPlaceContext.Provider value={{ issue: (...args) => opened.push(args) }}>
            <IssueTakenLine message={message} />
          </InPlaceContext.Provider>
        </ChannelActionsContext.Provider>,
        { api, org: true },
      );
      await settle(3);
      const line = document.querySelector(".task-line") as HTMLElement;
      const head = line.querySelector(".task-line__head") as HTMLElement;
      const press = (name: string) => act(async () => fireEvent.click(within(line).getByRole("button", { name })));
      const hears = async (next: WorkView) => {
        now = next;
        await act(async () => services.queryClient.invalidateQueries());
        await settle(3);
      };
      return { line, head, issue, opened, press, router, list, hears };
    }
    /** What the line holds, and whether it is within reach. */
    const inside = (line: HTMLElement) => {
      const body = line.querySelector(".fold__clip") as HTMLElement;
      return { text: body.textContent, reachable: !body.hasAttribute("inert") };
    };
    const buttons = (line: HTMLElement) =>
      within(line.querySelector(".fold") as HTMLElement)
        .getAllByRole("button")
        .map((b) => b.textContent);

    test("closed it is one line: the task, who has it and the work's own state, nothing else in reach", async () => {
      const { line, head, issue } = await taken(work());
      expect(head.textContent).toBe(`#${issue.number} Checkout quebraAdaTrabalhando`);
      expect(head.getAttribute("aria-expanded")).toBe("false");
      expect(inside(line).reachable).toBe(false);
    });

    test("pressed, it opens under itself, and pressed again it closes; a native button, so Enter and Space press it too", async () => {
      const { line, head } = await taken(work());
      expect(head.tagName).toBe("BUTTON");
      expect(head.getAttribute("aria-controls")).toBe(line.querySelector(".fold")?.id as string);
      for (const open of [true, false]) {
        await act(async () => fireEvent.click(head));
        expect(head.getAttribute("aria-expanded")).toBe(String(open));
        expect(inside(line).reachable).toBe(open);
      }
    });

    test("news of the work changes an open line in place: it stays open, and keeps the focus", async () => {
      const { head, line, hears } = await taken(null);
      head.focus();
      await act(async () => fireEvent.click(head));
      for (const [next, state] of [
        [work(), "Trabalhando"],
        [
          work({ state: "waiting_input", question: { text: "Qual cupom?", messageId: "ask" } }),
          "Esperando sua resposta",
        ],
        [work({ status: "done", state: null, finishedAt: new Date().toISOString() }), "Pronto"],
      ] as const) {
        await hears(next);
        expect(head.textContent).toContain(state);
        expect(head.getAttribute("aria-expanded")).toBe("true");
        expect(inside(line).reachable).toBe(true);
        expect(document.activeElement).toBe(head);
      }
    });

    test("only the line itself is announced: what it holds has minutes that move", async () => {
      const { line, head } = await taken(work());
      const status = within(line).getByRole("status");
      expect(status.contains(head)).toBe(true);
      expect(status.querySelector(".fold")).toBeNull();
    });

    test("pressed, the conversation lets go of its end, and follows it again once the line has its size", async () => {
      const { head, list } = await taken(work());
      await act(async () => fireEvent.click(head));
      expect(list).toEqual(["letGo", "followAgain"]);
      await act(async () => fireEvent.click(head));
      expect(list).toEqual(["letGo", "followAgain", "letGo", "followAgain"]);
    });

    test("while it works: how long, its last message, one way into its conversation and Stop", async () => {
      const { line, issue, opened, press } = await taken(work());
      expect(inside(line).text).toContain("Achei a causa no cupom.");
      expect(inside(line).text).toContain("Começou há 1 h");
      expect(buttons(line)).toEqual(["Abrir conversa", "Parar"]);
      await press("Abrir conversa");
      expect(opened).toEqual([[issue.number, { at: undefined }]]);
    });

    test("waiting on me: closed too, its state the one with a colour, and inside, the question itself", async () => {
      const { line, head, issue, opened, press } = await taken(
        work({ state: "waiting_input", question: { text: "Qual cupom?", messageId: "ask" } }),
      );
      expect(head.textContent).toContain("Esperando sua resposta");
      expect(head.querySelector(".ac-chip--waiting")).toBeTruthy();
      expect(head.getAttribute("aria-expanded")).toBe("false");
      expect(inside(line).text).toContain("Qual cupom?");
      expect(inside(line).text).not.toContain("Achei a causa no cupom.");
      expect(buttons(line)).toEqual(["Abrir conversa"]);
      await press("Abrir conversa");
      expect(opened).toEqual([[issue.number, { at: "ask" }]]);
    });

    test("waiting on someone else: said, with no colour", async () => {
      const { head } = await taken(
        work({
          state: "waiting_input",
          question: { text: "Qual cupom?", messageId: "ask", requestedForUserId: "u-joao" },
        }),
      );
      expect(head.textContent).toContain("Esperando uma resposta");
      expect(head.querySelector(".ac-chip--waiting")).toBeNull();
    });

    test("once it ended: how long it took, its last words, and the result where it was posted", async () => {
      const { line, head, issue, opened, press } = await taken(
        work({
          status: "done",
          state: null,
          startedAt: new Date(0).toISOString(),
          finishedAt: new Date(4_200_000).toISOString(),
          resultMessageId: "report",
          result: { messageId: "report", text: "Corrigido: o cupom vazio travava o total." },
        }),
      );
      expect(head.textContent).toContain("Pronto");
      expect(inside(line).text).toContain("Terminou em 1 h 10 min");
      expect(inside(line).text).toContain("Corrigido: o cupom vazio travava o total.");
      expect(inside(line).text).not.toContain("Achei a causa no cupom.");
      expect(buttons(line)).toEqual(["Ver resultado"]);
      await press("Ver resultado");
      expect(opened).toEqual([[issue.number, { at: "report" }]]);
    });

    test("stopped: said on the line, who stopped it inside", async () => {
      const { line, head } = await taken(
        work({
          status: "canceled",
          state: null,
          finishedAt: new Date().toISOString(),
          canceledByUserId: "u-walter",
          lastUpdate: null,
        }),
      );
      expect(head.textContent).toContain("Parado");
      expect(inside(line).text).toContain("Walter");
      expect(buttons(line)).toEqual(["Abrir conversa"]);
    });

    test("work that goes on in another conversation opens there, and its result where it was posted", async () => {
      const elsewhere = { channelId: ENG_ID, threadId: "request", homeThreadId: null };
      const live = await taken(work(elsewhere));
      await live.press("Abrir conversa");
      await settle(2);
      expect(live.router.state.location.pathname).toBe(`/org/${ORG_ID}/threads/request`);
      cleanup();
      const done = await taken(
        work({
          ...elsewhere,
          status: "done",
          state: null,
          finishedAt: new Date().toISOString(),
          resultMessageId: "report",
          result: { messageId: "report", text: "Corrigido." },
        }),
      );
      await done.press("Ver resultado");
      await settle(2);
      expect(done.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
      expect(done.router.state.location.search).toMatchObject({ m: "report" });
      expect([...live.opened, ...done.opened]).toEqual([]);
    });

    test("work in the main timeline: the task's conversation while it goes on, its question and result where they are", async () => {
      const flat = { threadId: null, homeThreadId: null };
      const live = await taken(work(flat));
      await live.press("Abrir conversa");
      expect(live.opened).toEqual([[live.issue.number, { at: undefined }]]);
      cleanup();
      const asks = await taken(
        work({ ...flat, state: "waiting_input", question: { text: "Qual cupom?", messageId: "ask" } }),
      );
      await asks.press("Abrir conversa");
      await settle(2);
      expect(asks.opened).toEqual([]);
      expect(asks.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/ch-task`);
      expect(asks.router.state.location.search).toMatchObject({ m: "ask" });
    });

    test("before its work starts it already shows, with the task's own status", async () => {
      const { line, head, issue, opened, press } = await taken(null);
      expect(head.textContent).toContain("Em andamento");
      expect(buttons(line)).toEqual(["Abrir conversa"]);
      await press("Abrir conversa");
      expect(opened).toEqual([[issue.number, { at: undefined }]]);
    });

    test("before its run is tracked as work: how that run stands, never the task's stage", async () => {
      const run = { agentId: ADA_ID, runId: "r2", since: new Date().toISOString(), steps: [] };
      const says = async (state: "running" | "waiting_approval" | "waiting_input", before: WorkView | null = null) => {
        const { head } = await taken(before, { work: { ...run, state } });
        const said = head.textContent?.split("Ada")[1];
        cleanup();
        return said;
      };
      expect(await says("running")).toBe("Trabalhando");
      expect(await says("waiting_approval")).toBe("Esperando aprovação");
      expect(await says("waiting_input")).toBe("Esperando uma resposta");
      // Back on the task after a work that failed.
      const failed = work({ status: "failed", state: null, finishedAt: new Date().toISOString() });
      expect(await says("running", failed)).toBe("Trabalhando");
      const over = await taken(failed, { work: { ...run, state: "stalled", reason: "failed" } });
      expect(over.head.textContent).toContain("Não terminou");
    });

    test("a task that is gone, or that the reader can't open, says no state", async () => {
      const { head, issue } = await taken(null, "gone");
      expect(head.textContent).toBe(`#${issue.number} Checkout quebraAda`);
    });

    test("in line, it doesn't say it started", async () => {
      const { line, head } = await taken(work({ status: "queued", state: "queued", queuePosition: 2 }));
      expect(head.textContent).toContain("Na fila");
      expect(inside(line).text).not.toContain("Começou");
    });

    test("the face is of the agent whose work it tells of", async () => {
      const { head } = await taken(work({ agentId: ATLAS_ID }));
      expect(head.textContent).toContain("AtlasTrabalhando");
    });

    test("work in the reader's own direct conversation opens there", async () => {
      const { opened, press, router } = await taken(
        work({ channelId: "dm-ada", threadId: null, homeThreadId: null, anchorMessageId: "start" }),
      );
      await press("Abrir conversa");
      await settle(2);
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/dm-ada`);
      expect(router.state.location.search).toMatchObject({ m: "start" });
      expect(opened).toEqual([]);
    });

    test("work in a conversation the reader isn't in: the way in is the task", async () => {
      const hidden = { channelId: "dm-of-others", threadId: null, homeThreadId: null };
      const end = {
        status: "done",
        state: null,
        finishedAt: new Date().toISOString(),
        resultMessageId: "report",
      } as const;
      for (const over of [{}, end]) {
        const { line, issue, opened, press, router } = await taken(work({ ...hidden, ...over }));
        const before = router.state.location.pathname;
        expect(buttons(line)[0]).toBe("Abrir conversa");
        await press("Abrir conversa");
        await settle(2);
        expect(opened).toEqual([[issue.number, { at: undefined }]]);
        expect(router.state.location.pathname).toBe(before);
        cleanup();
      }
    });
  });
});
