import { afterEach, describe, expect, test } from "bun:test";
import type { Message, MissionReview, Proposal } from "@agenteschat/client";
import { LONG_MESSAGE, shownWhole } from "@agenteschat/client/lib/message-length";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { withChatPrefs } from "../../../web/test/fake-api";
import { above, layOut, live, message, openChat, pansOf, pass, roomOf, settleAt } from "../chat";
import { chatList, given, styleOf } from "../native";
import {
  ADA_ID,
  ATLAS_ID,
  controls,
  ENG_ID,
  ORG_ID,
  on,
  phone,
  press,
  seedState,
  show,
  toPress,
  words,
} from "../render";
import { approval } from "./fixtures";

const { SpecBlock } = await import("../../src/features/blocks/SpecBlock");
const { HoldMenu } = await import("../../src/features/chat/hold/HoldMenu");
const { INLINE_HEIGHT } = await import("../../src/features/blocks/logic");
const { forgetKeptSizes } = await import("../../src/features/chat/kept-sizes");

afterEach(() => {
  shownWhole.clear();
  forgetKeptSizes();
});

const MORE = "See more";
const said = (text: string) => on().getAllByText(text)[0] as HTMLElement;
/** The part whose height decides whether it folds: the nearest one around these words that hears its layout. */
const measuredPart = (el: Element) => [...above(el)].find((at) => given.get(at)?.onLayout) as Element;
const folded = () => controls().filter((name) => name === MORE).length;

describe("a message taller than a phone's two screens", () => {
  const TALL = 3000;
  function talk(author: "João" | "me") {
    const state = seedState();
    const me = { type: "person" as const, id: state.me?.user.id ?? "" };
    state.messages = [
      message({ body: "a very long text", ...(author === "me" ? { author: me } : {}) }),
      message({ body: "a question of mine", author: me }),
      message({ body: "the newest" }),
    ];
    return state;
  }

  test.each(["João", "me"] as const)(
    "by %s: its start, then all of it in place at a press, for good",
    async (author) => {
      const state = talk(author);
      await openChat({ state });
      const text = said("a very long text");
      // Before it is measured, all that a whole message may take, and a little more, so its height tells it is longer.
      expect(roomOf(measuredPart(text))).toBeGreaterThan(LONG_MESSAGE.over);
      expect(roomOf(measuredPart(text))).toBeLessThan(LONG_MESSAGE.over + 24);
      expect(settleAt(measuredPart(text), TALL)).toBe(LONG_MESSAGE.shows);
      expect(folded()).toBe(1);
      // Cut by a fade, never by a count of lines, and what opens it stands on the fade's clear end.
      expect(given.get(text)?.numberOfLines).toBeUndefined();
      const more = toPress(MORE);
      const fade = [...(more.parentElement?.parentElement?.querySelectorAll("*") ?? [])].find(
        (at) => given.get(at)?.colors,
      );
      const { height } = styleOf(fade as Element);
      expect(-styleOf(more).marginTop).toBeCloseTo(height * (1 - given.get(fade as Element)?.locations[1]));

      const before = chatList.props.maintainScrollAtEnd !== false;
      await press(MORE);
      expect(folded()).toBe(0);
      expect(on().queryAllByRole("dialog")).toEqual([]);
      expect(phone.said).toEqual([expect.stringContaining("focus: a very long text")]);
      // Drawn anew at its whole height, with nothing growing there.
      const whole = said("a very long text");
      expect(whole).not.toBe(text);
      expect(settleAt(measuredPart(whole), TALL)).toBe(TALL);
      expect([...above(whole)].slice(0, 6).filter((at) => given.get(at)?.layout)).toEqual([]);
      // The reader is on it: what arrives doesn't take the list to its end.
      expect([before, chatList.props.maintainScrollAtEnd]).toEqual([true, false]);

      await openChat({ state });
      expect(roomOf(measuredPart(said("a very long text")))).toBe(Infinity);
      expect(folded()).toBe(0);
    },
  );

  test("is whole from the start for who chose to see them so", async () => {
    await openChat({ state: withChatPrefs(talk("João"), { fullMessages: true }) });
    expect(settleAt(measuredPart(said("a very long text")), TALL)).toBe(TALL);
    expect(folded()).toBe(0);
  });

  test("scrolled back to, it is cut from its first frame", async () => {
    const state = talk("João");
    await openChat({ state });
    settleAt(measuredPart(said("a very long text")), TALL);
    await openChat({ state });
    expect(roomOf(measuredPart(said("a very long text")))).toBe(LONG_MESSAGE.shows);
  });

  test("one that got short while open is not folded the next time", async () => {
    const state = talk("João");
    await openChat({ state });
    settleAt(measuredPart(said("a very long text")), TALL);
    await press(MORE);
    settleAt(measuredPart(said("a very long text")), 300);
    shownWhole.clear();
    await openChat({ state });
    expect([settleAt(measuredPart(said("a very long text")), 300), folded()]).toEqual([300, 0]);
  });

  test("near the limit, it settles one way and stays", async () => {
    for (const whole of [LONG_MESSAGE.shows, 1000, LONG_MESSAGE.over, LONG_MESSAGE.over + 1, LONG_MESSAGE.over + 40]) {
      forgetKeptSizes();
      await openChat({ state: talk("João") });
      const part = measuredPart(said("a very long text"));
      const drawn = [settleAt(part, whole), settleAt(part, whole)];
      expect(drawn).toEqual(whole > LONG_MESSAGE.over ? [LONG_MESSAGE.shows, LONG_MESSAGE.shows] : [whole, whole]);
    }
  });

  test("the newest, the answer to my latest and one that names me are whole, and stay so under newer ones", async () => {
    const state = seedState();
    const me = { type: "person" as const, id: state.me?.user.id ?? "" };
    const handle = state.members.find((m) => m.userId === me.id)?.handle;
    state.messages = [
      message({ body: `@${handle} look` }),
      message({ body: "an old one" }),
      message({ body: "a question of mine", author: me }),
      message({ body: "an answer" }),
      message({ body: "the newest" }),
    ];
    await openChat({ state });
    const heights = () =>
      ["look", "an old one", "an answer", "the newest"].map((text) =>
        settleAt(measuredPart(on().getByText(new RegExp(text))), TALL),
      );
    expect(heights()).toEqual([TALL, LONG_MESSAGE.shows, TALL, TALL]);
    const [q, a] = [message({ body: "another question", author: me }), message({ body: "newer still" })];
    state.messages.push(q, a);
    for (const m of [q, a])
      await live(ENG_ID, { type: "message.created", channelId: ENG_ID, messageId: m.id, message: m } as never);
    expect(words()).toContain("newer still");
    expect(heights()).toEqual([TALL, LONG_MESSAGE.shows, TALL, TALL]);
    await openChat({ state });
    expect(heights()).toEqual([TALL, LONG_MESSAGE.shows, TALL, TALL]);
  });

  test("an agent's long message to another shows its start, the newest too", async () => {
    const state = seedState();
    const body = `the first part\n\n${"and what goes on. ".repeat(80)}\n\nthe second part`;
    state.messages = [message({ body, author: { type: "agent", id: ADA_ID }, meta: { toAgent: ATLAS_ID } })];
    await openChat({ state });
    expect(words()).not.toContain("the second part");
    await press(MORE);
    expect(words()).toContain("the second part");
  });
});

