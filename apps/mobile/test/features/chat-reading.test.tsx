import { afterEach, describe, expect, test } from "bun:test";
import { type ApiClient, ApiError, useLeaveChannel } from "@agenteschat/client";
import { useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { meWithRole, withChatPrefs } from "../../../web/test/fake-api";
import {
  above,
  Before,
  connect,
  flickDown,
  layOut,
  live,
  message,
  moveTo,
  openChat,
  pass,
  sockets,
  toMe,
} from "../chat";
import { animate, chatList, given, keyboard, keys, now, scroll, styleOf, tell } from "../native";
import {
  asked,
  controls,
  ENG_ID,
  type FakeState,
  ORG_ID,
  on,
  phone,
  press,
  seedState,
  show,
  type,
  words,
} from "../render";

const { ChatScreen } = await import("../../src/features/chat/ChatScreen");
const { composerLift, listKeyboardRoom } = await import("../../src/features/chat/dock-height");
const { RealtimeProvider } = await import("../../src/providers/realtime");
const { useUserEvents } = await import("../../src/features/shared/userEvents");

/** What the app keeps over every screen: it hears my own news. */
function News() {
  useUserEvents();
  return null;
}

/** Not yet placed: a trace of it, no more. */
const HIDDEN = 0.05;
/** How much of the conversation shows: next to nothing until it is placed. */
const shown = () =>
  Math.min(
    ...[...above(on().getAllByText(/newest|Achei a causa/)[0] as Element)].map((at) => styleOf(at).opacity ?? 1),
  );
/** Where the list was sent, and how much of it showed then. */
const watchMoves = (then = () => {}) => {
  const { moves } = chatList;
  moves.push = (move) => {
    then();
    return Array.prototype.push.call(moves, { ...move, shown: shown() });
  };
};

/** The app's long timers wait for the test to let `ms` go by. */
const timers: { run: () => void; ms: number }[] = [];
const real = globalThis.setTimeout;
function holdTimers() {
  timers.length = 0;
  globalThis.setTimeout = ((run: () => void, ms = 0) =>
    ms >= 150 ? timers.push({ run, ms }) : real(run, ms)) as unknown as typeof setTimeout;
}
async function goBy(ms: number) {
  await act(async () => {
    for (const timer of timers.splice(0)) timer.ms <= ms ? timer.run() : timers.push(timer);
  });
  await pass();
}
afterEach(() => {
  globalThis.setTimeout = real;
});

/** The conversation's push ends: what is on screen starts counting as read. */
const slideOver = () => pass(950);
const reads = (state: FakeState) => [...asked(state, "dms.markRead"), ...asked(state, "reads.markThreadRead")];
const news = () => {
  const late = message({ id: `z-${Date.now()}`, body: "said just now" });
  return live(ENG_ID, { type: "message.created", channelId: ENG_ID, messageId: late.id, message: late } as never);
};

describe("what is on screen is read, and nothing else", () => {
  test.each([
    ["the app behind another one", { app: "background" }, { app: "active" }],
    ["a glance away", { app: "inactive" }, { app: "active" }],
    ["another screen over it", { focused: false }, { focused: true }],
  ])("%s: what comes waits, and is read on the way back", async (_, away, back) => {
    const { state } = await openChat();
    await slideOver();
    expect(reads(state)).toHaveLength(1);
    await moveTo(away);
    state.calls = [];
    await news();
    expect(reads(state)).toEqual([]);
    await moveTo(back);
    expect(reads(state).length).toBeGreaterThan(0);
  });

  test("a peek reads nothing, nor does one opened behind another app, a channel I only look at or an empty one", async () => {
    const peek = await openChat({ over: <Before set={() => Object.assign(now, { peeking: true })} /> });
    await slideOver();
    expect(words()).toContain("Achei a causa");
    expect(reads(peek.state)).toEqual([]);

    const behind = await openChat({ over: <Before set={() => Object.assign(now, { app: "background" })} /> });
    await slideOver();
    expect(reads(behind.state)).toEqual([]);

    const guest = seedState();
    for (const channel of guest.channels) channel.isMember = false;
    await openChat({ state: guest });
    await slideOver();
    expect(words()).toContain("Achei a causa");
    expect(reads(guest)).toEqual([]);

    const empty = seedState();
    empty.messages = [];
    await openChat({ state: empty });
    await slideOver();
    expect(reads(empty)).toEqual([]);
  });

  test("a thread marks itself read, not its conversation", async () => {
    const { state } = await openChat({ threadId: "m-1" });
    await slideOver();
    expect(asked(state, "reads.markThreadRead")).toHaveLength(1);
    expect(asked(state, "dms.markRead")).toEqual([]);
  });

  test("a reply in one of its threads, unread for me, reads the conversation again", async () => {
    const { state } = await openChat({ over: <News /> });
    await slideOver();
    state.calls = [];
    await toMe({ type: "channel.activity", channelId: ENG_ID, threadId: "m-1", dm: false } as never);
    expect(asked(state, "dms.markRead")).toHaveLength(1);
  });
});

describe("a public channel I'm not in", () => {
  const outside = (state: FakeState) => {
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (!eng) throw new Error("no channel");
    eng.isMember = false;
    return eng;
  };
  /** The server gives its messages to who is in it. */
  const membersRead = (state: FakeState) => (api: ApiClient) => {
    const read = api.chat.messages;
    api.chat.messages = async (...asks) => {
      if (!state.channels.find((c) => c.id === ENG_ID)?.isMember)
        throw new ApiError(404, "not_found", "Channel not found");
      return read(...asks);
    };
  };
  const toldToJoin = () => {
    expect(words()).toContain("You're not in this channel");
    expect(words()).toContain("Join to read the messages");
    expect(words()).not.toContain("Achei a causa");
    expect(words()).not.toContain("Messages show up here");
  };
  const joinIt = async (state: FakeState) => {
    await press("Join the channel");
    await pass();
    expect(asked(state, "chat.join")).toHaveLength(1);
    expect(words()).toContain("Achei a causa");
    expect(words()).not.toContain("You're not in this channel");
  };

  test("says so, never that it is empty; joined, its messages show", async () => {
    const state = seedState();
    meWithRole(state, ["post"]);
    outside(state);
    await openChat({ state, server: membersRead(state) });
    toldToJoin();
    await joinIt(state);
  });

  test("says so to who read it and left, over none of what they had read; joined again, it all shows", async () => {
    const state = seedState();
    meWithRole(state, ["post"]);
    let leave = async () => {};
    function Leaving() {
      const out = useLeaveChannel(ORG_ID);
      leave = () => out.mutateAsync(ENG_ID);
      return null;
    }
    await openChat({ state, server: membersRead(state), over: <Leaving /> });
    expect(words()).toContain("Achei a causa");
    await act(() => leave());
    // Long enough for a wait to show its shapes.
    await pass(300);
    toldToJoin();
    expect(on().queryByLabelText("Loading")).toBeNull();
    state.messages.push(message({ body: "said while I was out" }));
    await joinIt(state);
    expect(words()).toContain("said while I was out");
    expect(shown()).toBe(1);
  });

  test("an administrator reads it all the same: an empty one is empty, with nothing to join for", async () => {
    const state = seedState();
    state.messages = [];
    outside(state);
    await openChat({ state });
    expect(words()).toContain("Messages show up here");
    expect(words()).not.toContain("Join to read the messages");
  });
});

describe("older messages", () => {
  const many = () => {
    const state = seedState();
    state.messages = Array.from({ length: 130 }, (_, i) => message({ body: `line ${i} of the talk` }));
    return state;
  };
  /** The row above the oldest message, by the words or the wheel in it. */
  const heightOver = (el: Element) => [...above(el)].map((at) => styleOf(at).height).find((h) => typeof h === "number");

  test("a page that didn't come is not the start: the row says so and asks again, only at a press", async () => {
    let answer: "fails" | "comes" = "fails";
    let asks = 0;
    let go = () => {};
    await openChat({
      state: many(),
      server: (api) => {
        const read = api.chat.messages.bind(api.chat);
        api.chat.messages = async (...args) => {
          if (!args[2]?.before) return read(...args);
          asks++;
          await new Promise<void>((done) => {
            go = done;
          });
          if (answer === "fails") throw new ApiError(503, "unavailable", "No");
          return read(...args);
        };
      },
    });
    const offered = () => controls().some((name) => name.endsWith("Try again"));
    const reachTop = async () => {
      await act(async () => chatList.props.onStartReached());
      await pass();
    };
    expect(words()).not.toContain("line 5 of");
    // Waiting or loading, it is as tall: a page starting to load moves nothing.
    const waiting = [...document.querySelectorAll("div:empty")].map((at) => styleOf(at).height);
    await reachTop();
    const height = heightOver(on().getByLabelText("Loading messages"));
    expect(height).toBeGreaterThan(0);
    expect(waiting).toContain(height);
    expect(asks).toBe(1);
    go();
    await pass();
    expect(offered()).toBe(true);
    // The list asks at every layout: none of those goes out while the row waits for a press.
    await reachTop();
    expect(asks).toBe(1);
    answer = "comes";
    await press(/Try again$/);
    await pass();
    expect([asks, offered()]).toEqual([2, false]);
    go();
    await pass();
    expect(words()).toContain("line 5 of");
  });
});

describe("opening", () => {
  /** Ten messages, the last four written after I last read, the first of those mine, from another device. */
  function unread() {
    const state = seedState();
    const mine = { author: { type: "person" as const, id: state.me?.user.id ?? "" } };
    state.messages = Array.from({ length: 10 }, (_, i) =>
      message({ body: i === 9 ? "the newest" : `line ${i}`, ...(i === 6 ? mine : {}) }),
    );
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) Object.assign(eng, { unreadCount: 4, lastReadAt: state.messages[5]?.createdAt });
    return state;
  }
  const never = () => new Promise<never>(() => {});

  test("at the first message I didn't read: its line under the bar, once, with no glide, and nothing shows before", async () => {
    // Short of its end, and ready as it is sent to the line: neither shows it early nor takes it anywhere else.
    const busy = () => {
      chatList.gap = 40;
      chatList.ready = false;
      watchMoves(() => chatList.props.onReady());
    };
    await openChat({ state: unread(), over: <Before set={busy} /> });
    await pass();
    const { data, scrollIndicatorInsets } = chatList.props;
    const [to, ...more] = chatList.moves;
    expect(more).toEqual([]);
    expect(to).toMatchObject({ to: "index", animated: false, viewPosition: 0 });
    expect(data[to?.index].key).toBe("unseen-divider");
    expect(data[to?.index + 1].message.body).toBe("line 7");
    expect(to?.viewOffset).toBeGreaterThanOrEqual(scrollIndicatorInsets.top);
    expect([to?.shown, shown()]).toEqual([HIDDEN, 1]);
  });

  test("ready before the message it goes to came, it waits for it out of sight", async () => {
    const state = unread();
    const newer = state.messages.splice(6);
    await openTwice(
      {},
      {
        state,
        between: () => {
          state.messages.push(...newer);
          chatList.moves.splice(0);
          watchMoves();
        },
      },
    );
    await pass();
    expect(chatList.moves.map((move) => move.shown)).toEqual([HIDDEN]);
    expect(shown()).toBe(1);
  });

  test("not when it was opened at a message, or for its latest", async () => {
    const lines = () => chatList.props.data.filter((row: { key: string }) => row.key === "unseen-divider");
    const state = unread();
    const short = () => void Object.assign(chatList, { gap: 40, moves: [] });
    await openTwice({ focusId: state.messages[1]?.id ?? null }, { state, between: short });
    expect(lines()).toEqual([]);
    expect(chatList.moves.map((move) => chatList.props.data[move.index]?.message?.body)).toEqual(["line 1"]);
    await openTwice({ openAtEnd: true }, { state: unread(), between: () => void chatList.moves.splice(0) });
    expect([lines(), chatList.moves, shown()]).toEqual([[], [], 1]);
  });

  test("the round button from far up lands a screen above the end and glides only that; a drag meanwhile wins", async () => {
    const far = () => void Object.assign(chatList, { gap: 5000 });
    const pressed = async (landed = () => {}) => {
      await openChat({ state: unread(), over: <Before set={far} /> });
      await act(async () => {
        tell("reduceMotionChanged", false);
        chatList.props.onScroll({ nativeEvent: {} });
      });
      chatList.moves.splice(0);
      watchMoves(landed);
      await press(/^Go to the latest messages/);
      await pass();
      return chatList.moves.map(({ to, animated }) => [to, animated]);
    };
    const jump = ["offset", false];
    expect(await pressed()).toEqual([jump, ["end", true]]);
    expect(await pressed(() => chatList.props.onScrollBeginDrag())).toEqual([jump]);
  });

  test("at its latest for who chose that: no line, and nothing goes to one", async () => {
    await openChat({ state: withChatPrefs(unread(), { openAt: "latest" }) });
    await pass();
    expect(chatList.props.data.map((row: { key: string }) => row.key)).not.toContain("unseen-divider");
    expect([chatList.moves, shown()]).toEqual([[], 1]);
  });

  test("at its end, it shows once there: a list still short of it is taken down, frame after frame, out of sight", async () => {
    const short = () => {
      holdTimers();
      watchMoves();
      chatList.gap = 40;
    };
    await openChat({ over: <Before set={short} /> });
    const placing = [HIDDEN, HIDDEN, HIDDEN].map((at) => ({ to: "end", animated: false, shown: at }));
    expect(chatList.moves.map((move) => ({ ...move }))).toEqual(placing);
    expect(shown()).toBe(1);
    // Once.
    await goBy(1000);
    expect(chatList.moves).toHaveLength(3);
  });

  test("it waits a little for the rows read beside the messages, never long; and shows whatever the list says", async () => {
    const slow = {
      over: <Before set={holdTimers} />,
      server: (api: ApiClient) => void Object.assign(api.agents, { consultations: never }),
    };
    await openChat(slow);
    expect(shown()).toBe(HIDDEN);
    await goBy(250);
    expect(shown()).toBe(1);
    await openChat({ ...slow, server: (api) => void Object.assign(api.threads, { inChannel: never }) });
    expect(shown()).toBe(HIDDEN);
    await goBy(250);
    expect(shown()).toBe(1);

    const mute = () => {
      holdTimers();
      chatList.ready = false;
    };
    await openChat({ over: <Before set={mute} /> });
    await goBy(250);
    expect(shown()).toBe(HIDDEN);
    await goBy(1000);
    expect(shown()).toBe(1);
  });
});

