import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, talkWords as sentence, settle, talkState } from "./render";

afterEach(() => cleanup());

const open = async (state = seedState(), api = createFakeApi(state)) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  return { ...r, socket, state };
};
/** The reply moved under João's post and that thread opened beside the channel. */
const openInThread = async (state: ReturnType<typeof seedState>) => {
  const reply = state.messages.at(-1) as (typeof state.messages)[number];
  reply.threadId = "m-1";
  const api = createFakeApi(state);
  await state.openThread?.(ORG_ID, "m-1", reply.createdAt);
  const r = await open(state, api);
  const channel = screen().getByRole("region", { name: /Mensagens/ });
  await act(async () => fireEvent.click(within(channel).getByRole("button", { name: /1 resposta/ })));
  await settle(6);
  return { ...r, thread: screen().getByRole("complementary", { name: "Thread" }) };
};
const push = (socket: { push: (f: unknown) => void }, event: Record<string, unknown>, channelId = ENG_ID) =>
  act(async () => socket.push({ type: "event", channelId, event: { channelId, ...event } }));
const rowWith = (text: string) =>
  screen()
    .getAllByRole("article")
    .find((a) => a.textContent?.includes(text)) as HTMLElement;
const typingBar = () => document.querySelector(".ac-typing") as HTMLElement;
const bar = () => typingBar().querySelector(".ac-typing__text")?.textContent ?? "";

const QUESTION = "Como subo um fix em staging hoje?";
const ANSWER = "**Staging** sobe sozinho quando o PR entra.\n\nHoje use a fila reserva.";

function withReply(meta: Record<string, unknown>, body = "Já subi o fix em staging.") {
  const state = seedState();
  state.messages.push({
    id: "msg-reply",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body,
    mentionedAgentIds: [],
    agentRunId: "r-reply",
    meta,
    createdAt: new Date().toISOString(),
  });
  return state;
}

/** The talk line right before the reply carrying `text`. */
const pairOf = (text: string) => {
  const before = rowWith(text).previousElementSibling as HTMLElement | null;
  return before?.classList.contains("talk-line") ? before : null;
};
const pairButton = (pair: HTMLElement | null) => pair?.querySelector("button") as HTMLElement;
/** The two agents' conversation, opened over the conversation in the kit's dialog. */
const consultDialog = () => document.querySelector(".ac-dialog.consult-dialog") as HTMLElement | null;

