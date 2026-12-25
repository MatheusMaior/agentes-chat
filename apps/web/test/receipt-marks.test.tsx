import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys, type Message, steerStore } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { useEffect } from "react";
import { MessageReceipts } from "@/components/MessageReceipts";
import { useLiveStore } from "@/realtime/context";
import { ADA_ID, ATLAS_ID, comfortable, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, renderPage, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  steerStore.reset();
});

const DM_ID = "00000000-0000-4000-8000-0000000000d1";
/** A person's message, `minutes` before now. */
const said = (id: string, body: string, minutes: number, over: Partial<Message> = {}) =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
    ...over,
  }) as Message;
const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;
/** What a row lays out in its text's column: everything but what only screen readers get. */
const parts = (id: string) =>
  [...(row(id).querySelector(".ac-msg__body")?.children ?? [])]
    .filter((part) => !part.classList.contains("ac-visually-hidden"))
    .map((part) => part.className);

describe("a receipt never changes a message's height", () => {
  test("sent into a task at work: the mark where the check goes, the same parts as a message without it", async () => {
    const state = comfortable(seedState());
    const answering = {
      seenBy: [ADA_ID],
      pickedBy: [],
      handled: [{ agentId: ADA_ID, runId: "r1", status: "running" as const }],
    };
    state.messages = [
      said("s1", "Corrige o login.", 30, { receipts: answering }),
      said("j1", "Pode deixar.", 29.8, { author: { type: "person", id: "u-joao" } }),
      said("s2", "Olha também o refresh.", 29.5, { receipts: answering }),
      said("j2", "Bom dia.", 21, { author: { type: "person", id: "u-joao" } }),
      said("p1", "Bom dia.", 20),
      said("j3", "Sobre o quê?", 19.8, { author: { type: "person", id: "u-joao" } }),
      said("p2", "Sobre a reunião.", 19.5),
      said("j4", "Certo.", 19),
      // An ordinary message Ada read and answered: the plain double check the read mark must equal.
      said("p3", "Obrigado.", 18.5, {
        receipts: { seenBy: [ADA_ID], pickedBy: [], handled: [{ agentId: ADA_ID, runId: "r0", status: "done" }] },
      }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const steered = (messageId: string) => ({
      type: "agent.run.steered",
      channelId: ENG_ID,
      runId: "r1",
      agentId: ADA_ID,
      messageId,
    });
    await act(async () => {
      steerStore.apply(steered("s1"));
      steerStore.apply(steered("s2"));
      steerStore.apply({ type: "agent.run.read", channelId: ENG_ID, runId: "r1", agentId: ADA_ID, messageIds: ["s2"] });
    });
    await settle(4);
    // My own rows: the mark ends the time's line. Waiting for the next pause: no mark (it was sent; a spinner or a
    // clock there reads as a message that never arrived).
    expect(row("s1").querySelector(".ac-msg__own-foot .ac-receipt__check")).toBeNull();
    expect(row("s1").querySelector("canvas.ac-pixspin")).toBeNull();
    // Read: the double check every read message has, in the same place and size, and no face in the bubble. Who
    // read it is in the mark's words.
    const read = row("s2").querySelector(".ac-msg__own-foot .ac-receipt__check");
    expect(read?.getAttribute("data-steer")).toBe("read");
    expect(read?.querySelector(".ac-avatar")).toBeNull();
    const says = [
      read?.getAttribute("aria-label"),
      document.getElementById(read?.getAttribute("aria-describedby") ?? "")?.textContent,
    ];
    expect(says).toContain("Ada leu");
    // The same drawing and no size of its own (an inline size would beat the CSS that sizes the plain check).
    const plain = row("p3").querySelector(".ac-msg__own-foot .ac-receipt__check");
    expect(plain?.querySelector("svg")).not.toBeNull();
    expect(read?.querySelector("svg")?.outerHTML).toBe(plain?.querySelector("svg")?.outerHTML as string);
    expect(read?.querySelector("svg")?.getAttribute("style")).toBeNull();
    expect(read?.querySelectorAll("svg.ac-icon")).toHaveLength(1);
    // Nothing under the text: the same parts as the messages beside them that no task read.
    expect(parts("s1")).toEqual(parts("p1"));
    expect(parts("s2")).toEqual(parts("p3"));
    expect(document.querySelector(".msg-steer")).toBeNull();
  });

  test("while the author's plan picks who answers: the clock where the check goes, nothing under the text", async () => {
    const state = comfortable(seedState());
    state.messages = [said("k1", "Revisa o PR?", 2)];
    const { sockets } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const socket = sockets.last();
    await act(async () => socket.open());
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: { channelId: ENG_ID, type: "message.routing", messageId: "k1", step: "plan" },
      }),
    );
    await settle(2);
    const clock = row("k1").querySelector(".ac-msg__own-foot .ac-receipt__check") as HTMLElement;
    expect(clock.getAttribute("aria-label")).toBe("Escolhendo quem responde");
    expect(clock.querySelector("path")?.getAttribute("d")).toBe("M10 6v4l2.6 1.8");
    expect(row("k1").querySelector(".ac-msg__foot")?.childNodes.length).toBe(0);
  });

  test("in a DM between people, who read my latest message is their face where its check goes, in a slot each turn's time line keeps", async () => {
    const state = comfortable(seedState());
    state.dms = [{ channelId: DM_ID, with: { type: "person", id: "u-joao", name: "João", handle: null } }];
    state.channelMembers[DM_ID] = [
      { type: "person", id: "u-walter" },
      { type: "person", id: "u-joao" },
    ];
    state.messages = [
      said("j1", "Me manda o relatório?", 4, { channelId: DM_ID, author: { type: "person", id: "u-joao" } }),
      said("d1", "Oi, João.", 3, { channelId: DM_ID }),
      said("d2", "Viu o relatório?", 2.5, { channelId: DM_ID }),
      said("d3", "Está no Drive.", 2, { channelId: DM_ID }),
    ];
    const api = createFakeApi(state);
    api.dms.reads = async () => [{ userId: "u-joao", lastReadAt: NOW.toISOString() }];
    await renderApp(`/org/${ORG_ID}/dm/person/u-joao`, { api });
    await settle(8);
    const seen = row("d3").querySelector(".ac-msg__own-foot .ac-receipt__seen");
    expect(seen).not.toBeNull();
    expect((seen as HTMLElement).querySelector(".ac-avatar")).not.toBeNull();
    // The turn's other bubbles have no time line, so no mark.
    expect(row("d2").className).toContain("ac-msg--grouped");
    for (const id of ["d1", "d2"]) expect(row(id).querySelector(".ac-receipt__seen")).toBeNull();
    // Not on João's: no face ever comes there.
    expect(row("j1").querySelector(".ac-receipt__seen")).toBeNull();
    // No line after it: the row ends the list as the one before it ends its own, but for the time a run's last bubble
    // has under it, face or not.
    expect(parts("d3").filter((part) => part !== "ac-msg__own-foot")).toEqual(parts("d2"));
    expect(screen().queryByText("Visto")).toBeNull();
    expect(document.querySelector(".channel__seen")).toBeNull();
    // I write again: the face leaves until João reads it, and a message still sending has its sending state in the
    // time line's place (the same box, so the row keeps its size when the time comes), and no face's slot yet.
    let release = () => {};
    state.holdPosts = new Promise<void>((r) => {
      release = r;
    });
    const composer = screen().getByRole("combobox", { name: /Mensagem para/ });
    await act(async () => fireEvent.change(composer, { target: { value: "Mais uma coisa." } }));
    await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    await settle(2);
    expect(row("d3").querySelector(".ac-receipt__seen .ac-avatar")).toBeNull();
    const sending = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("Mais uma coisa.")) as HTMLElement;
    expect(sending.className).toContain("ac-msg--pending");
    expect(sending.querySelector(".ac-msg__own-foot > .ac-msg__status")?.textContent).toContain("enviando");
    expect(sending.querySelector(".ac-msg__own-foot .ac-receipt__seen")).toBeNull();
    await act(async () => release());
    await settle(2);
  });
});

