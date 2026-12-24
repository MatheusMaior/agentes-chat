import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys } from "@agenteschat/client";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { messageLink } from "@/components/MessageMore";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { layOutRows } from "./fake-layout";
import { renderApp, screen, settle } from "./render";

let restoreFrames = () => {};
afterEach(() => {
  restoreFrames();
  cleanup();
  mock.restore();
});
/** No frame drawn yet: what waits for one runs at `draw()`, which draws the first. */
function holdFrames() {
  const real = globalThis.requestAnimationFrame;
  const waiting: FrameRequestCallback[] = [];
  Object.assign(globalThis, { requestAnimationFrame: (cb: FrameRequestCallback) => waiting.push(cb) });
  restoreFrames = () => Object.assign(globalThis, { requestAnimationFrame: real });
  return () =>
    act(async () => {
      restoreFrames();
      for (const frame of waiting.splice(0)) frame(performance.now());
    });
}

const SECRET_ID = "00000000-0000-4000-8000-0000000000c9";
const DM_ID = "00000000-0000-4000-8000-0000000000d9";
const TARGET = "00000000-0000-4000-8000-0000000000e1";
const REPLY = "00000000-0000-4000-8000-0000000000e2";
const HIDDEN = "00000000-0000-4000-8000-0000000000e3";
const IN_DM = "00000000-0000-4000-8000-0000000000e4";

/** #eng's message and a reply to it, one in a private channel I'm not in, one in my DM with Ada; `body` in #general. */
function withLinks(body: string) {
  const state = seedState();
  state.channels.push({
    id: SECRET_ID,
    name: "diretoria",
    topic: "",
    visibility: "private",
    isMember: false,
    createdAt: new Date().toISOString(),
  });
  state.dms.push({ channelId: DM_ID, with: { type: "agent", id: ADA_ID, name: "Ada", handle: "ada" } });
  const at = Date.now() - 60_000;
  const message = (id: string, channelId: string, text: string, threadId: string | null = null, author = "u-joao") => ({
    id,
    channelId,
    threadId,
    author: { type: "person" as const, id: author },
    body: text,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(at).toISOString(),
  });
  state.messages.push(
    message(TARGET, ENG_ID, "o deploy das 9h quebrou o login"),
    message(REPLY, ENG_ID, "já revertemos", TARGET),
    message(HIDDEN, SECRET_ID, "orçamento do trimestre"),
    message(IN_DM, DM_ID, "os acessos de hoje", null, "u-walter"),
    { ...message("00000000-0000-4000-8000-0000000000e9", GENERAL_ID, body), createdAt: new Date().toISOString() },
  );
  return state;
}

const at = (path: string) => `${window.location.origin}${path}`;