describe("a reply's `meta.consulted`: the talk line before it", () => {
  test("a thread reply's own questions wait for its run even before the list has them", async () => {
    const { socket, thread } = await openInThread(
      withReply({
        consulted: [{ agentId: ATLAS_ID, status: "answered", question: QUESTION, answer: ANSWER }],
      }),
    );
    const run = { threadId: "m-1", runId: "r-reply", agentId: ADA_ID };
    expect(thread.querySelector(".talk-line")).not.toBeNull();
    await push(socket, { type: "agent.thinking", ...run });
    await settle();
    expect(thread.querySelector(".talk-line")).toBeNull();
    await push(socket, { type: "agent.idle", ...run });
    await settle();
    expect(thread.querySelector(".talk-line")).not.toBeNull();
  });

  test("in a channel: the two faces and 'Ada ⇄ Atlas', no subject, preview or time; a click opens the dialog", async () => {
    await open(
      withReply({
        consulted: [
          { agentId: ATLAS_ID, consultationId: "k1", status: "answered", question: QUESTION, answer: ANSWER },
        ],
      }),
    );
    const pair = pairOf("Já subi o fix") as HTMLElement;
    expect(pair).not.toBeNull();
    expect(sentence(pair)).toBe("Ada ⇄ Atlas");
    expect(pair.querySelectorAll(".ac-who .ac-avatar")).toHaveLength(2);
    // Who asked whom, nothing else: no subject, no answer, no time, no state once answered.
    expect(pair.textContent).not.toContain("Staging");
    expect(pair.textContent).not.toContain(QUESTION);
    expect(talkState(pair)).toBeNull();
    const button = pairButton(pair);
    expect(button.getAttribute("aria-expanded")).toBeNull();
    expect(button.getAttribute("aria-pressed")).toBe("false");
    await act(async () => fireEvent.click(button));
    await settle(3);
    expect(pair.querySelector(".consult-pair__detail")).toBeNull();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(consultDialog()?.getAttribute("role")).toBe("dialog");
  });

  test("in a thread too: a click opens the same dialog over it, and the thread stays open under it", async () => {
    const { thread } = await openInThread(
      withReply({
        consulted: [
          { agentId: ATLAS_ID, consultationId: "k1", status: "answered", question: QUESTION, answer: ANSWER },
        ],
      }),
    );
    const pair = thread.querySelector(".talk-line") as HTMLElement;
    const button = pairButton(pair);
    expect(button.getAttribute("aria-expanded")).toBeNull();
    await act(async () => fireEvent.click(button));
    await settle(3);
    expect(pair.querySelector(".consult-pair__detail")).toBeNull();
    expect(consultDialog()?.getAttribute("role")).toBe("dialog");
    expect(thread.isConnected).toBe(true);
    await act(async () => fireEvent.keyDown(consultDialog() as HTMLElement, { key: "Escape" }));
    await settle(2);
    expect(consultDialog()).toBeNull();
    expect(thread.isConnected).toBe(true);
  });

  test("an old reply's question with no id: the row opens in place to the question, the answer and who saw it", async () => {
    await open(
      withReply({ consulted: [{ agentId: ATLAS_ID, status: "answered", question: QUESTION, answer: ANSWER }] }),
    );
    const pair = pairOf("Já subi o fix") as HTMLElement;
    expect(pair).not.toBeNull();
    expect(pair.textContent).not.toContain("Staging");
    const button = pairButton(pair);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await act(async () => fireEvent.click(button));
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const body = pair.querySelector(".consult-pair__detail") as HTMLElement;
    expect(body.textContent).toContain("Ada perguntou");
    expect(body.textContent).toContain(QUESTION);
    expect(body.textContent).toContain("Resposta do Atlas");
    expect(body.querySelector("strong")?.textContent).toBe("Staging");
    expect(body.querySelector(".ac-consult__foot")?.textContent).toBe("Conversa só entre Ada e Atlas");
    await act(async () => fireEvent.click(button));
    expect(pair.querySelector(".consult-pair__detail")).toBeNull();
  });

  test("expired: 'não respondeu' in red; opened, the question and why", async () => {
    await open(
      withReply(
        {
          consulted: [{ agentId: ATLAS_ID, status: "expired", question: QUESTION, answer: null }],
        },
        "O Atlas não respondeu. Quer que eu suba do jeito de sempre?",
      ),
    );
    const pair = pairOf("do jeito de sempre") as HTMLElement;
    expect(talkState(pair)).toEqual({ tone: "failed", words: "não respondeu" });
    await act(async () => fireEvent.click(pairButton(pair)));
    const body = pair.querySelector(".consult-pair__detail") as HTMLElement;
    expect(body.textContent).toContain(QUESTION);
    expect(body.textContent).toContain("O Atlas não respondeu a tempo");
  });

  test("an old reply's question with no id of its own: no conversation to open, it opens in place", async () => {
    await open(
      withReply({ consulted: [{ agentId: ATLAS_ID, status: "answered", question: QUESTION, answer: ANSWER }] }),
    );
    const pair = pairOf("Já subi o fix") as HTMLElement;
    const button = pairButton(pair);
    expect(button.getAttribute("aria-pressed")).toBeNull();
    await act(async () => fireEvent.click(button));
    expect(consultDialog()).toBeNull();
    expect(pair.querySelector(".consult-pair__detail")?.textContent).toContain(QUESTION);
  });

  test("people never read the relay line the server opens a mention to an agent with", async () => {
    const relayed = `[@ada mentioned you in #engenharia, where you aren't a member, so it reaches you here]\n\n${QUESTION}`;
    await open(
      withReply({
        consulted: [
          {
            agentId: ATLAS_ID,
            kind: "note",
            status: "answered",
            question: relayed,
            answer: ANSWER,
          },
        ],
      }),
    );
    const pair = pairOf("Já subi o fix") as HTMLElement;
    await act(async () => fireEvent.click(pairButton(pair)));
    const body = pair.querySelector(".consult-pair__detail") as HTMLElement;
    expect(body.textContent).toContain(QUESTION);
    expect(body.textContent).not.toContain("mentioned you");
  });

  test("two questions to one agent, one failed: each its own line, with its own state", async () => {
    await open(
      withReply({
        consulted: [
          { agentId: ATLAS_ID, consultationId: "k3", status: "failed", question: QUESTION, answer: null },
          {
            agentId: ATLAS_ID,
            consultationId: "k4",
            status: "answered",
            question: "E o banco?",
            answer: "Em manutenção.",
          },
        ],
      }),
    );
    const lines = [...document.querySelectorAll(".talk-line")] as HTMLElement[];
    expect(lines.map((l) => talkState(l)?.words ?? null)).toEqual(["não respondeu", null]);
    for (const line of lines) expect(line.textContent).not.toContain("Em manutenção");
  });
});