/** The conversation, or nothing of it, as the person comes and goes: what the phone read of it stays. */
async function openTwice(
  second: Partial<Parameters<typeof ChatScreen>[0]>,
  {
    state,
    server,
    between = () => {},
  }: { state: FakeState; server?: (api: ApiClient) => void; between?: (api: ApiClient) => void },
) {
  let go = (_props: typeof second | null) => {};
  function Place() {
    const [props, setProps] = useState<typeof second | null>({ threadId: second.threadId ?? null });
    go = setProps;
    return props ? <ChatScreen channelId={ENG_ID} {...props} /> : null;
  }
  sockets.length = 0;
  const { api } = await show(
    <RealtimeProvider>
      <Place />
    </RealtimeProvider>,
    { state, ...(server ? { server } : {}) },
  );
  await pass();
  await connect(ENG_ID);
  await act(async () => go(null));
  between(api);
  await act(async () => go(second));
  await pass();
}

describe("a message gone to that isn't among those here", () => {
  const GONE = /isn't available/;
  /** The next reads of the conversation's own messages wait for `come`. */
  function holdRefresh(api: ApiClient) {
    const reads: { come: () => void }[] = [];
    const messages = api.chat.messages.bind(api.chat);
    api.chat.messages = async (...args) => {
      if (!args[2]?.around)
        await new Promise<void>((come) => {
          reads.push({ come });
        });
      return messages(...args);
    };
    return async () => {
      for (const read of reads.splice(0)) read.come();
      await pass(150);
    };
  }

  test("is said gone only once the page kept here was read again", async () => {
    let refresh = async () => {};
    for (const [late, gone] of [
      [message({ id: "m-late", body: "the late one" }), false],
      [null, true],
    ] as const) {
      const state = seedState();
      await openTwice(
        { focusId: "m-late" },
        {
          state,
          between: (api) => {
            refresh = holdRefresh(api);
            const messages = api.chat.messages;
            // The page around it, read before it landed there.
            api.chat.messages = async (...args) => (args[2]?.around ? state.messages.slice(0, 1) : messages(...args));
            if (late) state.messages.push(late);
          },
        },
      );
      expect(words()).not.toMatch(GONE);
      await refresh();
      expect([words().includes("the late one"), GONE.test(words())]).toEqual([!gone, gone]);
    }
  });

  test("in a thread, waits the same way before it is looked for in the conversation", async () => {
    const state = seedState();
    let refresh = async () => {};
    const around: unknown[] = [];
    await openTwice(
      { threadId: "m-1", focusId: "m-late" },
      {
        state,
        between: (api) => {
          refresh = holdRefresh(api);
          const messages = api.chat.messages;
          api.chat.messages = async (...args) => {
            if (args[2]?.around) around.push(args[2].around);
            return messages(...args);
          };
          state.messages.push(message({ id: "m-late", threadId: "m-1", body: "the late one" }));
        },
      },
    );
    expect(around).toEqual([]);
    await refresh();
    expect([words().includes("the late one"), around, phone.opened]).toEqual([true, [], []]);
  });

  test("is quiet where the app itself went there: an unread thread whose first message the conversation never draws", async () => {
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) Object.assign(eng, { unreadCount: 1, lastReadAt: new Date().toISOString() });
    const server = (api: ApiClient, id: string) => {
      const list = api.threads.inChannel.bind(api.threads);
      api.threads.inChannel = async (...args) => {
        const page = await list(...args);
        const last = { ...message(), createdAt: new Date(Date.now() + 60_000).toISOString() };
        return { ...page, threads: [{ ...page.threads[0], id, channelId: ENG_ID, lastMessage: last } as never] };
      };
    };
    const hidden = { id: "m-hidden", meta: { notice: { kind: "work_check_in", text: "still on it" } } };
    state.messages.push(message(hidden));
    await openChat({ state, server: (api) => server(api, "m-hidden") });
    await pass(150);
    expect(chatList.moves.at(-1)?.to).toBe("end");
    expect(words()).not.toMatch(GONE);
    // One older than the latest page is not gone to: the conversation stays at its end.
    await openChat({ state, server: (api) => server(api, "m-weeks-old") });
    await pass(150);
    expect(chatList.moves).toEqual([]);
    // One that is drawn comes into view.
    await openChat({ state, server: (api) => server(api, "m-1") });
    await pass(150);
    expect(chatList.props.data[chatList.moves.at(-1)?.index].message.id).toBe("m-1");
  });
});