describe("a message link in a message is a pill", () => {
  test("# eng › 💬, named for the reader, opening the message in the app", async () => {
    const link = at(messagePath(ORG_ID, { id: TARGET, channelId: ENG_ID }));
    const { router } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, {
      api: createFakeApi(withLinks(`olha isso ${link}`)),
    });
    await settle(6);
    const pill = screen().getByRole("link", { name: "Mensagem de João em #eng" });
    expect(pill.textContent).toBe("eng");
    expect(pill.getAttribute("target")).toBeNull();
    expect(pill.getAttribute("href")).toBe(`/org/${ORG_ID}/c/${ENG_ID}?m=${TARGET}`);
    expect(document.body.textContent).not.toContain(link);
    await act(async () => fireEvent.click(pill));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(router.state.location.search).toEqual({ m: TARGET });
  });

  test("a pill to a message of the same conversation jumps to it there", async () => {
    const state = withLinks("");
    const earlier = "00000000-0000-4000-8000-0000000000ea";
    state.messages.push({
      id: earlier,
      channelId: GENERAL_ID,
      threadId: null,
      author: { type: "person" as const, id: "u-joao" },
      body: "a pauta de sexta",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(Date.now() - 120_000).toISOString(),
    });
    const last = state.messages.find((m) => m.id === "00000000-0000-4000-8000-0000000000e9");
    if (last) last.body = `vê ${at(messagePath(ORG_ID, { id: earlier, channelId: GENERAL_ID }))}`;
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const row = document.querySelector(`[data-message-id="${earlier}"]`);
    expect(row?.hasAttribute("data-message-focus")).toBe(false);
    await act(async () => fireEvent.click(screen().getByRole("link", { name: "Mensagem de João em #general" })));
    await settle(6);
    expect(document.querySelector(`[data-message-id="${earlier}"]`)?.hasAttribute("data-message-focus")).toBe(true);
  });

  test("a reply's pill says Thread and opens its thread; a DM's names who it's with", async () => {
    const reply = at(messagePath(ORG_ID, { id: REPLY, channelId: ENG_ID, threadId: TARGET }));
    const dm = at(messagePath(ORG_ID, { id: IN_DM, channelId: DM_ID }));
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withLinks(`${reply} e ${dm}`)) });
    await settle(6);
    const inThread = screen().getByRole("link", { name: "Mensagem de João em uma thread de #eng" });
    expect(inThread.textContent).toBe("engThread");
    expect(inThread.getAttribute("href")).toBe(`/org/${ORG_ID}/threads/${TARGET}?m=${REPLY}`);
    const inDm = screen().getByRole("link", { name: "Mensagem de Walter na DM com Ada" });
    expect(inDm.textContent).toBe("@Ada");
  });

  test("one the reader can't see says so, and nothing of where it is", async () => {
    const link = at(messagePath(ORG_ID, { id: HIDDEN, channelId: SECRET_ID }));
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withLinks(`veja ${link}`)) });
    await settle(6);
    const pill = document.querySelector(".message-ref--none");
    expect(pill?.textContent).toBe("Mensagem sem acesso");
    expect(pill?.closest("article")?.textContent).not.toContain("diretoria");
    expect(screen().queryByRole("link", { name: /Mensagem sem acesso/ })).toBeNull();
  });

  test("a file's conversation: the file's title, opening its thread", async () => {
    const link = at(messagePath(ORG_ID, { id: REPLY, channelId: ENG_ID, threadId: TARGET }));
    const api = createFakeApi(withLinks(`aprova aqui ${link}`));
    // As the server names a message in a file's conversation for someone who reads the file.
    api.chat.messageCard = async () => ({
      id: REPLY,
      channelId: ENG_ID,
      threadId: TARGET,
      kind: "file",
      name: "Planilha de metas",
      author: "Ada",
    });
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
    await settle(6);
    const pill = screen().getByRole("link", { name: "Mensagem de Ada na conversa de Planilha de metas" });
    expect(pill.textContent).toBe("Planilha de metas");
    expect(pill.getAttribute("href")).toBe(`/org/${ORG_ID}/threads/${TARGET}?m=${REPLY}`);
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });

  test("another server's link stays a link out: its site's pill, never a message's", async () => {
    const link = `https://elsewhere.example${messagePath(ORG_ID, { id: TARGET, channelId: ENG_ID })}`;
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withLinks(link)) });
    await settle(6);
    const out = document.querySelector(`a[href="${link}"]`);
    expect(out?.getAttribute("target")).toBe("_blank");
    expect(out?.classList.contains("link-pill--site")).toBe(true);
    expect(document.querySelector(".message-ref")).toBeNull();
  });
});

describe("a link to another page of the app", () => {
  const vault = `/org/${ORG_ID}/settings/vault`;
  const words = () => `abra [Configurações › Cofre](${at(vault)}) ou [a doc](https://docs.example.com/vault)`;

  test("opens in this tab, through the app; a link out still opens a new tab", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withLinks(words())) });
    await settle(6);
    const own = screen().getByRole("link", { name: "Configurações › Cofre" });
    expect(own.getAttribute("href")).toBe(vault);
    expect(own.getAttribute("target")).toBeNull();
    const out = screen().getByRole("link", { name: "a doc" });
    expect(out.getAttribute("target")).toBe("_blank");
    const open = spyOn(window, "open");
    await act(async () => fireEvent.click(own));
    await settle(6);
    expect(router.state.location.pathname).toBe(vault);
    expect(open).not.toHaveBeenCalled();
  });

  test("⌘-click or the middle button leaves it to the browser: a new tab, this one stays", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withLinks(words())) });
    await settle(6);
    const own = screen().getByRole("link", { name: "Configurações › Cofre" });
    const meta = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    await act(async () => void own.dispatchEvent(meta));
    const middle = new MouseEvent("click", { bubbles: true, cancelable: true, button: 1 });
    await act(async () => void own.dispatchEvent(middle));
    expect(meta.defaultPrevented).toBe(false);
    expect(middle.defaultPrevented).toBe(false);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
  });

  test("a path of this server the app has no page for stays a link out", async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, {
      api: createFakeApi(withLinks(`[o arquivo](${at("/no-such-page/report.pdf")})`)),
    });
    await settle(6);
    expect(screen().getByRole("link", { name: "o arquivo" }).getAttribute("target")).toBe("_blank");
  });
});

