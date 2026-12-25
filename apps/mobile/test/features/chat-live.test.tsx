import { describe, expect, test } from "bun:test";
import { type ApiClient, ApiError, type ChannelEvent } from "@agenteschat/client";
import { useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { QueryClientProvider } from "../../../web/node_modules/@tanstack/react-query";
import { seedDm } from "../../../web/test/fake-api";
import { above, connect, live, message, moveTo, openChat, pass, running, say, sockets, toMe } from "../chat";
import { given, styleOf } from "../native";
import {
  ADA_ID,
  asked,
  controls,
  ENG_ID,
  type FakeState,
  on,
  press,
  pressable,
  seedState,
  session,
  show,
  type,
  words,
} from "../render";
import { longWork } from "./fixtures";

const { ChatScreen } = await import("../../src/features/chat/ChatScreen");
const { RealtimeProvider } = await import("../../src/providers/realtime");
const { createQueryClient } = await import("../../src/providers/query");
const { serverUrl } = await import("../../src/lib/server");

/** Every read or write the phone asks the server for, by name, from here on. */
function watch(api: ApiClient) {
  const asks: string[] = [];
  for (const [group, methods] of Object.entries(api as unknown as Record<string, Record<string, unknown>>))
    for (const [name, run] of Object.entries(methods))
      if (typeof run === "function")
        methods[name] = (...args: unknown[]) => {
          asks.push(`${group}.${name}`);
          return run.apply(methods, args);
        };
  return asks;
}
/** How many times the conversation says an agent is thinking: a line on its way out no longer does. */
const thinking = () =>
  on()
    .queryAllByText(/thinking…/i)
    .filter((el) => ![...above(el)].some((at) => given.get(at)?.["aria-hidden"])).length;

// First here: the phone keeps the session it read, and later sockets would find it read.
test("the first socket waits for the session to be read, and carries it", async () => {
  session.cookies[serverUrl()] = "session=made-up";
  await openChat();
  expect(sockets.map((socket) => socket.options.headers.Cookie)).toEqual(["session=made-up"]);
});

test("a message too big for its event is read with its own list, and nothing else of the conversation", async () => {
  let asks: string[] = [];
  const { state } = await openChat({ server: (api) => (asks = watch(api)) });
  const late = message({ body: "the long one" });
  state.messages.push(late);
  asks.length = 0;
  const event = { type: "message.created", channelId: ENG_ID, messageId: late.id } as ChannelEvent;
  await live(ENG_ID, event);
  expect(words()).toContain("the long one");
  expect(asks.splice(0)).toEqual(["chat.messages"]);
  await live(ENG_ID, { ...event, threadId: "m-1" } as ChannelEvent);
  expect(asks).toEqual(["threads.inChannel"]);
});

test("one that size in a thread is read with that thread alone", async () => {
  let asks: string[] = [];
  const { state } = await openChat({ threadId: "m-1", server: (api) => (asks = watch(api)) });
  const late = message({ body: "the long reply", threadId: "m-1" });
  state.messages.push(late);
  asks.length = 0;
  await live(ENG_ID, {
    type: "message.created",
    channelId: ENG_ID,
    messageId: late.id,
    threadId: "m-1",
  } as ChannelEvent);
  expect(words()).toContain("the long reply");
  expect(asks.filter((ask) => ask === "chat.messages")).toHaveLength(1);
});

test("back from the background, the conversation reads what it missed", async () => {
  let asks: string[] = [];
  const { state } = await openChat({ server: (api) => (asks = watch(api)) });
  await moveTo({ app: "background" });
  asks.length = 0;
  state.messages.push(message({ body: "said meanwhile" }));
  const before = sockets.length;
  await moveTo({ app: "active" });
  expect(sockets.length).toBe(before + 1);
  expect(words()).not.toContain("said meanwhile");
  await connect(ENG_ID);
  await pass(100);
  expect(words()).toContain("said meanwhile");
  // What the lists beside it say, too.
  expect(asks).toContain("chat.channels");
  expect(asks).toContain("dms.list");
});

test("closed, a conversation counts as out of date: opened again at once, it reads what came meanwhile", async () => {
  const state = seedState();
  let turn = (_open: boolean) => {};
  function Place() {
    const [open, setOpen] = useState(true);
    turn = setOpen;
    return open ? <ChatScreen channelId={ENG_ID} /> : null;
  }
  sockets.length = 0;
  await show(
    <QueryClientProvider client={createQueryClient()}>
      <RealtimeProvider>
        <Place />
      </RealtimeProvider>
    </QueryClientProvider>,
    { state },
  );
  await pass();
  await connect(ENG_ID);
  await act(async () => turn(false));
  state.messages.push(message({ body: "said meanwhile" }));
  await act(async () => turn(true));
  await pass(100);
  expect(words()).toContain("said meanwhile");
});

describe('an agent\'s "thinking…" under my message', () => {
  function withAda() {
    const state = seedState();
    return { state, dm: seedDm(state, { type: "agent", id: ADA_ID }) };
  }
  const hold = (state: FakeState) => {
    let answer = () => {};
    state.holdPosts = new Promise((done) => {
      answer = done;
    });
    return () => answer();
  };
  const ended = (channelId: string) =>
    ({
      type: "run.finished",
      channelId,
      threadId: `m-${channelId}`,
      runId: "r-9",
      agentId: ADA_ID,
      status: "done",
    }) as ChannelEvent;

  test.each([true, false])(
    "comes with it, before the server answers, and stays as the server's copy takes its place (over the socket first: %p)",
    async (socketFirst) => {
      const { state, dm } = withAda();
      const answer = hold(state);
      await openChat({ state, channelId: dm });
      await say("hello there");
      expect(thinking()).toBe(1);
      if (socketFirst) {
        const { clientId } = (asked(state, "chat.post")[0] as unknown[])[2] as { clientId: string };
        const me = { type: "person" as const, id: state.me?.user.id ?? "" };
        const copy = message({ id: `srv-${clientId}`, clientId, channelId: dm, body: "hello there", author: me });
        await live(dm, { type: "message.created", channelId: dm, messageId: copy.id, message: copy } as ChannelEvent);
        expect(thinking()).toBe(1);
      }
      answer();
      await pass();
      expect(thinking()).toBe(1);
    },
  );

  test("is not said twice of one at work here already, whether the phone knew it or the server says so", async () => {
    const { state, dm } = withAda();
    state.activeRuns = { [dm]: [running(dm)] };
    hold(state);
    await openChat({ state, channelId: dm });
    expect(thinking()).toBe(1);
    await say("hello there");
    expect(thinking()).toBe(1);
    // That work over, nothing is left thinking about my message; a moment later not even its line, on its way out.
    await live(dm, ended(dm));
    expect(thinking()).toBe(0);
    await pass(700);
    expect(words()).not.toMatch(/thinking…/i);

    const later = withAda();
    const answer = hold(later.state);
    await openChat({
      state: later.state,
      channelId: later.dm,
      server: (api) => {
        const post = api.chat.post.bind(api.chat);
        api.chat.post = async (...args) => ({ ...(await post(...args)), meta: { steeredRunIds: ["r-9"] } });
      },
    });
    await say("hello there");
    const { runId, agentId, channelId } = running(later.dm);
    await live(channelId, {
      type: "agent.run",
      channelId,
      threadId: `m-${channelId}`,
      runId,
      agentId,
      status: "running",
      startedAt: new Date(Date.now() - 60_000).toISOString(),
    } as ChannelEvent);
    expect(thinking()).toBe(1);
    answer();
    await pass();
    expect(thinking()).toBe(0);
  });

  test("comes over the line of that agent's work that failed: my message starts work of its own", async () => {
    const { state, dm } = withAda();
    state.activeRuns = { [dm]: [running(dm)] };
    hold(state);
    await openChat({ state, channelId: dm });
    await live(dm, { ...ended(dm), status: "failed", error: "It broke" } as ChannelEvent);
    expect(thinking()).toBe(0);
    await say("hello there");
    expect(thinking()).toBe(1);
  });

  test("goes when the message was never sent", async () => {
    const { state, dm } = withAda();
    state.failPosts = new ApiError(403, "forbidden", "No");
    await openChat({ state, channelId: dm });
    await say("hello there");
    expect([words().includes("Not sent"), thinking()]).toEqual([true, 0]);
  });
});

test("in a thread, that agent thinks there, and there it stops", async () => {
  const state = seedState();
  const dm = seedDm(state, { type: "agent", id: ADA_ID });
  const root = `m-${dm}`;
  await openChat({ state, channelId: dm, threadId: root });
  await say("hello there");
  expect(thinking()).toBe(1);
  await toMe({
    type: "agent.unavailable",
    agentId: ADA_ID,
    channelId: dm,
    threadId: root,
    messageId: state.messages.at(-1)?.id ?? "",
    text: "As the server says it",
    code: "audience.nobody",
  } as never);
  expect(thinking()).toBe(0);
});

test("an agent my message named that won't answer me: a line in my language, and it isn't thinking any more", async () => {
  const state = seedState();
  const dm = seedDm(state, { type: "agent", id: ADA_ID });
  await openChat({ state, channelId: dm });
  await say("hello there");
  expect(thinking()).toBe(1);
  const mine = state.messages.at(-1);
  await toMe({
    type: "agent.unavailable",
    agentId: ADA_ID,
    channelId: "elsewhere",
    threadId: null,
    messageId: mine?.id ?? "",
    text: "As the server says it",
    code: "audience.nobody",
  } as never);
  expect(thinking()).toBe(1);
  await toMe({
    type: "agent.unavailable",
    agentId: ADA_ID,
    channelId: dm,
    threadId: null,
    messageId: mine?.id ?? "",
    text: "As the server says it",
    code: "audience.nobody",
  } as never);
  expect(thinking()).toBe(0);
  expect(words()).toContain("Ada isn't replying to anyone right now.");
  expect(words()).not.toContain("As the server says it");
});

test("work in the background whose card is further up: the conversation still ends on who is at it", async () => {
  const state = seedState();
  const ada = { type: "agent", id: ADA_ID } as const;
  const card = message({ id: "m-card", author: ada, body: "On it." });
  card.longWork = longWork({ agentId: ADA_ID, channelId: ENG_ID, anchorMessageId: card.id });
  state.messages.push(card);
  await openChat({ state });
  expect(on().queryByText("working…")).toBeNull();
  state.messages.push(message({ body: "Thanks" }));
  await openChat({ state });
  expect(on().getByText("working…")).toBeTruthy();
});

test("kept from agents in this channel: said over the field when I send, then under my message, never twice", async () => {
  const state = seedState();
  const channel = state.channels.find((c) => c.id === ENG_ID);
  if (channel) channel.can = { post: true, callAgents: false, manage: false };
  await openChat({ state });
  const mine = message({
    author: { type: "person", id: "u-walter" },
    body: "@ada look?",
    mentionedAgentIds: [ADA_ID],
  });
  state.messages.push(mine);
  await live(ENG_ID, { type: "message.created", channelId: ENG_ID, message: mine } as never);
  await toMe({
    type: "agent.unavailable",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: mine.id,
    text: "As the server says it",
    code: "channel.agents_denied",
  } as never);
  const said = () => words().split("You can't call agents in this channel").length - 1;
  expect(said()).toBe(1);
  const receipts = { seenBy: [], pickedBy: [], handled: [], blocked: [ADA_ID] };
  state.messages.splice(-1, 1, { ...mine, receipts }, message({ body: "said meanwhile" }));
  await moveTo({ app: "background" });
  await moveTo({ app: "active" });
  await connect(ENG_ID);
  await pass(100);
  expect(words()).toContain("said meanwhile");
  expect(said()).toBe(1);
});

test("an agent at work: one line with its step and the one stop, its name where the bar doesn't say it; Send held stops it too", async () => {
  const state = seedState();
  const dm = seedDm(state, { type: "agent", id: ADA_ID });
  await openChat({ state, channelId: dm });
  await type(/^Message/, "nobody at work");
  const hint = () => pressable("Send")?.getAttribute("aria-description");
  expect(hint()).toBeNull();

  state.activeRuns = { [dm]: [running(dm, { createdAt: new Date(Date.now() - 76_000).toISOString() })] };
  await openChat({ state, channelId: dm });
  const stops = () => controls().filter((name) => name.startsWith("Stop"));
  expect(stops()).toEqual(["Stop · Ada"]);
  expect(on().getByText("Thinking…")).toBeTruthy();
  await type(/^Message/, "this instead");
  expect(stops()).toEqual(["Stop · Ada"]);
  expect(hint()).toMatch(/hold/i);
  await press("Stop · Ada");
  await pass();
  expect(asked(state, "agents.cancelRun").map(([, run]) => run)).toEqual(["r-9"]);

  state.activeRuns = { [ENG_ID]: [running(ENG_ID)] };
  await openChat({ state });
  // Short of room, the step gives way before the name, which keeps to one line and half of it.
  const step = on().getByText("thinking…");
  const line = [...above(step)].find((at) => at.textContent === "Adathinking…") as Element;
  const name = on(line as HTMLElement).getByText("Ada");
  expect([given.get(name)?.numberOfLines, styleOf(name).maxWidth]).toEqual([1, "50%"]);
  const holder = [...above(step)].find((at) => styleOf(at).flexShrink !== undefined) as Element;
  expect(styleOf(name).flexShrink).toBeLessThan(styleOf(holder).flexShrink);
});
