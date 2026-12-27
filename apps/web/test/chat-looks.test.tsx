import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys, type Message } from "@agenteschat/client";
import type { ChatPrefs } from "@agenteschat/client/lib/chat-look";
import { MessageLookContext, MessageText, Message as Row } from "@agenteschat/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { usePageTextSize } from "@/chat/look";
import { workConversation } from "../stories/chat/background-work";
import { groupedMessages } from "../stories/chat/grouped";
import { requestConversation } from "../stories/chat/request-sequence";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  GENERAL_ID,
  NOW,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
} from "./fake-api";
import { pick } from "./new-agent-flow";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const said = (channelId: string, id: string, who: string, body: string, minutes: number) =>
  ({
    id,
    channelId,
    threadId: null,
    author: who.startsWith("u-") ? { type: "person", id: who } : { type: "agent", id: who },
    body,
    mentionedAgentIds: [],
    agentRunId: who.startsWith("u-") ? null : `r-${id}`,
    createdAt: ago(minutes),
  }) as Message;

const row = (id: string) => {
  const el = document.querySelector<HTMLElement>(`article[data-message-id="${id}"]`);
  if (!el) throw new Error(`no row ${id}`);
  return el;
};

/** #eng with João, me and Ada; `personal`: in a personal workspace (ADR 0159). */
async function openChannel(prefs?: ChatPrefs, personal = false) {
  const messages = [
    said(ENG_ID, "j1", "u-joao", "Bom dia!", 30),
    said(ENG_ID, "w1", "u-walter", "Vi o alerta", 20),
    said(ENG_ID, "a1", ADA_ID, "Olhando.", 10),
  ];
  const state = withChatPrefs(seedState({ messages }), prefs);
  const org = state.me?.organizations[0];
  if (personal && org) org.mode = "personal";
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(10);
}

async function openDm(prefs?: ChatPrefs) {
  const state = seedState();
  const channelId = seedDm(state, { type: "agent", id: ADA_ID }, { body: "x" });
  state.messages = [
    ...state.messages.filter((m) => m.channelId !== channelId),
    said(channelId, "w1", "u-walter", "Quantas faltam?", 20),
    said(channelId, "a1", ADA_ID, "Faltam 14.", 10),
  ];
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(withChatPrefs(state, prefs)) });
  await settle(10);
}

test("a file without text marks its row bare until the same row gains words", () => {
  const { container, rerender } = render(
    <Row author="Ada" time="12:00" grouped bare>
      <div>Arquivo</div>
    </Row>,
  );
  const turn = container.querySelector("article");
  expect(turn?.hasAttribute("data-bare")).toBe(true);
  rerender(
    <Row author="Ada" time="12:00" grouped>
      <MessageText>Pronto</MessageText>
    </Row>,
  );
  expect(container.querySelector("article")).toBe(turn);
  expect(turn?.hasAttribute("data-bare")).toBe(false);
});