describe("one permalink for every message", () => {
  test("a thread's reply links to its thread; a DM's link opens the DM at the message", async () => {
    expect(messageLink("https://x", ORG_ID, { id: REPLY, channelId: ENG_ID, threadId: TARGET })).toBe(
      `https://x/org/${ORG_ID}/threads/${TARGET}?m=${REPLY}`,
    );
    const { router } = await renderApp(`/org/${ORG_ID}/c/${DM_ID}?m=${IN_DM}`, {
      api: createFakeApi(withLinks("oi")),
    });
    await settle(8);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
    expect(router.state.location.search).toEqual({ m: IN_DM });
  });
});

describe("a link to a message far back", () => {
  /** #general with `n` messages, one a second, oldest first. */
  function longChannel(n: number) {
    const state = seedState();
    const start = Date.now() - 3_600_000 * 24;
    for (let i = 0; i < n; i++)
      state.messages.push({
        id: `far-${i}`,
        channelId: GENERAL_ID,
        threadId: null,
        author: { type: "person" as const, id: "u-joao" },
        body: `Mensagem ${i}`,
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: new Date(start + i * 1000).toISOString(),
      });
    return state;
  }
  const row = (id: string) => document.querySelector(`[data-message-id="${id}"]`);
  const toLatest = () =>
    document.querySelector(".channel__latest-btn[aria-label='Ir para as mensagens mais recentes']") as HTMLElement;
  const shown = () =>
    [...document.querySelectorAll(".channel__messages [data-message-id]")].map((r) =>
      r.getAttribute("data-message-id"),
    );
  /**
   * #general's saved copy as the snapshot restores it (its newest 50 of 300, or `copy` of `n`), read again once the
   * conversation opens: `open` goes to a message, and the latest page and the page around it each wait until released.
   */
  async function fromSavedCopy(n = 300, copy: [number, number] = [250, 300]) {
    const api = createFakeApi(longChannel(n));
    const real = api.chat.messages;
    const around = Promise.withResolvers<void>();
    const latest = Promise.withResolvers<void>();
    api.chat.messages = async (orgId, channelId, options = {}) => {
      const page = !options.threadId && !options.around && !options.before && !options.after;
      if (channelId === GENERAL_ID && options.around) await around.promise;
      if (channelId === GENERAL_ID && page) await latest.promise;
      return real(orgId, channelId, options);
    };
    const { services, router } = await renderApp(`/org/${ORG_ID}/issues`, { api });
    const key = keys.messages(ORG_ID, GENERAL_ID);
    services.queryClient.setQueryData(key, (await real(ORG_ID, GENERAL_ID, {})).slice(...copy));
    await services.queryClient.invalidateQueries({ queryKey: key, refetchType: "none" });
    const open = async (m: string) => {
      await act(() =>
        router.navigate({
          to: "/org/$orgId/c/$channelId",
          params: { orgId: ORG_ID, channelId: GENERAL_ID },
          search: { m },
        }),
      );
      await settle(10);
    };
    return { around, latest, open };
  }

  test("older than every page the list could load: it opens at it, lit, read around it by id", async () => {
    const state = longChannel(6000);
    // Its plate lasts 2.4 s from the first frame that draws it: held, it is there however long the app takes to load.
    const draw = holdFrames();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}?m=far-2`, { api: createFakeApi(state) });
    // Opened far back, the list waits for the page around the message before it lands: a loaded machine takes
    // longer than a fixed number of ticks.
    await waitFor(() => expect(row("far-2")?.hasAttribute("data-message-focus")).toBe(true), { timeout: 4000 });
    await draw();
    expect(state.calls.find((c) => c.method === "chat.messages")?.args[1]).toMatchObject({
      around: "far-2",
      limit: 200,
    });
    // Only the page around it: the latest messages wait below the gap.
    expect(row("far-5999")).toBeNull();
    expect(document.body.textContent).not.toContain("Essa mensagem não está disponível.");
    expect(toLatest().closest(".channel__latest")?.hasAttribute("data-shown")).toBe(true);
  });

  test("scrolling down reads the newer pages until the latest; the round button goes straight back to it", async () => {
    const state = longChannel(400);
    // Its plate lasts 2.4 s from the first frame that draws it: held, it is there however long the app takes to load.
    const draw = holdFrames();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}?m=far-150`, { api: createFakeApi(state) });
    // Opened far back, the list waits for the page around the message before it lands: a loaded machine takes
    // longer than a fixed number of ticks.
    await waitFor(() => expect(row("far-150")?.hasAttribute("data-message-focus")).toBe(true), { timeout: 4000 });
    await draw();
    expect(row("far-249")).not.toBeNull();
    expect(row("far-250")).toBeNull();
    const list = document.querySelector(".channel__messages") as HTMLElement;
    await act(async () => {
      fireEvent.wheel(list, { deltaY: 120 });
      fireEvent.scroll(list);
    });
    await settle(6);
    expect(state.calls.some((c) => c.method === "chat.messages" && (c.args[1] as { after?: string }).after)).toBe(true);
    expect(row("far-299")).not.toBeNull();
    // The page after it meets the latest one: one list again.
    await act(async () => {
      fireEvent.wheel(list, { deltaY: 120 });
      fireEvent.scroll(list);
    });
    await settle(6);
    expect(row("far-399")).not.toBeNull();
    expect(row("far-150")).not.toBeNull();
  });

  test("a page slow to draw keeps its plate: its 2.4 s count from the first frame that draws it", async () => {
    const draw = holdFrames();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}?m=far-150`, { api: createFakeApi(longChannel(400)) });
    await waitFor(() => expect(row("far-150")?.hasAttribute("data-message-focus")).toBe(true), { timeout: 4000 });
    // More than 2.4 s with no frame drawn: a slow machine still busy with the rows that landed and the rest of the app.
    await act(() => new Promise((r) => setTimeout(r, 2600)));
    expect(row("far-150")?.hasAttribute("data-message-focus")).toBe(true);
    await draw();
    expect(row("far-150")?.hasAttribute("data-message-focus")).toBe(true);
    await act(() => new Promise((r) => setTimeout(r, 2600)));
    expect(row("far-150")?.hasAttribute("data-message-focus")).toBe(false);
  }, 15_000);

  test("the round button leaves the page far back for the latest", async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}?m=far-2`, { api: createFakeApi(longChannel(1000)) });
    await settle(10);
    expect(row("far-999")).toBeNull();
    await act(async () => fireEvent.click(toLatest()));
    await settle(6);
    expect(row("far-999")).not.toBeNull();
    expect(row("far-2")).toBeNull();
  });

  test("one that's deleted or not visible says so, without blaming the distance", async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}?m=00000000-0000-4000-8000-0000000000ff`, {
      api: createFakeApi(longChannel(300)),
    });
    await settle(10);
    expect(document.body.textContent).toContain(
      "Essa mensagem não está disponível. Ela pode ter sido apagada ou não estar visível para você.",
    );
    expect(document.body.textContent).not.toContain("para trás");
    expect(row("far-299")).not.toBeNull();
  });

  test("opened from the saved copy of the newest 50, it waits for the message, then shows each message once", async () => {
    const { around, latest, open } = await fromSavedCopy();
    await open("far-230");
    // Not the saved rows from their top, to jump from once the message is in: the skeleton.
    expect(shown()).toEqual([]);
    expect(screen().getByRole("status", { name: "Carregando mensagens" })).toBeTruthy();
    await act(async () => around.resolve());
    // Opened far back, the list waits for the page around the message before it lands: a loaded machine takes
    // longer than a fixed number of ticks.
    await waitFor(() => expect(row("far-230")?.hasAttribute("data-message-focus")).toBe(true), { timeout: 4000 });
    // The server's latest page lands last, starting 50 before the saved copy.
    await act(async () => latest.resolve());
    await settle(10);
    expect(shown()).toContain("far-230");
    expect(shown().filter((id) => id === "far-210")).toHaveLength(1);
    expect(shown().length).toBe(new Set(shown()).size);
  });

  test("the latest page brings it first: the page around it lands above it, and it stays where it stood", async () => {
    const { around, latest, open } = await fromSavedCopy();
    // The list stays at its very top, where Chromium doesn't anchor (and Safari never does).
    const ownLayout = layOutRows();
    try {
      await open("far-230");
      // The server's latest page lands first, and brings it: lit, 30 messages above it.
      await act(async () => latest.resolve());
      // Opened far back, the list waits for the page around the message before it lands: a loaded machine takes
      // longer than a fixed number of ticks.
      await waitFor(() => expect(row("far-230")?.hasAttribute("data-message-focus")).toBe(true), { timeout: 4000 });
      expect(row("far-199")).toBeNull();
      const stood = row("far-230")?.getBoundingClientRect().top;
      // The page around it, asked from the saved copy, lands last: 70 messages above it.
      await act(async () => around.resolve());
      await settle(10);
      expect(row("far-199")).not.toBeNull();
      expect(row("far-230")?.getBoundingClientRect().top).toBe(stood as number);
    } finally {
      ownLayout();
    }
  });

  test("an old saved copy that holds it: it lands at once and stays when the server's page starts after the copy", async () => {
    const draw = holdFrames();
    // Saved when #general had 250 messages: 150 came since, and the server's latest page is 300..399.
    const { latest, open } = await fromSavedCopy(400, [200, 250]);
    await open("far-230");
    expect(row("far-230")?.hasAttribute("data-message-focus")).toBe(true);
    await act(async () => latest.resolve());
    // The copy's rows stay, as the page around it, apart from the server's page.
    await waitFor(() => expect(toLatest().closest(".channel__latest")?.hasAttribute("data-shown")).toBe(true), {
      timeout: 4000,
    });
    expect(row("far-230")?.hasAttribute("data-message-focus")).toBe(true);
    expect(row("far-300")).toBeNull();
    await draw();
  });

  // Just before the copy, the page around the message meets the copy and stays apart from the server's page (80..279);
  // just after the copy, it reaches past the copy's end and joins the server's page (160..399).
  for (const [m, first, rows] of [
    ["far-180", "around", ["far-80", "far-279"]],
    ["far-180", "latest", ["far-80", "far-279"]],
    ["far-260", "around", ["far-160", "far-399"]],
    ["far-260", "latest", ["far-160", "far-399"]],
  ] as const)
    test(`an old saved copy, ${m} beside it and the ${first} page first: it lands, no message missing around it`, async () => {
      const draw = holdFrames();
      const reads = await fromSavedCopy(400, [200, 250]);
      await reads.open(m);
      await act(async () => reads[first].resolve());
      await settle(10);
      await act(async () => reads[first === "around" ? "latest" : "around"].resolve());
      await waitFor(() => expect([shown()[0], shown().at(-1)]).toEqual([...rows]), { timeout: 4000 });
      expect(row(m)?.hasAttribute("data-message-focus")).toBe(true);
      expect(document.body.textContent).not.toContain("Essa mensagem não está disponível.");
      const at = shown().map((id) => Number(id?.slice("far-".length)));
      expect(at).toEqual(at.map((_, i) => (at[0] ?? 0) + i));
      await draw();
    });
});

describe("an agent's DM opened at a message", () => {
  test("a new agent's checklist read after the conversation: it lands, lit and in view, once the rows show", async () => {
    const draw = holdFrames();
    const state = withLinks("");
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.setup = { role: null, done: [] };
    const api = createFakeApi(state);
    // The checklist's data comes after the DM's page: the rows wait for it, with the intro.
    const checklist = Promise.withResolvers<void>();
    const detail = api.agents.detail;
    api.agents.detail = async (...args) => {
      await checklist.promise;
      return detail(...args);
    };
    let page = false;
    const messages = api.chat.messages;
    api.chat.messages = async (orgId, channelId, options = {}) => {
      const read = await messages(orgId, channelId, options);
      if (channelId === DM_ID) page = true;
      return read;
    };
    const centered: string[] = [];
    spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
      centered.push(this.dataset.messageId ?? "");
    });
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}?m=${IN_DM}`, { api });
    await waitFor(() => expect(page).toBe(true), { timeout: 4000 });
    await settle(10);
    expect(document.querySelector(`[data-message-id="${IN_DM}"]`)).toBeNull();
    await act(async () => checklist.resolve());
    await waitFor(
      () =>
        expect(document.querySelector(`[data-message-id="${IN_DM}"]`)?.hasAttribute("data-message-focus")).toBe(true),
      { timeout: 4000 },
    );
    expect(centered).toContain(IN_DM);
    await draw();
  });
});

