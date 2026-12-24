import { describe, expect, test } from "bun:test";
import type { Message } from "@agenteschat/client";
import type { ChatPrefs } from "@agenteschat/client/lib/chat-look";
import { act, fireEvent } from "../../../../packages/ui/node_modules/@testing-library/react";
import { seedDm, withChatPrefs } from "../../../web/test/fake-api";
import { above, drag, layOut, message, openChat, pansOf, pass, say } from "../chat";
import { given, styleOf } from "../native";
import { ADA_ID, controls, ENG_ID, type FakeState, on, phone, press, seedState, show, toPress, words } from "../render";

const { HoldMenu } = await import("../../src/features/chat/hold/HoldMenu");
const { SpecBlock } = await import("../../src/features/blocks/SpecBlock");
const { UNDRAWN } = await import("../../src/ui/palette");

const GIF = { media: { kind: "gif", provider: "giphy", id: "g1", title: "a cat waves", width: 200, height: 100 } };
const VOICE = { voice: { clipId: "c1", durationMs: 3000, peaks: [0.1, 0.5] } };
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

  test.each(["left", "comfortable"] as const)("%s rows hold theirs: a pull is nobody's", async (channelStyle) => {
    const { state, all } = talk({ channelStyle });
    await openChat({ state });
    expect(times()).toContain(all[0] as string);
    expect(await drag(said("words of João"), -80)).toBeNull();
  });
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
    return {
      mark,
      time: on()
        .getAllByText(timeOf(state.messages.at(-1) as Message))
        .at(-1) as Element,
    };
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
    const mark = toPress(/Ada/);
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

  test("held still opens the menu of that message; dragged on from there, it doesn't answer it too", async () => {
    const state = seedState();
    state.messages = [message({ body: "words of João" }), message({ body: "my words", author: mine(state) })];
    await openChat({ state, over: <HoldMenu /> });
    for (const [body, whose, side] of [
      ["words of João", "Replying to João", "left"],
      ["my words", "Replying to Walter", "right"],
    ] as const) {
      const hold = holdOf(said(body));
      expect(await drag(said(body), 80, 0, { held: true })).toBeNull();
      await act(async () => hold?.onActivate({ absoluteX: 0, absoluteY: 0 }));
      await pass();
      const menu = [...above(toPress("Close"))].find((at) => given.get(at)?.onLayout) as Element;
      await act(async () => layOut(menu, { width: 390, height: 844 }));
      await pass();
      // It grows out of the message's own side.
      const grows = [...above(toPress("Reply"))].map((at) => styleOf(at).transformOrigin).find(Boolean);
      expect(grows).toStartWith(side);
      expect(controls().join()).toMatch(/Copy text/);
      await press("Reply");
      await pass();
      expect(words()).toContain(whose);
      await press("Cancel reply");
    }
  });

  test("on an approval's hold, the row's own waits: until it lifts, or the card leaves under it", async () => {
    const state = seedState();
    const [merge] = state.approvals;
    if (merge)
      Object.assign(merge, { tool: "run_workflow", scope: "github:actions.run", title: "Run deploy workflow" });
    await openChat({ state });
    const own = holdOf(toPress("Hold to approve"));
    const waits = () => own?.enabled.get() === false;
    fireEvent.mouseDown(toPress("Hold to approve"));
    expect(waits()).toBe(true);
    fireEvent.mouseUp(toPress("Hold to approve"));
    expect(waits()).toBe(false);
    fireEvent.mouseDown(toPress("Hold to approve"));
    await openChat();
    expect(waits()).toBe(false);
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
