import { describe, expect, spyOn, test } from "bun:test";
import type { ApiClient, Message, MessagePin } from "@agenteschat/client";
import type { ChatPrefs } from "@agenteschat/client/lib/chat-look";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { seedDm, withChatPrefs } from "../../../web/test/fake-api";
import { above, drag, heldOnGlide, layOut, message, openChat, pansOf, pass, rest, say, withHold } from "../chat";
import { canvases, chatList, given, holdsUnder, places, styleOf } from "../native";
import {
  ADA_ID,
  controls,
  ENG_ID,
  type FakeState,
  on,
  phone,
  press,
  pressable,
  seedState,
  show,
  toPress,
  until,
  words,
} from "../render";

const { BackHandler } = await import("react-native");
const { HoldMenu } = await import("../../src/features/chat/hold/HoldMenu");
const { SpecBlock } = await import("../../src/features/blocks/SpecBlock");
const { UNDRAWN } = await import("../../src/ui/palette");

const GIF = { media: { kind: "gif", provider: "giphy", id: "g1", title: "a cat waves", width: 200, height: 100 } };
const VOICE = { voice: { clipId: "c1", durationMs: 3000, peaks: [0.1, 0.5] } };
/** A server that pins a message, once `asked` lets it. */
const pinning = (state: FakeState, asked?: () => Promise<void>) => (api: ApiClient) => {
  const pins: MessagePin[] = [];
  const pin = async (_orgId: string, channelId: string, messageId: string) => {
    await asked?.();
    const m = state.messages.find((x) => x.id === messageId) as Message;
    m.pinned = true;
    pins.push({ messageId, channelId, threadId: null, pinnedByUserId: null, pinnedAt: m.createdAt, message: m });
    return pins[0] as MessagePin;
  };
  const unpin = async (_orgId: string, _channelId: string, messageId: string) => {
    for (const m of state.messages) if (m.id === messageId) m.pinned = false;
    pins.splice(0, pins.length, ...pins.filter((x) => x.messageId !== messageId));
  };
  api.pins = { list: async () => [...pins], pin, unpin };
};
const mine = (state: FakeState) => ({ type: "person" as const, id: state.me?.user.id ?? "" });
const said = (text: string) => on().getAllByText(text)[0] as HTMLElement;

const seen = (el: Element) => {
  for (const at of above(el)) if (styleOf(at).opacity === 0 || styleOf(at).color === UNDRAWN) return false;
  return true;
};
/** How far its row slid with the pull. */
const slid = (el: Element) => {
  let x = 0;
  for (const at of above(el)) for (const move of styleOf(at).transform ?? []) x += move.translateX ?? 0;
  return x;
};
/** The times a person sees, each message's own. */
const times = () =>
  on()
    .queryAllByText(/^\s*\d+:\d\d PM\s*$/)
    .filter(seen)
    .map((el) => el.textContent?.trim());
const timeOf = (m: Message) =>
  new Date(m.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/, " ");