describe("the defaults", () => {
  test("in a group, a single incoming bubble has its name above and the profile at its base", async () => {
    await openChannel();
    for (const [id, name] of [
      ["j1", "João"],
      ["a1", "Ada"],
    ] as const) {
      const turn = row(id);
      expect(turn.dataset.look).toBe("bubbles");
      const head = turn.querySelector(".ac-msg__bubble-head");
      expect(head?.querySelector(".ac-msg__avatar")).toBeNull();
      expect(turn.querySelector(".ac-msg__text > .ac-msg__bubble-face .ac-avatar")).toBeTruthy();
      expect(head?.querySelector(".ac-msg__author")?.textContent).toContain(name);
      // Its time is the bubble's, after the words, not the byline's.
      expect(head?.querySelector(".ac-msg__time")).toBeNull();
      expect(turn.querySelector(".ac-msg__text > .ac-msg__in-time .ac-msg__time")?.textContent).toContain(":");
      // Its name right over its words, or over the work that led to them where the workspace shows it (the tests'
      // fake does): never between them.
      const next = head?.nextElementSibling;
      const words = next?.matches(".ac-tools") ? next.nextElementSibling : next;
      expect(words === turn.querySelector(".ac-msg__text")).toBe(true);
    }
    const mine = row("w1");
    expect(mine.dataset.tone).toBe("light");
    expect(mine.classList.contains("ac-msg--own")).toBe(true);
    expect(mine.querySelector(".ac-msg__bubble-head, .ac-msg__avatar")).toBeNull();
    expect(mine.querySelector(".ac-visually-hidden .ac-msg__author")?.textContent).toContain("Walter");
  });

  test("a channel explicitly set to left keeps my face, name and time", async () => {
    await openChannel({ channelStyle: "left" });
    const mine = row("w1");
    expect(mine.dataset.look).toBe("left");
    expect(mine.classList.contains("ac-msg--own")).toBe(false);
    expect(mine.querySelector(".ac-msg__avatar")).not.toBeNull();
    expect(mine.querySelector(".ac-msg__head .ac-msg__author")?.textContent).toContain("Walter");
    expect(mine.querySelector(".ac-msg__own-foot")).toBeNull();
  });

  test("in a personal workspace a channel opens in bubbles too, mine on the right; a choice still wins", async () => {
    await openChannel(undefined, true);
    expect(row("w1").dataset.look).toBe("bubbles");
    expect(row("w1").dataset.tone).toBe("light");
    expect(row("w1").classList.contains("ac-msg--own")).toBe(true);
    cleanup();
    await openChannel({ channelStyle: "left" }, true);
    expect(row("w1").dataset.look).toBe("left");
  });

  test("a DM opens in light bubbles, each time inside its bubble after the words and reachable by keyboard", async () => {
    await openDm();
    expect(row("w1").dataset.tone).toBe("light");
    expect(row("w1").classList.contains("ac-msg--own")).toBe(true);
    for (const id of ["a1", "w1"]) {
      const turn = row(id);
      expect(turn.dataset.look).toBe("bubbles");
      expect(turn.dataset.names).toBe("false");
      expect(turn.querySelector(".ac-msg__head, .ac-msg__bubble-head, .ac-msg__own-foot")).toBeNull();
      expect(turn.querySelector(".ac-msg__bubble-time")).toBeNull();
      expect(turn.querySelector(".ac-visually-hidden button")).toBeNull();
      const time = turn.querySelector<HTMLElement>(".ac-msg__text[data-stamp] > .ac-msg__in-time .ac-msg__time");
      expect(time?.textContent).toContain(":");
      // The words' last line keeps the time's room: the same words, as a CSS string.
      expect(turn.style.getPropertyValue("--msg-stamp")).toBe(JSON.stringify(time?.querySelector("time")?.textContent));
      expect(time?.tabIndex).toBe(0);
      expect(document.getElementById(time?.getAttribute("aria-describedby") ?? "")?.textContent).toBeTruthy();
    }
  });

  test("a DM whose sides say who spoke shows no face; one in Esquerda, and a channel, keep it", async () => {
    await openDm();
    expect(row("a1").querySelector(".ac-msg__avatar")).toBeNull();
    expect(row("a1").dataset.faces).toBe("false");
    expect(document.querySelector(".channel__messages")?.getAttribute("data-faces")).toBe("false");
    cleanup();
    await openDm({ dmStyle: "left" });
    expect(row("a1").querySelector(".ac-msg__avatar")).not.toBeNull();
    expect(document.querySelector(".channel__messages")?.hasAttribute("data-faces")).toBe(false);
    cleanup();
    await openChannel({ channelStyle: "bubbles" });
    expect(row("a1").querySelector(".ac-msg__avatar")).not.toBeNull();
  });
});

describe("each style in a channel and in a DM", () => {
  test("Confortável is the original layout in both", async () => {
    await openChannel({ channelStyle: "comfortable" });
    expect(row("w1").classList.contains("ac-msg--own")).toBe(true);
    expect(row("w1").querySelector(".ac-msg__own-foot")).not.toBeNull();
    expect(row("a1").querySelector(".ac-msg__stamp")).toBeNull();
    cleanup();
    await openDm({ dmStyle: "comfortable" });
    expect(row("w1").querySelector(".ac-msg__own-foot")).not.toBeNull();
    expect(row("a1").querySelector(".ac-msg__head")).not.toBeNull();
  });

  test("Tudo à esquerda in a DM has no bubble either", async () => {
    await openDm({ dmStyle: "left" });
    expect(row("w1").classList.contains("ac-msg--own")).toBe(false);
    expect(row("w1").querySelector(".ac-msg__stamp")).toBeNull();
  });

  test("Bolhas in a channel keeps my chosen tone and the author above the bubble", async () => {
    await openChannel({ channelStyle: "bubbles", channelTone: "strong" });
    const ada = row("a1");
    expect(ada.querySelector(".ac-msg__bubble-head")?.textContent).toContain("Ada");
    expect(ada.dataset.names).toBeUndefined();
    expect(row("w1").dataset.tone).toBe("strong");
  });

  test("Compacta: the time ahead of every row, mine on the left", async () => {
    for (const open of [() => openChannel({ channelStyle: "compact" }), () => openDm({ dmStyle: "compact" })]) {
      await open();
      expect(row("w1").dataset.look).toBe("compact");
      expect(row("w1").classList.contains("ac-msg--own")).toBe(false);
      expect(row("a1").querySelector(":scope > .ac-msg__clock")?.textContent).toContain(":");
      cleanup();
    }
  });
});