describe("its words stay reachable", () => {
  test("ordinary receipts skip the failure and AI queries, and read live reactions when opened", async () => {
    const sent = said("sent", "Tudo certo?", 2);
    const answered = said("answered", "Terminou?", 1, {
      receipts: { seenBy: [ADA_ID], pickedBy: [], handled: [{ agentId: ADA_ID, runId: "r1", status: "done" }] },
    });
    function Receipts() {
      const live = useLiveStore();
      useEffect(() => live.seed([sent, answered]), [live]);
      return (
        <>
          <MessageReceipts message={sent} part="check" />
          <MessageReceipts message={sent} part="line" />
          <MessageReceipts message={answered} part="check" />
          <MessageReceipts message={answered} part="line" />
        </>
      );
    }
    const { services } = await renderPage(<Receipts />, { org: true, api: createFakeApi(seedState()) });
    const qc = services.queryClient;
    const reactions = keys.reactions(ORG_ID, answered.id);
    const observers = (queryKey: readonly unknown[]) => qc.getQueryCache().find({ queryKey })?.getObserversCount() ?? 0;
    for (const key of [keys.health, keys.aiStatus(ORG_ID), keys.computerSetup(ORG_ID), reactions]) {
      expect(observers(key)).toBe(0);
    }
    qc.setQueryData(reactions, [{ reaction: "👍", count: 1, userIds: [], agentIds: [ADA_ID] }]);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /Vista por Ada/ })));
    await settle(2);
    const popover = screen().getByRole("dialog", { name: "Agentes" });
    expect(within(popover).getByText("Reagiu")).toBeTruthy();
    await act(async () => qc.setQueryData(reactions, []));
    await settle(2);
    expect(within(popover).queryByText("Reagiu")).toBeNull();
  });

  test("screen readers hear what became of it as it changes; the mark is named and opens the words", async () => {
    const state = comfortable(seedState());
    state.messages = [
      said("s1", "Olha também o refresh.", 2, {
        receipts: {
          seenBy: [ADA_ID],
          pickedBy: [],
          handled: [{ agentId: ADA_ID, runId: "r1", status: "running" }],
        },
      }),
      said("s2", "E o logout.", 30, { author: { type: "person", id: "u-joao" } }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await act(async () => {
      steerStore.apply({ type: "agent.run.steered", channelId: ENG_ID, runId: "r1", agentId: ADA_ID, messageId: "s1" });
      steerStore.apply({ type: "agent.run.steered", channelId: ENG_ID, runId: "r2", agentId: ADA_ID, messageId: "s2" });
    });
    await settle(4);
    // Waiting for the next pause: no mark on either (they were sent; a mark there reads as one that never arrived).
    expect(row("s1").querySelector(".ac-receipt__check")).toBeNull();
    expect(row("s2").querySelector(".ac-receipt__check")).toBeNull();
    await act(async () => {
      steerStore.apply({ type: "agent.run.read", channelId: ENG_ID, runId: "r1", agentId: ADA_ID, messageIds: ["s1"] });
      steerStore.apply({ type: "agent.run.read", channelId: ENG_ID, runId: "r2", agentId: ADA_ID, messageIds: ["s2"] });
    });
    await settle(2);
    const check = row("s1").querySelector(".ac-receipt__check") as HTMLElement;
    const live = row("s1").querySelector(".ac-msg__aside .ac-visually-hidden[aria-live='polite']") as HTMLElement;
    expect(live.textContent).toBe("Ada leu");
    // The agents' words name the mark; what became of it in the task describes it.
    expect(check.getAttribute("aria-label")).toBe("Vista por Ada. Ada está respondendo");
    expect(check.getAttribute("aria-describedby")).toBe(live.id);
    // A message no agent was asked about: the words name the mark itself.
    const alone = row("s2").querySelector(".ac-receipt__check") as HTMLElement;
    expect(alone.getAttribute("aria-label")).toBe("Ada leu");
    expect(alone.hasAttribute("aria-describedby")).toBe(false);
    // From the keyboard too: a button that opens the agents and, under them, what became of it.
    expect(check.tagName).toBe("BUTTON");
    await act(async () => fireEvent.click(check));
    await settle(2);
    const popover = screen().getByRole("dialog", { name: "Agentes" });
    expect(within(popover).getByText("Respondendo")).toBeTruthy();
    expect(popover.querySelector(".who-by")?.textContent).toBe("Ada leu");
  });

  test("in a DM, who read it is a button that says it, from the keyboard or a tap, and to screen readers as it shows", async () => {
    const state = comfortable(seedState());
    state.dms = [{ channelId: DM_ID, with: { type: "person", id: "u-joao", name: "João", handle: null } }];
    state.channelMembers[DM_ID] = [
      { type: "person", id: "u-walter" },
      { type: "person", id: "u-joao" },
    ];
    state.messages = [said("d1", "Viu o relatório?", 2, { channelId: DM_ID })];
    const api = createFakeApi(state);
    api.dms.reads = async () => [{ userId: "u-joao", lastReadAt: NOW.toISOString() }];
    await renderApp(`/org/${ORG_ID}/dm/person/u-joao`, { api });
    await settle(8);
    // The slot is a polite live region that is there before the face, so the face coming in is said.
    const seen = row("d1").querySelector(".ac-msg__own-foot .ac-receipt__seen") as HTMLElement;
    expect(seen.getAttribute("aria-live")).toBe("polite");
    const face = within(seen).getByRole("button", { name: "Vista por João" });
    expect(face.querySelector(".ac-avatar")?.getAttribute("aria-hidden")).toBe("true");
    await act(async () => fireEvent.click(face));
    await settle(2);
    const popover = screen().getByRole("dialog", { name: "Vista por João" });
    expect(within(popover).getByText("Vista por João")).toBeTruthy();
  });
});