describe("the time of each message", () => {
  function talk(prefs: ChatPrefs) {
    const state = withChatPrefs(seedState(), prefs);
    const author = mine(state);
    state.messages = [
      message({ body: "words of João" }),
      message({ body: "said by João", meta: VOICE }),
      message({ body: "my words", author }),
      message({ body: "", author, meta: GIF }),
      message({ body: "said by me", author, meta: VOICE }),
    ];
    return { state, all: state.messages.map(timeOf) };
  }

  test("in bubbles, words hold theirs; a pull to the left shows the others', their row out of its way", async () => {
    const { state, all } = talk({ channelStyle: "bubbles" });
    await openChat({ state });
    expect(times()).toEqual([all[0], all[2]]);
    const pull = await drag(said("words of João"), -80);
    expect(times()).toEqual(all);
    const [mineBy] = [on().getByText("GIF"), said("said by me")].map(slid) as [number, number];
    expect(mineBy).toBeLessThan(-60);
    expect(["words of João", "my words", "said by me"].map((text) => slid(said(text)))).toEqual([0, 0, mineBy]);
    // João's moves, his face with it, only when his bubble leaves the time no room.
    const his = said("said by João");
    const [bubble, area] = [...above(his)].filter((at) => given.get(at)?.onLayout) as [Element, Element];
    layOut(area, { width: 300 });
    layOut(bubble, { width: 300 });
    expect(slid(his)).toBeLessThan(-20);
    layOut(bubble, { width: 100 });
    expect(slid(his)).toBe(0);
    await pull?.lift();
    expect(times()).toEqual([all[0], all[2]]);
  });

  test.each([
    ["a GIF", GIF],
    ["a sticker", { media: { kind: "sticker", agentId: ADA_ID, mood: "wave" } }],
    ["a file", { artifacts: [{ id: "file-1", version: 1, title: "plan.pdf", kind: "file" }] }],
  ])("in bubbles, %s someone sent holds its time once, with words and without", async (_what, meta) => {
    const state = withChatPrefs(seedState(), { channelStyle: "bubbles" });
    state.messages = [
      message({ body: "words of João" }),
      message({ body: "", meta }),
      message({ body: "both at once", meta }),
    ];
    const all = state.messages.map(timeOf);
    await openChat({ state });
    expect(times()).toEqual(all);
    await drag(said("words of João"), -80);
    expect(times()).toEqual(all);
  });

  test("in compact rows, a pull shows every one, and every row slides over for it", async () => {
    const { state, all } = talk({ channelStyle: "compact" });
    await openChat({ state });
    expect(times()).toEqual([]);
    await drag(said("words of João"), -80);
    expect(times()).toEqual(all);
    const moved = [said("words of João"), said("said by João"), said("my words"), on().getByText("GIF")].map(slid);
    expect(new Set(moved)).toEqual(new Set([Math.min(...moved)]));
    expect(moved[0]).toBeLessThan(-60);
    // A face goes with its words.
    expect(slid(on().getAllByText("J").at(-1) as Element)).toBe(moved[0] as number);
  });

  test.each(["left", "comfortable"] as const)(
    "%s rows say a turn's by its name; a pull shows the ones said within it too",
    async (channelStyle) => {
      const { state, all } = talk({ channelStyle });
      await openChat({ state });
      expect(times()).toContain(all[0] as string);
      expect(times()).not.toContain(all[1] as string);
      const pull = await drag(said("words of João"), -80);
      expect(new Set(times())).toEqual(new Set(all));
      await pull?.lift();
      expect(times()).not.toContain(all[1] as string);
    },
  );
});

describe("the mark of who read a message", () => {
  /** The DM with João, my last message there read by him. */
  async function readByJoao(prefs: ChatPrefs, last: Partial<Message> = { body: "my words" }) {
    const state = withChatPrefs(seedState(), prefs);
    const dm = seedDm(state, { type: "person", id: "u-joao" });
    const sent = (over: Partial<Message>) => message({ channelId: dm, author: mine(state), ...over });
    state.messages.push(sent({ body: "sent before it" }), sent(last));
    await openChat({
      state,
      channelId: dm,
      server: (api) => {
        api.dms.reads = async () => [{ userId: "u-joao", lastReadAt: new Date().toISOString() }];
      },
    });
    const mark = on().getByRole("button", { name: /Seen/ });
    // The one at rest; where the words hold none, the one a pull shows.
    const said = on().getAllByText(timeOf(state.messages.at(-1) as Message));
    return { mark, time: (said.filter(seen).at(-1) ?? said.at(-1)) as Element };
  }
  const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  test("under my turn: after the time, in a line already as tall as it, with no words of its own", async () => {
    const { mark, time } = await readByJoao({ dmStyle: "comfortable" });
    const line = time.parentElement as Element;
    expect([line.contains(mark), follows(time, mark)]).toEqual([true, true]);
    expect(styleOf(line).minHeight).toBeGreaterThanOrEqual(styleOf(mark).height);
    expect(words()).not.toContain("Seen");
    // Each of my bubbles in the turn has the one shape.
    const corners = ["sent before it", "my words"].map((text) => {
      for (const at of above(said(text)))
        if (styleOf(at).borderTopRightRadius !== undefined) return styleOf(at).borderTopRightRadius;
      return "none";
    });
    expect(corners[0]).toBe(corners[1] as number);
  });

  test.each([
    ["words", { body: "my words" }],
    ["a GIF", { body: "", meta: GIF }],
  ])("in bubbles, beside the time of %s", async (_what, last) => {
    const { mark, time } = await readByJoao({ dmStyle: "bubbles" }, last);
    expect([time.parentElement?.contains(mark), follows(time, mark)]).toEqual([true, true]);
  });

  test("on someone else's message: over room their name's line keeps, so it wraps nothing", async () => {
    const state = withChatPrefs(seedState(), { channelStyle: "left" });
    const receipts = { seenBy: [ADA_ID], pickedBy: [ADA_ID], handled: [{ agentId: ADA_ID, status: "done" as const }] };
    state.messages = [message({ body: "words of João", receipts })];
    await openChat({ state });
    const mark = toPress("Ada answered");
    const at = [...above(mark)].find((el) => styleOf(el).position === "absolute") as Element;
    // The widest mark: a face, its gap, a small mark.
    expect(styleOf(at.parentElement as Element).paddingRight).toBeGreaterThanOrEqual(16 + 4 + 12);
  });
});