test("a conversation the phone holds shows at once, whatever is still read beside it", async () => {
  const never = () => new Promise<never>(() => {});
  const server = (api: ApiClient) => {
    api.agents.consultations = never;
    api.threads.inChannel = never;
  };
  await openTwice({}, { state: seedState(), server, between: holdTimers });
  expect(shown()).toBe(1);
});

test("a drag right after a send takes the conversation back from its glide, the keyboard's room with it", async () => {
  await openChat();
  await act(async () => tell("reduceMotionChanged", false));
  await type(/^Message/, "hello");
  await press("Send");
  await pass(60);
  expect(chatList.props.freeze.get()).toBe(true);
  await act(async () => chatList.props.onScrollBeginDrag());
  expect(chatList.props.freeze.get()).toBe(false);
});

describe("under a sheet the conversation ignores the keyboard", () => {
  const frozen = () => chatList.props.freeze.get();
  const keyboardGone = () => act(async () => tell("keyboardDidHide"));
  const open = async () => {
    await press(/See who is here/, { hold: 500 });
    await pass();
  };

  test("at once; a moment after it closes, no more", async () => {
    await openChat();
    expect(frozen()).toBe(false);
    await open();
    expect(frozen()).toBe(true);
    await flickDown();
    await pass(500);
    expect(frozen()).toBe(false);
  });

  test("only once a keyboard that was up has gone, taking its room with it", async () => {
    await openChat();
    await moveTo({ keyboard: true });
    await open();
    expect(frozen()).toBe(false);
    await keyboardGone();
    expect(frozen()).toBe(true);
    await flickDown();
    await pass(500);
    // The sheet gone first: nothing is left to hold.
    await moveTo({ keyboard: true });
    await open();
    await flickDown();
    await keyboardGone();
    expect(frozen()).toBe(false);
    await pass(500);
    // Nor is there without a sheet.
    await keyboardGone();
    expect(frozen()).toBe(false);
  });
});