describe("an agent's message that mentions agents (ADR 0089)", () => {
  test("its mark lists whom it mentioned: one the judge read as no hand-off is 'Responde quando mencionado', with 'Mencionar um agente'", async () => {
    const state = comfortable(seedState());
    state.messages = [
      said("a1", "Valeu @ada, por agora basta.", 2, {
        author: { type: "agent", id: ATLAS_ID },
        mentionedAgentIds: [ADA_ID],
        agentRunId: "r-atlas",
        receipts: { seenBy: [ADA_ID], pickedBy: [], handled: [], blocked: [], referenced: [ADA_ID] },
      }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    // A mark, never "Nenhum agente vai responder": an agent's message waits for nobody.
    expect(row("a1").textContent).not.toContain("Nenhum agente vai responder");
    const check = row("a1").querySelector(".ac-receipt__check") as HTMLElement;
    await act(async () => fireEvent.click(check));
    await settle(2);
    const popover = screen().getByRole("dialog", { name: "Agentes" });
    expect(within(popover).getByText("Responde quando mencionado")).toBeTruthy();
    expect(within(popover).getByRole("button", { name: "Mencionar um agente" })).toBeTruthy();
  });
});

describe("an agent whose AI provider is down", () => {
  test("its run parked says so under the message, not that it waits for an answer", async () => {
    const state = comfortable(seedState());
    state.messages = [
      said("o1", "O build passou?", 2, {
        receipts: {
          seenBy: [ADA_ID],
          pickedBy: [ADA_ID],
          handled: [{ agentId: ADA_ID, runId: "r-outage", status: "waiting_input", outage: true }],
        },
      }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    expect(row("o1").textContent).toContain("Ada: a IA não está respondendo · tenta de novo sozinho");
    expect(row("o1").textContent).not.toContain("esperando uma resposta");
  });
});

describe("an agent waiting on its plan's limit", () => {
  test("its run parked says so under the message, and its popover too, never that it waits for an answer", async () => {
    const state = comfortable(seedState());
    state.messages = [
      said("p1", "O build passou?", 2, {
        receipts: {
          seenBy: [ADA_ID],
          pickedBy: [ADA_ID],
          handled: [{ agentId: ADA_ID, runId: "r-plan", status: "waiting_input", usage: "plan" }],
          decidedBy: { step: "jev" },
        },
      }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    expect(row("p1").textContent).toContain("Ada está esperando o plano");
    expect(row("p1").textContent).not.toContain("esperando uma resposta");
    await act(async () => fireEvent.click(row("p1").querySelector(".ac-receipt__check") as HTMLElement));
    await settle(2);
    const popover = screen().getByRole("dialog", { name: "Agentes" });
    expect(within(popover).getByText("Esperando o plano")).toBeTruthy();
    expect(popover.textContent).not.toContain("Escolhido pelo Jev");
  });
});