describe("a live block taller than its card", () => {
  const SPEC = { parts: [{ type: "slider", name: "price", label: "Price", min: 50, max: 200, step: 10, value: 100 }] };
  const block = (id: string, screen = false) =>
    show(<SpecBlock id={id} version={1} spec={SPEC} agentId={ADA_ID} screen={screen} />);
  const parts = () => [...above(on().getByRole("slider"))].filter((at) => given.get(at)?.onLayout)[1] as Element;

  test("is cut at the card's height until it is opened; one that fits isn't", async () => {
    for (const [i, whole] of [100, INLINE_HEIGHT, INLINE_HEIGHT + 1, 900].entries()) {
      await block(`b-${i}`);
      expect(roomOf(parts())).toBeGreaterThan(INLINE_HEIGHT);
      expect(roomOf(parts())).toBeLessThan(INLINE_HEIGHT + 24);
      const tall = whole > INLINE_HEIGHT;
      expect([settleAt(parts(), whole), folded()]).toEqual(tall ? [INLINE_HEIGHT, 1] : [whole, 0]);
      if (!tall) continue;
      await press(MORE);
      expect([settleAt(parts(), whole), folded()]).toEqual([whole, 0]);
    }
  });

  test("cut, it is no taller than what a switch leaves in it", async () => {
    await block("b-8");
    settleAt(parts(), 900);
    expect([settleAt(parts(), 200), roomOf(parts()), folded()]).toEqual([200, Infinity, 0]);
  });

  test("on its own screen it is whole", async () => {
    await block("b-9", true);
    expect(roomOf(parts())).toBe(Infinity);
    expect(settleAt(parts(), 900)).toBe(900);
  });
});