describe("a DM opened with an unread reply under a root it never draws", () => {
  const ROOT = "00000000-0000-4000-8000-0000000000f1";
  const ANSWER = "00000000-0000-4000-8000-0000000000f2";
  const missing = "Essa mensagem não está disponível. Ela pode ter sido apagada ou não estar visível para você.";

  // An agent's check-in (a notice only it reads) roots the thread its answer goes to: the landing on that root finds
  // nothing to show, and the person, who pressed nothing, hears nothing of it.
  test("no toast says a message is gone", async () => {
    const state = withLinks("");
    const dm = state.dms.find((d) => d.channelId === DM_ID);
    const read = Date.now() - 30_000;
    if (dm) Object.assign(dm, { unread: 1, lastReadAt: new Date(read).toISOString() });
    const agent = { type: "agent" as const, id: ADA_ID };
    state.messages.push(
      {
        id: ROOT,
        channelId: DM_ID,
        threadId: null,
        author: agent,
        body: "check-in da tarefa",
        mentionedAgentIds: [],
        agentRunId: null,
        meta: { notice: { kind: "work_check_in", text: "check-in da tarefa" } },
        createdAt: new Date(read - 10_000).toISOString(),
      },
      {
        id: ANSWER,
        channelId: DM_ID,
        threadId: ROOT,
        author: agent,
        body: "segue o andamento",
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: new Date(read + 10_000).toISOString(),
      },
    );
    // Read rows after the root, more than the page read around it and the latest page together: a gap between them.
    const after = Array.from({ length: 300 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      channelId: DM_ID,
      threadId: null,
      author: agent,
      body: `andamento ${i}`,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(read - 5_000 + i).toISOString(),
    }));
    state.messages.push(...after);
    const api = createFakeApi(state);
    let asked = false;
    api.threads.inChannel = async (orgId, channelId) => {
      if (channelId !== DM_ID) return { threads: [], nextCursor: null };
      asked = true;
      return { threads: [await api.threads.get(orgId, ROOT)], nextCursor: null };
    };
    let around = false;
    const messages = api.chat.messages;
    api.chat.messages = async (orgId, channelId, options = {}) => {
      if (options.around === ROOT) around = true;
      return messages(orgId, channelId, options);
    };
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await waitFor(() => expect(asked).toBe(true), { timeout: 4000 });
    await settle(10);
    // The root is older than the latest page: no page is read around it, and the conversation stays at its end.
    expect(around).toBe(false);
    expect(document.querySelector(`[data-message-id="${after.at(-1)?.id}"]`)).not.toBeNull();
    expect(document.body.textContent).not.toContain(missing);
  });
});