describe("the conversation's end stays where the composer starts", () => {
  /** How high the dock rides, and how high the list's room for the same keyboard holds the conversation's end. */
  let room = 0;
  let open = 0;
  function places() {
    const sticky = [...document.querySelectorAll("div")].map((at) => given.get(at)).find((at) => at?.offset?.opened);
    const lift = sticky?.offset.opened;
    expect(chatList.props.keyboardOffset).toBe(lift);
    const end = chatList.props.contentInsetEndAdjustment.get();
    return {
      dock: composerLift(Number(keyboard.height.get()), Number(keyboard.progress.get()), lift),
      list: listKeyboardRoom(room, open, lift) + end,
    };
  }
  /** The keyboard moves to `height` as the system says it will; the list's own room takes that height with it. */
  async function slide(height: number) {
    open = Math.max(open, height);
    await act(async () => keys("onStart", height, height ? 1 : 0));
    room = height;
    expect(chatList.props.contentInsetEndAdjustment.get()).toBe(box);
    await act(async () => keys("onEnd", height, height ? 1 : 0));
  }
  const guide = (height: number) => act(async () => keys("onInteractive", height, height / open));
  /** The dock's own height, at rest. */
  let box = 0;
  const ends = () => {
    const { dock, list } = places();
    return Math.round((list - box - dock) * 100) / 100;
  };
  async function rest() {
    room = 0;
    open = 0;
    await openChat();
    const field = on().getByLabelText(/^Message/, { selector: "textarea" });
    box = 66;
    for (const at of above(field)) if (given.get(at)?.collapsable === false) act(() => layOut(at, { height: box }));
    await act(async () => animate());
  }

  test("from its first drawing, before anything is laid out", async () => {
    await openChat();
    expect(chatList.firstEnd).toBeGreaterThan(0);
  });

  test("as the keyboard comes, loses its row of suggestions with no word from the system, and goes", async () => {
    await rest();
    await slide(360);
    expect(places().dock).toBeGreaterThan(300);
    expect(ends()).toBe(0);
    await guide(320);
    expect(ends()).toBe(0);
    await slide(0);
    expect([places().dock, ends()]).toEqual([0, 0]);
  });

  test("dragged down with the finger, the keys take the dock and leave the conversation still until they land", async () => {
    await rest();
    await slide(360);
    const before = places().list;
    await act(async () => chatList.props.onScrollBeginDrag());
    await guide(200);
    expect(places().list).toBe(before);
    await act(async () => chatList.props.onScrollEndDrag());
    await guide(180);
    expect(places().list).toBe(before);
    await slide(0);
    expect(ends()).toBe(0);
    // A drag that moved no key holds nothing after it.
    await slide(360);
    await act(async () => {
      chatList.props.onScrollBeginDrag();
      chatList.props.onScrollEndDrag();
    });
    await guide(320);
    expect(ends()).toBe(0);
  });

  test("a keyboard the system says is gone holds nothing up, unless it comes right back", async () => {
    await rest();
    await slide(360);
    await guide(40);
    await act(async () => {
      tell("keyboardDidHide");
      tell("keyboardWillShow");
    });
    await pass(150);
    expect(places().dock).toBeGreaterThan(0);
    await act(async () => tell("keyboardDidHide"));
    await pass(150);
    await act(async () => animate());
    expect([places().dock, ends()]).toEqual([0, 0]);
  });

  test("under a sheet nothing of the list moves, and the sheet gone it is where the dock is", async () => {
    await rest();
    await press(/See who is here/, { hold: 500 });
    await pass();
    const before = places().list;
    await act(async () => keys("onStart", 360, 1));
    await act(async () => keys("onEnd", 360, 1));
    open = 360;
    await guide(320);
    expect(places().list).toBe(before);
    await flickDown();
    await pass(500);
    room = 360;
    await act(async () => animate());
    expect(ends()).toBe(0);
  });

  test("a keyboard starting to move for a sheet leaves the list where the last one had it", async () => {
    await rest();
    await slide(360);
    await guide(320);
    await press(/See who is here/, { hold: 500 });
    await pass();
    const before = places().list;
    await act(async () => keys("onStart", 300, 1));
    expect(places().list).toBe(before);
  });
});

test("pulled past its last message, the agent peeks out from behind the dock and goes back with the pull", async () => {
  await openChat();
  await slideOver();
  const face = () => {
    const at = [...document.querySelectorAll('[aria-hidden="true"] *')].find(
      (el) => styleOf(el).transform?.[0]?.translateY,
    );
    return styleOf(at as Element).opacity;
  };
  let heard = 0;
  const event = (eventName: string, y: number) =>
    act(async () => {
      heard = scroll({
        eventName,
        contentOffset: { y },
        contentSize: { height: 2000 },
        layoutMeasurement: { height: 800 },
        contentInset: { top: 0, bottom: 120 },
      });
    });
  await event("onScroll", 1320);
  expect(face()).toBe(0);
  await event("onScrollBeginDrag", 1320);
  await event("onScroll", 1380);
  expect(face()).toBe(1);
  await event("onScrollEndDrag", 1380);
  await event("onScroll", 1320);
  expect(face()).toBe(0);
  // Let go, a bounce brings nobody up.
  await event("onScroll", 1380);
  expect([face(), heard]).toEqual([0, 1]);
  await show(null);
  await event("onScroll", 1380);
  expect(heard).toBe(0);
});