describe("Tamanho do texto in a conversation", () => {
  test("a step chosen on another device is the page's, for every conversation and panel on it, until it closes", async () => {
    await openChannel({ textSize: "xs" });
    expect(document.documentElement.dataset.textSize).toBe("xs");
    expect(row("a1").closest("[data-text-size]")).toBe(document.documentElement);
    cleanup();
    expect(document.documentElement.dataset.textSize).toBeUndefined();
    await openDm();
    expect(document.documentElement.dataset.textSize).toBe("md");
  });

  test("the page has the step before it paints: rows from the device's snapshot never show at the default first", () => {
    delete document.documentElement.dataset.textSize;
    let painted: string | undefined;
    function Page() {
      usePageTextSize({ textSize: "xl" });
      return null;
    }
    // A later sibling's layout effect runs ahead of every passive one, when the browser is about to paint.
    function Rows() {
      useLayoutEffect(() => {
        painted = document.documentElement.dataset.textSize;
      }, []);
      return null;
    }
    render(
      <>
        <Page />
        <Rows />
      </>,
    );
    expect(painted).toBe("xl");
  });
});

describe("Largura da conversa in a conversation", () => {
  const column = () => document.querySelector<HTMLElement>(".channel__col")?.dataset.width;

  test("a conversation takes the whole width until the person picks", async () => {
    await openChannel();
    expect(column()).toBe("full");
  });

  test("the width chosen is the column's in a channel", async () => {
    await openChannel({ width: "narrow" });
    expect(column()).toBe("narrow");
  });

  test("the width chosen is the column's in a DM", async () => {
    await openDm({ width: "wide" });
    expect(column()).toBe("wide");
  });
});

describe("grouped bubbles", () => {
  test("a new person or agent opens a fresh run, with one byline for the whole turn", async () => {
    const state = groupedMessages(seedState());
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(10);
    for (const [first, last] of [
      ["invite", "blue"],
      ["ready", "share"],
      ["date", "details"],
    ] as const) {
      expect(row(first).dataset.run).toBe("start");
      expect(row(last).dataset.run).toBe("end");
      if (first !== "ready") {
        expect(row(first).querySelector(".ac-msg__avatar")).toBeNull();
        expect(row(last).querySelectorAll(".ac-msg__text > .ac-msg__bubble-face")).toHaveLength(1);
      }
      expect(row(last).querySelector(".ac-msg__bubble-head, .ac-msg__gutter")).toBeNull();
      expect(row(last).querySelector(".ac-msg__text > .ac-msg__in-time .ac-msg__time")).toBeTruthy();
    }
    const name = row("invite").querySelector(".ac-msg__name");
    expect(name?.textContent).toBe("João Albuquerque de Almeida Santa Cruz");
    expect(name?.getAttribute("aria-label")).toContain("João Albuquerque de Almeida Santa Cruz");
    expect(row("done").dataset.run).toBe("solo");
    expect(row("details").querySelector(".ac-msg__text ~ .ac-reacts")).toBeTruthy();
    expect(document.querySelectorAll(".ac-msg__bubble-head")).toHaveLength(2);
  });

  test("every bubble of mine keeps its receipt beside its time in the bubble, and each still opens its own", async () => {
    const state = groupedMessages(seedState());
    const middle = said(ENG_ID, "middle", "u-walter", "A versão azul.", 4.9);
    middle.receipts = { seenBy: [ADA_ID], pickedBy: [], handled: [] };
    state.messages.splice(
      state.messages.findIndex((m) => m.id === "share"),
      0,
      middle,
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(10);
    for (const id of ["ready", "middle", "share", "done"]) {
      expect(row(id).querySelector(".ac-msg__stamp")).toBeNull();
      const check = row(id).querySelector<HTMLButtonElement>(".ac-msg__text > .ac-msg__in-time .ac-receipt__check");
      expect(check?.getAttribute("aria-label")).toContain("Ada");
      expect(check?.tabIndex).toBe(0);
    }
    const last = row("done").querySelector<HTMLButtonElement>(".ac-receipt__check");
    const first = row("ready").querySelector(".ac-receipt__check") as HTMLButtonElement;
    await act(async () => fireEvent.click(first));
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(row("share").querySelector(".ac-receipt__check")?.getAttribute("aria-expanded")).toBe("false");
    expect(last?.getAttribute("aria-expanded")).toBe("false");
  });

  test("a DM's check stays beside the message it is about when I send again, and my new one isn't read", async () => {
    const state = seedState();
    const channelId = seedDm(state, { type: "agent", id: ADA_ID }, { body: "x" });
    state.messages = [
      { ...said(channelId, "read", "u-walter", "Oi!", 5), receipts: { seenBy: [ADA_ID], pickedBy: [], handled: [] } },
      said(channelId, "reply", ADA_ID, "Oi!", 4.9),
    ];
    const { sockets } = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
      api: createFakeApi(withChatPrefs(state)),
    });
    await settle(10);
    const socket = sockets.last();
    await act(async () => socket.open());
    await settle(2);
    expect(row("read").querySelector(".ac-msg__text > .ac-msg__in-time .ac-receipt__check")).toBeTruthy();
    const message = said(channelId, "unread", "u-walter", "Tudo bem?", 4.8);
    await act(async () =>
      socket.push({ type: "event", channelId, event: { type: "message.created", messageId: message.id, message } }),
    );
    await settle(4);
    expect(row("read").querySelector(".ac-msg__in-time .ac-receipt__check")).toBeTruthy();
    expect(row("read").querySelector(".ac-msg__stamp")).toBeNull();
    expect(row("unread").querySelector(".ac-receipt__check")).toBeNull();
  });

  test("a clock that is no plain time (a live count) stays off the words, and the sending state stays visible", () => {
    for (const words of ["23:43", "11:08 PM", "오후 11:08"]) {
      for (const own of [false, true]) {
        const { container } = render(
          <MessageLookContext.Provider value={{ style: "bubbles", tone: "ink", mine: "#0a7", names: true }}>
            <Row author="Ada" time={<time>{words}</time>} own={own} status={own ? { label: "Enviando…" } : undefined}>
              <MessageText>Ok</MessageText>
            </Row>
          </MessageLookContext.Provider>,
        );
        expect(container.querySelector(".ac-msg__text")?.textContent).toBe("Ok");
        expect(container.querySelectorAll("time")).toHaveLength(1);
        expect(
          container.querySelector(own ? ".ac-msg__bubble-time time" : ".ac-msg__bubble-head time")?.textContent,
        ).toBe(words);
        if (own) expect(container.querySelector(".ac-msg__stamp .ac-msg__status")?.textContent).toBe("Enviando…");
        cleanup();
      }
    }
  });
});