describe("what a press opens in the last message", () => {
  const follows = () => chatList.props.maintainScrollAtEnd !== false;
  /** Opens a conversation that ends with a block. */
  const withBlock = async (content: Record<string, unknown>) => {
    const state = seedState();
    state.messages = [];
    await openChat({
      state,
      server: async (api) => {
        const made = api.artifacts.create(ORG_ID, {
          title: "Prices",
          channelId: ENG_ID,
          content: { kind: "block", subtitle: "", ...content } as never,
        });
        const { id } = await made;
        state.messages.push(
          message({ author: { type: "agent", id: ADA_ID }, meta: { artifacts: [{ id, version: 1 }] } }),
        );
      },
    });
  };

  test("an agent's page grows down from where it was opened, the list not following its end", async () => {
    await withBlock({ html: "<p>hi</p>" });
    expect(follows()).toBe(true);
    await press("Open block");
    expect(follows()).toBe(false);
  });

  test("so does that page, cut at its card's height, once the reader is at the end again", async () => {
    await withBlock({ html: "<p>hi</p>" });
    await press("Open block");
    const page = [...document.querySelectorAll("div")].map((el) => given.get(el)).find((p) => p?.onMessage);
    const data = JSON.stringify({ agentes: 1, type: "height", height: 900 });
    await act(async () => {
      page?.onMessage({ nativeEvent: { data } });
      chatList.props.onMomentumScrollEnd();
    });
    expect(follows()).toBe(true);
    await press(MORE);
    expect(follows()).toBe(false);
  });

  test("so does a block cut at its card's height", async () => {
    await withBlock({
      spec: { parts: [{ type: "slider", name: "price", label: "Price", min: 50, max: 200, step: 10, value: 100 }] },
    });
    const parts = [...above(on().getByRole("slider"))].filter((at) => given.get(at)?.onLayout)[1] as Element;
    settleAt(parts, 900);
    expect(follows()).toBe(true);
    await press(MORE);
    expect(follows()).toBe(false);
  });

  test("so does the part a block keeps folded", async () => {
    await withBlock({
      spec: { parts: [{ type: "more", label: "How it adds up", parts: [{ type: "text", text: "Two plans" }] }] },
    });
    expect(follows()).toBe(true);
    await press("How it adds up");
    expect([words().includes("Two plans"), follows()]).toEqual([true, false]);
  });

  /** Holds the message with these words and picks from the last part of its menu. */
  const pick = async (text: string, action: string) => {
    await act(async () =>
      pansOf(said(text))
        .find((pan) => pan.activateAfterLongPress)
        ?.onActivate({ absoluteX: 0, absoluteY: 0 }),
    );
    await pass();
    const menu = [...above(toPress("Close"))].find((el) => given.get(el)?.onLayout) as Element;
    await act(async () => layOut(menu, { width: 390, height: 844 }));
    await pass();
    for (const row of ["More", action]) {
      await press(row);
      await pass();
    }
  };

  test("a routine's report opens so too, and the list follows its end again once it is closed there", async () => {
    const state = seedState();
    const report = message({
      body: "three errors, one by one",
      author: { type: "agent", id: ADA_ID },
      meta: { notice: { kind: "routine_handoff", text: "three errors, one by one", refs: { routineName: "Errors" } } },
    });
    const routine = { id: "rt-1", name: "Errors", noticeId: report.id };
    state.messages = [
      report,
      message({ body: "Three to look at.", author: { type: "agent", id: ADA_ID }, meta: { routine } }),
    ];
    await openChat({ state, over: <HoldMenu /> });
    await pick("Three to look at.", "See the report");
    expect([words().includes("three errors, one by one"), follows()]).toEqual([true, false]);
    await press("Hide the report");
    await pass();
    expect(follows()).toBe(true);
  });

  test("so does what a routine said earlier in the day, opened in its line", async () => {
    const state = seedState();
    const routine = { id: "rt-1", name: "Errors" };
    state.messages = ["Two errors.", "None left."].map((title) =>
      message({
        body: `**${title}** What was found, one by one, in ${title.length} lines.`,
        author: { type: "agent", id: ADA_ID },
        editedAt: null,
        meta: { routine },
      }),
    );
    await openChat({ state });
    expect(follows()).toBe(true);
    await press(/Two errors/);
    expect([words().includes("in 11 lines"), follows()]).toEqual([true, false]);
  });

  const at = "2026-01-05T12:00:00.000Z";
  const calls = ["web_search", "web_fetch"].flatMap((name) => [
    { kind: "tool_call", data: { name, toolUseId: name, input: {} }, createdAt: at },
    { kind: "tool_result", data: { toolUseId: name, content: `what ${name} found` }, createdAt: at },
  ]);
  const done = { status: "approved", decidedByUserId: "u-walter", decidedAt: at, why: "The checks passed" } as const;
  const change = {
    id: "p1",
    agentId: ADA_ID,
    target: { type: "agent_instructions", agentId: ADA_ID },
    title: "",
    before: "",
    after: "Answer in one line.\nNever guess a price.",
    status: "accepted",
    evidence: [],
    createdAt: at,
  };
  const review = { id: "rv", missionId: "ms", title: "The plan", summary: "a long summary", status: "pending" };
  const draft = {
    name: "Nina",
    handle: "nina",
    role: "Sales",
    line: "Answers the leads.",
    instructions: "",
    appearance: null,
    channelIds: [],
    access: [],
    ai: { kind: "model" },
    channel: "",
    routines: [],
    firstTask: null,
  };
  const card = { forUserId: "u-walter", state: "open", decidedByUserId: null, expiresAt: "2036-01-05T12:00:00.000Z" };
  /** What a message holds, what a press on it is named, and what shows only once it is open. */
  const OPENED: [string, Partial<Message>, string | RegExp, string][] = [
    [
      "a collapsed block",
      { body: "<details><summary>The log</summary>\n\nits first line\n\n</details>" },
      "The log",
      "its first line",
    ],
    [
      "a done reply's work",
      {
        id: "work",
        agentRunId: "r-1",
        meta: { work: { steps: 2, calls: [{ name: "web_search" }, { name: "web_fetch" }] } },
      },
      /^What she did/,
      "Read",
    ],
    [
      "where an agent browsed",
      { agentRunId: "r-1", meta: { browser: { steps: [{ tool: "browser_open", detail: "example.com/prices", at }] } } },
      /example\.com/,
      "/prices",
    ],
    [
      "an answered question",
      { meta: { question: { id: "q1", agentId: ADA_ID, text: "Which color?", status: "answered", answer: "Blue" } } },
      /Blue/,
      "Which color?",
    ],
    ["requests decided together", { id: "asks", meta: { approvalId: "a1" } }, /^See the 2/, "Hide"],
    [
      "a routine's notice",
      { meta: { notice: { kind: "routine_handoff", text: "three errors", refs: {} } } },
      "Show",
      "three errors",
    ],
    [
      "a change to an agent's instructions",
      { meta: { memoryUpdates: [{ action: "proposed", itemId: "p1", text: "", proposalIds: ["p1"] }] } },
      "See the change",
      "Never guess a price.",
    ],
    [
      "an agent it proposes",
      { meta: { actionCard: { ...card, kind: "agent_proposal", params: { draft, why: "" } } } },
      /What Nina gets$/,
      "Thinks through the API",
    ],
    [
      "a team it proposes",
      {
        meta: {
          actionCard: {
            ...card,
            kind: "team_proposal",
            params: {
              lead: "One agent.",
              agents: [draft],
              newChannels: [],
              skills: [{ name: "report", title: "Weekly report", agents: [] }],
              invite: [],
            },
          },
        },
      },
      "See details",
      "Weekly report",
    ],
    [
      "feedback it offers to send",
      {
        meta: {
          feedbackOffer: { id: "f1", forUserId: "u-walter", summary: "a bug", text: "The list jumps.", state: "open" },
        },
      },
      /report/,
      "The list jumps.",
    ],
    ["a mission's text", { meta: { missionReview: { id: "rv", missionId: "ms" } } }, MORE, "a long summary"],
  ];
  const withLast = async (held: Partial<Message>) => {
    const state = seedState({
      approvals: ["a1", "a2"].map((id) =>
        approval({ id, agentId: ADA_ID, channelId: ENG_ID, messageId: "asks", ...done }),
      ),
      proposals: [change as unknown as Proposal],
    });
    state.runs.push({ id: "r-1", agentId: ADA_ID, status: "done", createdAt: at } as never);
    state.runSteps = { "r-1": calls.map((step, seq) => ({ seq, ...step })) } as never;
    state.messages = [message({ body: "", author: { type: "agent", id: ADA_ID }, ...held })];
    await openChat({
      state,
      server: (api) => {
        if (api.missions) api.missions.reviews = async () => [review as MissionReview];
      },
    });
    for (const text of on().queryAllByText("a long summary")) settleAt(measuredPart(text), 900);
  };
  test.each(OPENED)("%s grows down from where it was pressed too", async (_, held, name, inside) => {
    await withLast(held);
    expect(follows()).toBe(true);
    await press(name);
    expect(words()).toContain(inside);
    expect(follows()).toBe(false);
  });

  test("so does one step of a done reply's work, opened among the others", async () => {
    const [, held] = OPENED.find(([what]) => what === "a done reply's work") ?? [];
    await withLast(held ?? {});
    await press(/^What she did/);
    await withLast(held ?? {});
    expect(follows()).toBe(true);
    await press(/^Read/);
    expect(words()).toContain("what web_fetch found");
    expect(follows()).toBe(false);
  });
});