describe("what came of work handed off (a `consult_reply` notice with `kind` `note`)", () => {
  /** Ada's conversation got what Atlas did with the work she handed it. */
  const withResult = (status: string, answer: string | null) => {
    const state = seedState();
    state.messages.push({
      id: "msg-result",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: answer ?? "",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: {
        notice: {
          kind: "consult_reply",
          text: answer ?? "",
          from: "@atlas",
          refs: {
            kind: "note",
            consultationId: "k9",
            runId: "r-handed",
            askerAgentId: ADA_ID,
            agentId: ATLAS_ID,
            status,
            question: "Passa a pasta ao Diogo e confirma que ele abre.",
            ...(answer ? { answer } : {}),
          },
        },
      },
      createdAt: new Date().toISOString(),
    });
    return state;
  };

  test("its row in a thread says nothing of the result, and opens the two agents' conversation in the dialog", async () => {
    const { thread } = await openInThread(withResult("answered", "Passei a pasta; o Diogo abriu."));
    const pair = thread.querySelector(".talk-line") as HTMLElement;
    expect(pair.textContent).not.toContain("Passei a pasta");
    await act(async () => fireEvent.click(pairButton(pair)));
    await settle(3);
    expect(pair.querySelector(".consult-pair__detail")).toBeNull();
    expect(consultDialog()?.getAttribute("role")).toBe("dialog");
  });

  test("opened from the answer's notice, the dialog names both agents even before the conversation is there", async () => {
    await open(withResult("answered", "Passei a pasta; o Diogo abriu."));
    await act(async () => fireEvent.click(pairButton(document.querySelector(".talk-line"))));
    await settle(3);
    const title = consultDialog()?.querySelector(".consult-title")?.textContent ?? "";
    expect(title).toContain("Ada");
    expect(title).toContain("Atlas");
  });

  test("one that couldn't be finished says so", async () => {
    await open(withResult("failed", null));
    expect(talkState(document.querySelector(".talk-line__arrows--failed")?.closest(".talk-line"))).toEqual({
      tone: "failed",
      words: "não terminou",
    });
  });
});