test("what a routine left in a DM's bubbles, which name nobody, is named over its words and opens the routine", async () => {
  const state = withChatPrefs(seedState(), { dmStyle: "bubbles" });
  const dm = seedDm(state, { type: "agent", id: ADA_ID });
  const author = { type: "agent" as const, id: ADA_ID };
  state.messages = [
    message({ channelId: dm, author, body: "all quiet", meta: { routine: { id: "r-1", name: "Morning check" } } }),
  ];
  await openChat({ state, channelId: dm });
  // However long its name, it ends in "…" on that line, over the words.
  const name = said("Morning check");
  expect(given.get(name)?.numberOfLines).toBe(1);
  const line = [...above(name)].findIndex((at) => styleOf(at).flexWrap === "wrap");
  const shrinks = [...above(name)]
    .slice(0, line)
    .filter((at) => given.has(at))
    .map((at) => styleOf(at).flexShrink);
  expect(new Set(shrinks)).toEqual(new Set([1]));
  await press(/Morning check/);
  expect(JSON.stringify(phone.opened)).toContain("r-1");
});

test.each([
  ["me", "u-walter", "· For you"],
  ["someone else", "u-joao", "· For João"],
])(
  "a reminder for %s there says so over its words, which lose the mention, and opens its routine",
  async (_who, reminderFor, whom) => {
    const state = withChatPrefs(seedState(), { dmStyle: "bubbles" });
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    const meta = { reminder: true, reminderFor, routineId: `r-${reminderFor}` };
    state.messages = [
      message({ channelId: dm, author: { type: "agent", id: ADA_ID }, body: "@someone water the plants", meta }),
    ];
    await openChat({ state, channelId: dm });
    expect(words()).toMatch(new RegExp(`Reminder${whom}.*water the plants`));
    expect(words()).not.toContain("@someone");
    await press("Reminder");
    expect(JSON.stringify(phone.opened)).toContain(meta.routineId);
  },
);