test("a time in any language sits in the bubble after its words, once, with my receipt beside it", () => {
  for (const words of ["23:43", "11:08 PM", "오후 11:08", "下午11:08"]) {
    for (const own of [false, true]) {
      const { container } = render(
        <MessageLookContext.Provider value={{ style: "bubbles", tone: "ink", mine: "#0a7", names: false }}>
          <Row author="Ada" time={<time>{words}</time>} timeText={words} own={own} aside={<span>✓</span>}>
            <MessageText>Ok</MessageText>
          </Row>
        </MessageLookContext.Provider>,
      );
      const text = container.querySelector<HTMLElement>(".ac-msg__text");
      expect(text?.hasAttribute("data-stamp")).toBe(true);
      expect(text?.lastElementChild?.className).toBe("ac-msg__in-time");
      expect(text?.querySelector(".ac-msg__in-time time")?.textContent).toBe(words);
      expect(text?.querySelector(".ac-msg__in-time .ac-msg__aside")?.textContent).toBe("✓");
      expect(container.querySelectorAll("time")).toHaveLength(1);
      expect(container.querySelector(".ac-msg__bubble-time, .ac-msg__bubble-check")).toBeNull();
      cleanup();
    }
  }
  // A card or a file alone has no bubble to hold it: its time stays beside it.
  const { container } = render(
    <MessageLookContext.Provider value={{ style: "bubbles", tone: "ink", mine: "#0a7", names: false }}>
      <Row author="Ada" time={<time>9:41 AM</time>} timeText="9:41 AM" bare>
        <div className="ac-msgcard">A file</div>
      </Row>
    </MessageLookContext.Provider>,
  );
  expect(container.querySelector(".ac-msg__in-time")).toBeNull();
  expect(container.querySelector(".ac-msg__bubble-time time")?.textContent).toBe("9:41 AM");
});