describe("a message of the conversation asked for inside one of its threads", () => {
  const OUTSIDE = "00000000-0000-4000-8000-0000000000e5";
  const GONE = "00000000-0000-4000-8000-0000000000ef";
  const missing = "Essa mensagem não está disponível. Ela pode ter sido apagada ou não estar visível para você.";
  /** #eng's thread, and a long work's report at #eng's top level, outside it. */
  function withReport() {
    const state = withLinks("oi");
    state.messages.push({
      id: OUTSIDE,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person" as const, id: "u-joao" },
      body: "o relatório da migração",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date().toISOString(),
    });
    return state;
  }

  // A thread's link opens its conversation with the thread in the panel beside it (`?tm=` the panel's message).
  test("it opens in the conversation, at it, never a toast saying it's gone", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/threads/${TARGET}?m=${OUTSIDE}`, {
      api: createFakeApi(withReport()),
    });
    await waitFor(() => expect(router.state.location.search).toEqual({ m: OUTSIDE }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    await waitFor(() =>
      expect(document.querySelector(`[data-message-id="${OUTSIDE}"]`)?.hasAttribute("data-message-focus")).toBe(true),
    );
    await settle(6);
    // The root the conversation opened at is lit no more: one plate, on the report.
    expect(
      [...document.querySelectorAll("[data-message-focus]")].map((e) => e.getAttribute("data-message-id")),
    ).toEqual([OUTSIDE]);
    expect(screen().queryByRole("complementary", { name: "Thread" })).toBeNull();
    expect(document.body.textContent).not.toContain(missing);
  });

  test("one that is nowhere still says so, and the thread stays open", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/threads/${TARGET}?m=${GONE}`, {
      api: createFakeApi(withReport()),
    });
    await waitFor(() => expect(document.body.textContent).toContain(missing));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(router.state.location.search).toMatchObject({ thread: TARGET });
    screen().getByRole("complementary", { name: "Thread" });
  });
});