describe("an agent that joined on its own (meta.joined)", () => {
  test("a faint 'entrou na conversa' next to the time, with a tip that says why", async () => {
    await open(withReply({ joined: true }, "Só um ponto: o vídeo fica pronto no dia 26."));
    const row = rowWith("o vídeo fica pronto");
    const note = row.querySelector(".ac-msg__note") as HTMLElement;
    expect(note.getAttribute("tabindex")).toBe("0");
    expect(note.textContent).toContain("entrou na conversa");
    expect(document.getElementById(note.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Ninguém chamou a Ada. Ela entrou para ajudar.",
    );
    // The glass tip that shows it to the eye opens over the page, as the time's details do.
    await act(async () => fireEvent.pointerEnter(note, { pointerType: "mouse" }));
    await act(() => new Promise((r) => setTimeout(r, 10)));
    const tip = document.querySelector(".ac-tip.ac-msg__note-tip");
    expect(tip?.textContent).toBe("Ninguém chamou a Ada. Ela entrou para ajudar.");
    expect(tip?.parentElement).toBe(document.body);
    // Others' replies don't say it.
    expect(rowWith("Achei a causa")?.querySelector(".ac-msg__note") ?? null).toBeNull();
  });
});

describe("the working line while an agent asks another", () => {
  test("'Ada está perguntando para Atlas…' with both bodies and a clock → 'Atlas respondeu. Ada está escrevendo…' → the reply", async () => {
    const { socket } = await open();
    const run = { threadId: null, runId: "r-ask", agentId: ADA_ID };
    await push(socket, { type: "agent.thinking", ...run });
    await settle();
    expect(bar()).toBe("Ada pensando…");
    await push(socket, { type: "agent.tool", ...run, tool: "ask_agent" });
    await push(socket, { type: "agent.consulting", ...run, consultedAgentId: ATLAS_ID });
    // The asking run pauses while it waits.
    await push(socket, { type: "agent.idle", ...run });
    await push(socket, { type: "run.finished", ...run, status: "waiting_input" });
    await settle();
    expect(bar()).toBe("Ada está perguntando para Atlas…");
    expect(typingBar().querySelectorAll(".ac-typing__text b")).toHaveLength(2);
    // The one asked does the work: its face leads the row in its aura, thinking; no face twice on the line.
    const worker = document.querySelector(".working-tail__face .ac-avatar--agent > .ac-aura")?.parentElement;
    expect(worker?.classList.contains("ac-avatar--thinking")).toBe(true);
    expect(document.querySelectorAll(".working-tail .ac-avatar")).toHaveLength(1);
    const clock = typingBar().querySelector(".ac-typing__clock") as HTMLElement;
    expect(clock.className).toContain("ac-num");
    expect(clock.textContent).toMatch(/^\d+:\d\d$/);
    // Right after the words, as a hand-off's time is ("… · 0:41"), never alone at the line's far end.
    expect(clock.previousElementSibling?.classList.contains("ac-typing__text")).toBe(true);
    expect(clock.classList.contains("ac-typing__elapsed")).toBe(true);
    // Both faces open the pill: no pixel orbit beside them.
    expect(typingBar().querySelector(".ac-pixspin")).toBeNull();
    await push(socket, { type: "agent.consulted", ...run, consultedAgentId: ATLAS_ID, status: "answered" });
    await push(socket, { type: "agent.thinking", ...run });
    await settle();
    expect(bar()).toBe("Atlas respondeu. Ada está escrevendo…");
    expect(typingBar().querySelector(".ac-typing__clock")).toBeNull();
    await push(socket, { type: "agent.typing", ...run });
    await settle();
    // Writing now: the question is over; the card stays on while she works, her words waiting for her reply.
    expect(bar()).toBe("Ada escrevendo…");
    expect(typingBar().querySelector(".ac-typing__to")).toBeNull();
  });

  test("several agents: one line, their faces one group, 'Ada e Atlas estão trabalhando…'; it shrinks as each one finishes", async () => {
    const { socket } = await open();
    await push(socket, { type: "agent.thinking", threadId: null, runId: "r-a", agentId: ADA_ID });
    await push(socket, { type: "agent.thinking", threadId: null, runId: "r-b", agentId: ATLAS_ID });
    await settle();
    expect(bar()).toBe("Ada e Atlas estão trabalhando…");
    // Both stand in one stack in the faces' column, each in its aura and its tile, the first one first.
    const faces = () => [...document.querySelectorAll(".working-tail__face .ac-avatar-stack > .ac-avatar")];
    const first = faces()[0];
    expect(faces()).toHaveLength(2);
    for (const face of faces()) {
      expect(face.querySelector(":scope > .ac-aura")).not.toBeNull();
      expect(face.classList.contains("ac-avatar--framed")).toBe(true);
    }
    expect(typingBar().querySelector(".ac-avatar")).toBeNull();
    await push(socket, { type: "agent.idle", threadId: null, runId: "r-b", agentId: ATLAS_ID });
    await settle();
    expect(bar()).toBe("Ada pensando…");
    // Alone, its face is the same one, never drawn anew.
    expect(faces()).toEqual([first as Element]);
    await act(() => new Promise((r) => setTimeout(r, 2100)));
    expect(faces()).toEqual([first as Element]);
  });
});