describe("a row with no bubble in a DM", () => {
  test("a request alone is its bubble: no line over it, its first line what it asks with no mark, no time", async () => {
    const state = seedState();
    const channelId = seedDm(state, { type: "agent", id: ADA_ID }, { body: "x" });
    state.messages = [
      ...state.messages.filter((m) => m.channelId !== channelId),
      said(channelId, "w1", "u-walter", "Pode subir?", 20),
      { ...said(channelId, "c1", ADA_ID, "", 10), meta: { approvalId: "ap-merge" } } as Message,
    ];
    const approval = state.approvals.find((a) => a.id === "ap-merge");
    if (approval) Object.assign(approval, { channelId, threadId: null, messageId: "c1" });
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(withChatPrefs(state)) });
    await settle(10);
    const card = row("c1");
    expect(card.dataset.look).toBe("bubbles");
    expect(card.dataset.names).toBe("false");
    // The request is the agent's bubble itself (ADR 0273, addenda of 2026-12-03 and 2026-12-14, second round), with no
    // line over it in a DM, as any bubble there. Its first line is what it asks for, with no mark before it and no time
    // while it waits (ADR 0277): the DM says who asks, the buttons that it asks you, so no face, no sky (addendum of
    // 2026-12-13) and no "waiting for you". The row's name stays for screen readers.
    expect(card.querySelector(".ac-msg__head")).toBeNull();
    const request = card.querySelector(".rq.rq--alone.rq--bubble") as HTMLElement;
    const top = request.firstElementChild as HTMLElement;
    expect(top.matches(".rq__top")).toBe(true);
    expect(top.querySelector(".rq__mark")).toBeNull();
    expect(top.querySelector(".rq__top-words")?.textContent).toBe("Fazer um merge");
    expect(top.querySelector(".rq__chip")).toBeNull();
    expect(request.querySelector(".rq__face, .ac-approval__sky")).toBeNull();
    expect(request.textContent).not.toMatch(/\d{2}:\d{2}/);
    expect(card.querySelector(".ac-visually-hidden .ac-msg__author")?.textContent).toContain("Ada");
  });
});

describe("a reply being written in Bolhas", () => {
  test("no bubble while it works: the last row says it writes, and how long it has been at it", async () => {
    const state = seedState();
    const channelId = seedDm(state, { type: "agent", id: ADA_ID }, { body: "x" });
    const r = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(withChatPrefs(state)) });
    await settle(10);
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(2);
    const run = { threadId: null, runId: "r-live", agentId: ADA_ID, channelId };
    const push = (event: Record<string, unknown>) =>
      act(async () => socket.push({ type: "event", channelId, event: { ...run, ...event } }));
    await push({ type: "agent.run", status: "running", startedAt: ago(1) });
    await push({ type: "agent.typing" });
    await push({ type: "agent.delta", seq: 1, text: "Escrevendo" });
    await settle(4);
    expect(document.querySelector('article[data-run-id="r-live"]')).toBeNull();
    const bar = document.querySelector('.ac-typing[data-active="true"]') as HTMLElement;
    expect(bar.querySelector(".ac-typing__text")?.textContent).toBe("Ada escrevendo…");
    // Started a minute before the seed's clock: well past a minute by the real one.
    expect(bar.querySelector(".run-tail__clock")?.textContent).not.toBe("");
    expect(bar.closest(".working-tail")).not.toBeNull();
  });
});

describe("the agents at work in each look", () => {
  test("the conversation's last row, its faces the size of the rows' own: Compacta's small ones there", async () => {
    for (const style of ["compact", "bubbles"] as const) {
      const messages = [said(ENG_ID, "j1", "u-joao", "Bom dia!", 30), said(ENG_ID, "a1", ADA_ID, "Olhando.", 10)];
      const state = withChatPrefs(seedState({ messages }), { channelStyle: style });
      const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
      await settle(10);
      const socket = r.sockets.last();
      await act(async () => socket.open());
      await settle(2);
      const push = (event: Record<string, unknown>) =>
        act(async () =>
          socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, threadId: null, ...event } }),
        );
      await push({ type: "agent.run", runId: "r-ada", agentId: ADA_ID, status: "running", startedAt: ago(1) });
      await push({ type: "agent.run", runId: "r-atlas", agentId: ATLAS_ID, status: "running", startedAt: ago(1) });
      await settle(4);
      const tail = document.querySelector<HTMLElement>(".working-tail");
      expect(tail?.parentElement?.dataset.look).toBe(style);
      expect(tail?.parentElement?.lastElementChild).toBe(tail);
      // Both at work in the face's column, one group.
      const faces = [...(tail?.querySelectorAll(".working-tail__face .ac-avatar-stack > .ac-avatar") ?? [])];
      const small = style === "compact";
      expect(faces.map((f) => f.classList.contains("ac-avatar--xs"))).toEqual([small, small]);
      // Past Bolhas' text column, their words keep the plain gap (`looks.css`).
      expect(tail?.dataset.several).toBe("true");
      cleanup();
    }
  });
});