describe("a finger on a message", () => {
  test("dragged right answers it, once it is sent, its row the same all along", async () => {
    const state = seedState();
    let answer = () => {};
    state.holdPosts = new Promise((done) => {
      answer = done;
    });
    await openChat({ state });
    await say("my words");
    const row = said("my words");
    expect(await drag(row, 80)).toBeNull();
    answer();
    await pass();
    expect(said("my words")).toBe(row);
    const finger = await drag(row, 80);
    // Drawing its mark set nothing up again.
    expect(pansOf(row)).toContain(finger?.pan as object);
    await finger?.lift();
    expect(controls()).toContain("Cancel reply");
    // Up or down, the list scrolls; held first, the menu has it.
    expect(await drag(row, 10, 40)).toBeNull();
  });

  test("answers nothing where I can't write", async () => {
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.can = { post: false, callAgents: false, manage: false };
    state.messages = [message({ body: "words of João" })];
    await openChat({ state });
    expect(await drag(said("words of João"), 80)).toBeNull();
  });

  /** The row's own hold, which opens the message's menu. */
  const holdOf = (el: Element) => pansOf(el).find((pan) => pan.activateAfterLongPress);
  /** The part of the menu this is in that asks for its size. */
  const sized = (el: Element) => [...above(el)].find((at) => given.get(at)?.onLayout) as Element;

  test("held still opens the menu of that message; dragged on from there, it doesn't answer it too", async () => {
    const state = seedState();
    state.messages = [message({ body: "words of João" }), message({ body: "my words", author: mine(state) })];
    await openChat({ state, over: <HoldMenu /> });
    for (const [body, whose, side] of [
      ["words of João", "Replying to João", "left"],
      ["my words", "Replying to Walter", "right"],
    ] as const) {
      const hold = holdOf(said(body));
      expect(await drag(said(body), 80, 0, { rested: 400 })).toBeNull();
      await act(async () => hold?.onActivate({ absoluteX: 0, absoluteY: 0 }));
      await pass();
      await act(async () => layOut(sized(toPress("Close")), { width: 390, height: 844 }));
      await pass();
      // It grows out of the message's own side.
      const grows = [...above(toPress("Reply"))].map((at) => styleOf(at).transformOrigin).find(Boolean);
      expect(grows).toStartWith(side);
      expect(controls().join()).toMatch(/Copy text/);
      await press("Reply");
      await pass();
      expect(on().getByLabelText(new RegExp(`^${whose}`))).toBeTruthy();
      await press("Cancel reply");
    }
  });

  test("slid onto an action, the finger picks it as it lifts, not as a call coming in takes it away", async () => {
    const state = seedState();
    state.messages = [message({ body: "words of João" })];
    await openChat({ state, over: <HoldMenu /> });
    const slide = async (over: { canceled?: boolean }) => {
      const hold = holdOf(said("words of João"));
      await act(async () => hold?.onActivate({ absoluteX: 0, absoluteY: 0 }));
      await pass();
      await act(async () => layOut(sized(toPress("Close")), { width: 390, height: 844 }));
      await pass();
      await act(async () => layOut(sized(toPress("Reply")), { width: 250, height: 44 }));
      const { left = 0, top = 0 } = [...above(toPress("Reply"))].map(styleOf).find((at) => at.transformOrigin) ?? {};
      const at = { absoluteX: Number(left) + 100, absoluteY: Number(top) + 20 };
      await act(async () => {
        hold?.onUpdate(at);
        hold?.onDeactivate({ ...at, ...over });
      });
      await pass();
    };
    const replying = () => on().queryByLabelText(/^Replying to João/) !== null;
    await slide({ canceled: true });
    expect([replying(), controls().includes("Reply")]).toEqual([false, true]);
    await press("Copy text");
    await pass();
    await slide({});
    expect(replying()).toBe(true);
  });

  test("the message held is always in sight: its row goes from under its copy, and is back before that goes", async () => {
    const state = seedState();
    state.messages = [message({ body: "words of João" })];
    const listens = spyOn(BackHandler, "addEventListener");
    /** Android's Back, as the latest to listen answers it: whether it was its own. */
    const back = () => act(async () => listens.mock.calls.at(-1)?.[1]({ type: "hardwareBackPress", timeStamp: 0 }));
    await openChat({ state, over: <HoldMenu /> });
    const row = said("words of João");
    /** What is in sight of the row, of its copy, and whether the menu is there. */
    const now = () => {
      const menu = on().queryByLabelText("Close")?.closest("[data-gesture]")?.parentElement;
      return [seen(row), [...(menu?.querySelectorAll("[data-canvas]") ?? [])].some(seen), menu !== undefined];
    };
    const { requestAnimationFrame } = globalThis;
    const frames: (() => void)[] = [];
    const frame = () => act(async () => frames.splice(0).forEach((draw) => void draw()));
    globalThis.requestAnimationFrame = ((draw: () => void) => frames.push(draw)) as never;
    canvases.wait();
    try {
      await act(async () => holdOf(row)?.onActivate({ absoluteX: 0, absoluteY: 0 }));
      await pass();
      // Its copy has nothing drawn yet.
      await frame();
      await frame();
      expect(now()).toEqual([true, false, true]);
      await act(async () => canvases.read());
      await pass();
      expect(now()).toEqual([true, true, true]);
      await frame();
      await frame();
      expect(now()).toEqual([false, true, true]);
      expect(await back()).toBe(true);
      await pass();
      // Never the words twice: the row may have moved from under its copy.
      expect(now()).toEqual([true, false, true]);
      // On its way out, a touch and Android's Back are already the conversation's.
      expect(pressable("Close")).toBeNull();
      expect(await back()).toBe(false);
      await frame();
      await frame();
      expect(now()).toEqual([true, false, false]);
    } finally {
      canvases.read();
      globalThis.requestAnimationFrame = requestAnimationFrame;
      listens.mockRestore();
    }
  });

  // As a reaction's pill comes in or leaves under its words on the way back, or a pin's line over them. The row's top and
  // its height: before, while the list still makes room, and after. Then what shows of the message as it waits for that,
  // from its ground's top to its foot.
  test.each([
    ["taller, at the end of the list", "Copy text", 0, [100, 44], [100, 86], [58, 86], [78, 114]],
    ["shorter there, without its pill's room", "Copy text", 0, [100, 86], [100, 44], [142, 44], [162, 186]],
    ["taller, farther up, where its top stays", "Copy text", 300, [100, 44], [100, 86], [100, 86], null],
    ["taller, a message that came under it meanwhile", "Copy text", 0, [100, 44], [20, 86], [20, 86], null],
    ["taller over its words, which stay", "Pin", 0, [100, 44], [100, 66], [78, 66], [120, 156]],
  ] as const)(
    "the message goes back where its row ends up, and that shows once there: %s",
    async (_what, picked, gap, ...at) => {
      const [before, meanwhile, after, waits] = at;
      const state = seedState();
      state.messages = [message({ body: "words of João" })];
      await openChat({ state, server: pinning(state), over: <HoldMenu /> });
      chatList.gap = gap;
      const row = said("words of João");
      /** On the way back, at each look at the row: whether that is in sight, and what shows of its copy. */
      const looks: unknown[] = [];
      let back = false;
      const place = () => {
        if (!back) return before;
        const canvas = [...document.querySelectorAll("[data-canvas]")].at(-1) as Element;
        let top = 0;
        for (const el of above(canvas)) for (const move of styleOf(el).transform ?? []) top += move.translateY ?? 0;
        looks.push([seen(row), top, top + Number(styleOf(canvas.parentElement as Element).height)]);
        return looks.length === 1 ? before : looks.length < 6 ? meanwhile : after;
      };
      for (const el of above(row)) places.set(el, place);
      await act(async () => holdOf(row)?.onActivate({ absoluteX: 0, absoluteY: 0 }));
      await pass();
      await act(async () => layOut(sized(toPress("Close")), { width: 390, height: 844 }));
      await act(async () => layOut(sized(toPress("Reply")), { width: 250, height: 300 }));
      await until(() => expect(seen(row)).toBe(false));
      back = true;
      await press(picked);
      await until(() => expect(seen(row)).toBe(true));
      expect(looks.slice(2)).toEqual(waits ? Array(4).fill([false, ...waits]) : []);
    },
  );

  test.each([
    ["Message pinned", true],
    ["That didn't work", false],
  ])("a pin's answer is said after the menu is gone: %s; its mark stays only with a yes", async (says, yes) => {
    const state = seedState();
    state.messages = [message({ body: "words of João" })];
    let answer = () => {};
    const asked = () =>
      new Promise<void>((done, failed) => {
        answer = () => (yes ? done() : failed(new Error("refused")));
      });
    await openChat({ state, server: pinning(state, asked), over: <HoldMenu /> });
    const marked = () => on().queryAllByText("Pinned").length > 0;
    await act(async () => holdOf(said("words of João"))?.onActivate({ absoluteX: 0, absoluteY: 0 }));
    await pass();
    await act(async () => layOut(sized(toPress("Close")), { width: 390, height: 844 }));
    await pass();
    await press("Pin");
    await until(() => expect(on().queryByLabelText("Close")).toBeNull());
    expect([marked(), words().includes(says)]).toEqual([true, false]);
    await act(async () => answer());
    await until(() => expect(words()).toContain(says));
    expect(marked()).toBe(yes);
  });

  test("the pinned lines over the first message come and go once the menu is gone, never while the message lands", async () => {
    const state = seedState();
    state.messages = [message({ body: "words of João" })];
    await openChat({ state, server: pinning(state), over: <HoldMenu /> });
    /** Whether the menu is there, and the lines. */
    const now = () => ["Close", "Pinned messages (1)"].map((name) => on().queryByLabelText(name) !== null);
    const { requestAnimationFrame } = globalThis;
    const frames: (() => void)[] = [];
    for (const [pick, lines] of [
      ["Pin", true],
      ["Unpin", false],
    ] as const) {
      const row = on().getAllByText("words of João").at(-1) as HTMLElement;
      await act(async () => holdOf(row)?.onActivate({ absoluteX: 0, absoluteY: 0 }));
      await pass();
      await act(async () => layOut(sized(toPress("Close")), { width: 390, height: 844 }));
      await pass();
      globalThis.requestAnimationFrame = ((draw: () => void) => frames.push(draw)) as never;
      try {
        await press(pick);
        await pass();
        expect(now()).toEqual([true, !lines]);
      } finally {
        globalThis.requestAnimationFrame = requestAnimationFrame;
        await act(async () => frames.splice(0).forEach((draw) => void draw()));
      }
      await until(() => expect(now()).toEqual([false, lines]));
    }
  });

  test("on an approval's hold, the row's own waits: as soon as the finger lands, until it lifts or the card leaves", async () => {
    await openChat({ state: withHold(), over: <HoldMenu /> });
    const button = toPress("Hold to approve");
    const own = holdOf(button);
    const waits = () => own?.enabled.get() === false;
    // Not even with the app too busy to hear of the press: it would open the message's menu over the hold.
    const finger = await rest(button, 700);
    expect([holdsUnder(button)[0] === finger.taker, waits()]).toEqual([true, true]);
    // Nor when it is told its time is up all the same, as an iPhone's was, turned off with the finger down.
    await act(async () => own?.onActivate({ absoluteX: 0, absoluteY: 0 }));
    await pass();
    expect(on().queryByLabelText("Close")).toBeNull();
    await finger.lift();
    expect(waits()).toBe(false);
    await rest(button, 700);
    await openChat();
    expect(waits()).toBe(false);
  });

  test("a thumb that rolls aside as it holds an approval keeps it, and one that swipes from there answers", async () => {
    await openChat({ state: withHold() });
    const button = toPress("Hold to approve");
    for (const [x, y] of [
      [14, 5],
      [-13, 6],
    ] as const) {
      expect(await drag(button, x, y)).not.toBeNull();
      expect(await drag(button, x, y, { rested: 350 })).toBeNull();
    }
  });

  test("a finger that lands on the conversation going by only stops it, and one about to stop answers", async () => {
    const state = withHold();
    await openChat({ state });
    expect(await heldOnGlide(state, null)).toEqual({ lifted: false, approvals: 0 });
    expect(await heldOnGlide(state, 200)).toEqual({ lifted: false, approvals: 0 });
    expect(await heldOnGlide(state, 0.5)).toEqual({ lifted: true, approvals: 1 });
  });
});

describe("a drag along a control in the conversation", () => {
  const SLIDER = {
    parts: [{ type: "slider", name: "price", label: "Price", min: 50, max: 200, step: 10, value: 100 }],
  };
  test.each([
    [
      "a voice message's wave",
      async () => {
        const state = seedState();
        state.messages = [message({ body: "said by João", meta: VOICE })];
        await openChat({ state });
        return on().getByText("0:03").parentElement?.querySelector("[data-gesture]") as Element;
      },
    ],
    [
      "a block's slider",
      async () => {
        await show(<SpecBlock id="b-1" version={1} spec={SLIDER} agentId={ADA_ID} />);
        return on().getByRole("slider");
      },
    ],
  ])("%s takes a clear sideways one, and leaves the list a scroll that drifts", async (_what, part) => {
    const control = await part();
    for (const [x, y] of [
      [30, 4],
      [-30, -4],
    ] as const) {
      const own = pansOf(control)[0];
      expect((await drag(control, x, y))?.pan).toBe(own as object);
    }
    expect(await drag(control, 14, 60)).toBeNull();
    expect(await drag(control, -14, -60)).toBeNull();
  });
});