describe("Aparência › Conversa", () => {
  const openSettings = async (state: FakeState) => {
    await renderApp(`/org/${ORG_ID}/settings/appearance`, { api: createFakeApi(state) });
    await settle(8);
  };
  const click = async (el: Element) => {
    await act(async () => fireEvent.click(el));
    await settle(4);
  };
  const combo = (name: string) => screen().getByRole("combobox", { name });
  /** The two previews, channels then DMs: each one's caption and its rows' look. */
  const previews = () =>
    [...document.querySelectorAll<HTMLElement>(".chat-look__preview")].map((p) => ({
      caption: p.querySelector("figcaption")?.textContent,
      look: p.querySelector(".channel__messages")?.getAttribute("data-look"),
      size: p.querySelector<HTMLElement>(".chat-look__mini")?.dataset.textSize,
    }));

  test("one control per choice and one live preview per kind, never a picture per option", async () => {
    await openSettings(withChatPrefs(seedState()));
    expect(document.querySelectorAll(".chat-look__card, .chat-look__cards")).toHaveLength(0);
    expect(screen().queryByRole("radiogroup", { name: "Densidade da conversa" })).toBeNull();
    expect(previews()).toEqual([
      { caption: "Canais", look: "bubbles", size: "md" },
      { caption: "DMs", look: "bubbles", size: "md" },
    ]);
    // Each sample bubble holds its time after its words, as the conversation's do, in the reader's clock.
    for (const preview of document.querySelectorAll(".chat-look__preview")) {
      expect(
        [...preview.querySelectorAll(".ac-msg__text > .ac-msg__in-time .ac-msg__time")].map((t) => t.textContent),
      ).toEqual(["14:30", "14:31", "14:32"]);
    }
  });

  test("full messages can be switched on and off without changing other chat choices", async () => {
    const state = withChatPrefs(seedState(), { textSize: "xl" });
    await openSettings(state);
    const control = () => screen().getByRole("switch", { name: "Mostrar mensagens completas" });
    expect(control().getAttribute("aria-checked")).toBe("false");
    await click(control());
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ textSize: "xl", fullMessages: true });
    expect(control().getAttribute("aria-checked")).toBe("true");
    await click(control());
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ textSize: "xl", fullMessages: false });
  });

  test("channels and DMs save independent choices, with tone options only for bubbles", async () => {
    const state = withChatPrefs(seedState());
    await openSettings(state);
    expect(combo("Estilo nos canais").textContent).toContain("Bolhas");
    expect(combo("Estilo nas DMs").textContent).toContain("Bolhas");
    const channelTones = screen().getByRole("radiogroup", { name: "Minhas mensagens nos canais" });
    expect(within(channelTones).getByRole("radio", { name: "Clara" }).getAttribute("aria-checked")).toBe("true");
    await pick(combo("Estilo nos canais"), "Compacta");
    expect(screen().queryByRole("radiogroup", { name: "Minhas mensagens nos canais" })).toBeNull();
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { channelStyle: "compact" }] });
    expect(previews()[0]?.look).toBe("compact");

    const tones = screen().getByRole("radiogroup", { name: "Minhas mensagens nas DMs" });
    await click(within(tones).getByRole("radio", { name: "Forte" }));
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { dmTone: "strong" }] });
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ channelStyle: "compact", dmTone: "strong" });
    await click(within(tones).getByRole("radio", { name: "Neutra" }));
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ channelStyle: "compact", dmTone: "ink" });

    await pick(combo("Estilo nos canais"), "Bolhas");
    expect(screen().getByRole("radiogroup", { name: "Minhas mensagens nos canais" })).toBeTruthy();
  });

  test("where a conversation opens: the last read message until the person picks", async () => {
    const state = withChatPrefs(seedState());
    await openSettings(state);
    const open = () => combo("Ao abrir uma conversa, me leve para");
    expect(open().textContent).toContain("Última mensagem lida");
    await pick(open(), "Mensagem mais recente");
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { openAt: "latest" }] });
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ openAt: "latest" });
    expect(open().textContent).toContain("Mensagem mais recente");
  });

  test("Largura da conversa: the whole width until the person picks, beside the other choices", async () => {
    const state = withChatPrefs(seedState(), { textSize: "xl" });
    await openSettings(state);
    const width = () => combo("Largura da conversa");
    expect(width().textContent).toContain("Largura toda");
    await pick(width(), "Média");
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ textSize: "xl", width: "medium" });
    expect(width().textContent).toContain("Média");
  });

  test("whoever picked the newest message keeps it", async () => {
    await openSettings(withChatPrefs(seedState(), { openAt: "latest" }));
    expect(combo("Ao abrir uma conversa, me leve para").textContent).toContain("Mensagem mais recente");
  });

  test("Tamanho do texto: five steps, Padrão until the person picks, and a pick shows at once on the page", async () => {
    const state = withChatPrefs(seedState());
    await openSettings(state);
    const sizes = screen().getByRole("radiogroup", { name: "Tamanho do texto" });
    const names = ["Menor", "Pequeno", "Padrão", "Grande", "Maior"];
    expect(
      within(sizes)
        .getAllByRole("radio")
        .map((r) => r.getAttribute("title")),
    ).toEqual(names);
    for (const name of names) expect(within(sizes).getByRole("radio", { name }).textContent).toContain("A");
    // Each step an A in its own size; only the default says its name on screen.
    const glyphs = [...sizes.querySelectorAll<HTMLElement>(".chat-look__a")];
    expect(glyphs.map((g) => g.dataset.textSize)).toEqual(["xs", "sm", "md", "lg", "xl"]);
    expect(sizes.querySelectorAll(".ac-visually-hidden")).toHaveLength(4);
    expect(within(sizes).getByRole("radio", { name: "Padrão" }).getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.dataset.textSize).toBe("md");

    await click(within(sizes).getByRole("radio", { name: "Maior" }));
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { textSize: "xl" }] });
    expect(within(sizes).getByRole("radio", { name: "Maior" }).getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.dataset.textSize).toBe("xl");
    // Both previews show the size picked, three of the conversation's own rows each.
    expect(previews().map((p) => p.size)).toEqual(["xl", "xl"]);
    for (const p of document.querySelectorAll(".chat-look__preview"))
      expect(p.querySelectorAll("article.ac-msg")).toHaveLength(3);
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ textSize: "xl" });
  });
});

describe("opening at the last read message", () => {
  const openUnread = async (prefs: ChatPrefs) => {
    const messages = [
      said(ENG_ID, "a0", ADA_ID, "Lida.", 60),
      said(ENG_ID, "a1", ADA_ID, "Nova um.", 10),
      said(ENG_ID, "a2", ADA_ID, "Nova dois.", 5),
    ];
    const state = withChatPrefs(seedState({ messages }), prefs);
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) Object.assign(eng, { unreadCount: 2, lastReadAt: ago(30) });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(10);
  };

  test("two nearby messages of the same author keep round corners across the unread line", async () => {
    const state = seedState({
      messages: [said(ENG_ID, "seen", "u-joao", "Bom dia!", 5), said(ENG_ID, "new", "u-joao", "Chegou o convite?", 4)],
    });
    const channel = state.channels.find((c) => c.id === ENG_ID);
    if (channel) Object.assign(channel, { unreadCount: 1, lastReadAt: ago(4.5) });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(10);
    expect(document.querySelector(".channel__unread")?.nextElementSibling).toBe(row("new"));
    for (const id of ["seen", "new"]) {
      expect(row(id).dataset.run).toBe("solo");
      expect(row(id).querySelector(".ac-msg__bubble-head .ac-msg__name")).toBeTruthy();
      expect(row(id).querySelector(".ac-msg__text > .ac-msg__bubble-face")).toBeTruthy();
    }
  });

  test("the Novas line goes before the first unread message", async () => {
    await openUnread({ openAt: "read" });
    const line = document.querySelector(".channel__unread");
    expect(line).not.toBeNull();
    expect(line?.nextElementSibling).toBe(row("a1"));
  });

  test("a page kept from an earlier visit: the line still lands, once the fresh page brings the unread", async () => {
    const state = withChatPrefs(seedState({ messages: [said(ENG_ID, "a0", ADA_ID, "Lida.", 60)] }), {
      openAt: "read",
    });
    const api = createFakeApi(state);
    const { router, services } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const go = (channelId: string) =>
      act(async () => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
    await go(GENERAL_ID);
    await settle(10);
    state.messages.push(said(ENG_ID, "a1", ADA_ID, "Nova um.", 10), said(ENG_ID, "a2", ADA_ID, "Nova dois.", 5));
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) Object.assign(eng, { unreadCount: 2, lastReadAt: ago(30) });
    await act(async () => {
      await services.queryClient.invalidateQueries({ queryKey: keys.channels(ORG_ID) });
      await services.queryClient.invalidateQueries({ queryKey: keys.messages(ORG_ID, ENG_ID), refetchType: "none" });
    });
    // The fresh page lands after the conversation is on screen with the old one, as over a network.
    let land = () => {};
    const landed = new Promise<void>((resolve) => {
      land = resolve;
    });
    const read = api.chat.messages;
    api.chat.messages = async (...args) => {
      await landed;
      return read(...args);
    };
    await go(ENG_ID);
    await settle(10);
    expect(document.querySelector(".channel__unread")).toBeNull();
    await act(async () => land());
    await settle(10);
    expect(document.querySelector(".channel__unread")?.nextElementSibling).toBe(row("a1"));
  });

  test("reopening a DM uses the read boundary that changed while its observers slept", async () => {
    const state = withChatPrefs(seedState(), { openAt: "read" });
    const id = seedDm(state, { type: "agent", id: ADA_ID }, { ago: 60 });
    const { router, services } = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
    await settle(10);
    await act(() => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } }));
    await settle(10);
    state.messages.push(said(id, "incoming", ADA_ID, "Chegou.", 5));
    const dm = state.dms.find((d) => d.channelId === id);
    if (dm) Object.assign(dm, { unread: 1, lastReadAt: ago(30) });
    await act(async () => {
      await services.queryClient.invalidateQueries({ queryKey: keys.dms(ORG_ID) });
      await services.queryClient.invalidateQueries({ queryKey: keys.messages(ORG_ID, id), refetchType: "none" });
    });
    await act(() =>
      router.navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: ORG_ID, agentId: ADA_ID } }),
    );
    await settle(10);
    const line = row("incoming").previousElementSibling;
    expect(line?.classList.contains("channel__unread")).toBe(true);
  });

  test("by default it opens there too: the line before the first unread message", async () => {
    await openUnread({});
    expect(document.querySelector(".channel__unread")?.nextElementSibling).toBe(row("a1"));
  });

  test("whoever picked the newest message opens at the end, with no line", async () => {
    await openUnread({ openAt: "latest" });
    expect(document.querySelector(".channel__unread")).toBeNull();
  });
});

test("a request keeps its actions without repeating the group byline or adding a sky", async () => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(10);
  const card = row("msg-card");
  expect(card.dataset.look).toBe("bubbles");
  expect(card.querySelector(".ac-msg__bubble-head")).toBeNull();
  const request = card.querySelector(".rq");
  expect(request).toBeTruthy();
  expect(request?.querySelector(".ac-approval__sky")).toBeNull();
  expect(request?.querySelector("button")).toBeTruthy();
});

test("a sequence of requests has one visible author, one last face and all four independent decisions", async () => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(requestConversation(seedState())) });
  await settle(10);
  const turns = ["card-12", "card-8", "card-4", "card-1"].map(row);
  expect(turns.map((r) => r.dataset.run)).toEqual(["start", "mid", "mid", "end"]);
  expect(turns.map((r) => Boolean(r.querySelector(".ac-msg__bubble-head")))).toEqual([true, false, false, false]);
  expect(turns.map((r) => Boolean(r.querySelector(".ac-msg__bubble-face")))).toEqual([false, false, false, true]);
  for (const turn of turns) {
    // A file breaks the join. A request has no separate words either, but is itself a bubble.
    expect(turn.hasAttribute("data-bare")).toBe(true);
    expect(turn.querySelectorAll(".ac-msg__body > .rq.ac-msgcard--bubble")).toHaveLength(1);
  }
  expect(turns.at(-1)?.querySelectorAll(".rq__foot button").length).toBeGreaterThanOrEqual(2);
});

test("a job's line under words is no bubble: the face stays on the words", async () => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(workConversation(seedState())) });
  await settle(10);
  for (const id of ["import", "export"]) {
    const turn = row(id);
    expect(turn.hasAttribute("data-bare")).toBe(false);
    expect(turn.querySelector(".ac-msg__text ~ .task-lines")).toBeTruthy();
    expect(turn.querySelectorAll(".ac-msg__text .ac-msg__bubble-face")).toHaveLength(1);
    expect(turn.querySelectorAll(".ac-msg__bubble-face")).toHaveLength(1);
  }
  expect(row("import").querySelector(".task-lines + .ac-reacts")).toBeTruthy();
  expect(row("covers").dataset.run).toBe("start");
  expect(row("covers").querySelector(".ac-msg__bubble-face")).toBeNull();
  expect(row("covers-ready").dataset.run).toBe("end");
  expect(row("covers-ready").querySelector(".ac-msg__bubble-face")).toBeTruthy();
});
