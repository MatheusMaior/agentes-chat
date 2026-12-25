import { expect, test } from "bun:test";
import type { ApiClient, CodingAction, CodingTask } from "@agenteschat/client";
import {
  daysOfSteps,
  type FakeSession,
  FIXED_FILES,
  fixSteps,
  MANY_FILES,
  withSessions,
} from "../../../web/test/fakes/coding";
import {
  ADA_ID,
  controls,
  on,
  phone,
  press,
  pressable,
  seedState,
  settle,
  show,
  toPress,
  type,
  words,
} from "../render";

const { message, openChat, say } = await import("../chat");
const { SessionScreen } = await import("../../src/features/coding/session/SessionScreen");
const { ChannelPicker } = await import("../../src/features/chat/ChannelPicker");
const { ChangeScreen } = await import("../../src/features/coding/session/ChangeScreen");

const PULL = { prUrl: "https://github.com/acme/shop/pull/318", prState: "open" } as const;
const task = (over: Partial<CodingTask> = {}): CodingTask => ({
  id: "cart",
  threadId: "coding",
  provider: "t3",
  title: "Fix the cart total",
  project: "acme/shop",
  branch: "fix/cart",
  state: "completed",
  text: "Fixed, with a test.",
  url: "t3-thread://v2/env/mcp:launch:012abc",
  prUrl: null,
  prState: null,
  ci: null,
  canControl: true,
  tracksSteps: true,
  updatedAt: new Date().toISOString(),
  ...over,
});

/** The fake server with this session, and what the app told it. */
function serve(session: FakeSession, more?: (api: ApiClient) => void) {
  const actions: CodingAction[] = [];
  const server = (api: ApiClient) => {
    withSessions(api, [session]);
    api.code.act = async (_o, _id, input) => {
      actions.push(input);
      session.task = { ...session.task, state: "working", text: null, updatedAt: new Date().toISOString() };
      return session.task;
    };
    more?.(api);
  };
  return { actions, server };
}
function started() {
  const state = seedState();
  const meta = { codingTask: { id: "cart", acknowledged: true } };
  state.messages = [message({ id: "coding", author: { type: "agent", id: ADA_ID }, body: "On it.", meta })];
  return state;
}

test("a question is answered from its card, with the app's own options", async () => {
  const asked = "Should shipping go back too?\n• Yes, full price\n• No, keep it free";
  const { actions, server } = serve({
    task: task({ state: "waiting", waitingFor: "answer", text: asked }),
    steps: fixSteps(asked),
  });
  await openChat({ state: started(), server });
  expect(words()).toContain("Should shipping go back too?");
  await press("No, keep it free");
  await settle(6);
  expect(actions).toEqual([{ action: "send", prompt: "No, keep it free" }]);
  expect(pressable("Yes, full price")).toBeNull();
});

test("someone else's question shows without anything to answer it with", async () => {
  const { server } = serve({
    task: task({ state: "waiting", waitingFor: "answer", text: "Which one?\n• A\n• B", canControl: false }),
  });
  await openChat({ state: started(), server });
  expect(words()).toContain("Which one?");
  expect(pressable("A")).toBeNull();
  expect(words()).toContain("Waiting for the person who asked");
});

test("the card opens the session, and its review goes to what changed", async () => {
  const { server } = serve({
    task: task({ ...PULL, ci: "passed", changes: { files: 3, additions: 47, deletions: 5 } }),
    steps: fixSteps("Fixed, with a test."),
    files: FIXED_FILES,
  });
  await openChat({ state: started(), server });
  await press(/^Session in T3 Code, Fix the cart total/);
  expect(phone.opened.at(-1)).toContain("/session/cart?channel=");
  await press("Review changes");
  expect(phone.opened.at(-1)).toContain("/session/cart?review=1");
});

test("a pull request merges from the screen, and waits for checks that failed", async () => {
  let merged = 0;
  const merge = (api: ApiClient) => {
    api.code.merge = async () => {
      merged++;
      return { ...task({ ...PULL, prState: "merged" }), queued: false };
    };
  };
  const bad = serve({ task: task({ ...PULL, ci: "failed", canMerge: true }), files: FIXED_FILES }, merge);
  await show(<SessionScreen id="cart" opened={{}} />, bad);
  await settle(8);
  expect(controls()).toContain("Merge (off)");
  const good = serve({ task: task({ ...PULL, ci: "passed", canMerge: true }), files: FIXED_FILES }, merge);
  await show(<SessionScreen id="cart" opened={{}} />, good);
  await settle(8);
  await press("Merge");
  await settle(6);
  expect(merged).toBe(1);
  expect(pressable("Merge")).toBeNull();
  expect(words()).toContain("Merged");
});

test("work of days opens on today, with the days before folded and the biggest files first", async () => {
  const { server } = serve({
    task: task({ ...PULL, changes: { files: 24, additions: 1051, deletions: 611 } }),
    ...daysOfSteps(),
    files: MANY_FILES,
  });
  await show(<SessionScreen id="cart" opened={{}} />, { server });
  await settle(10);
  expect(words()).toContain("The totals match on all");
  expect(words()).not.toContain("The old checkout is split");
  expect(words()).not.toContain("src/pages/account");
  await press("Show 18 more files");
  expect(words()).toContain("src/pages/account");
  const day = on().getAllByRole("button", { expanded: false, name: /108 steps/ })[0] as HTMLElement;
  await press(day);
  expect(words()).toContain("The old checkout is split");
});

test("a tap on a line of the change asks the session for one there", async () => {
  const { actions, server } = serve({
    task: task({ ...PULL, ci: "passed" }),
    steps: fixSteps("Fixed, with a test."),
    files: FIXED_FILES,
  });
  await show(<ChangeScreen id="cart" path="src/cart/totals.ts" readOnly={false} />, { server });
  await settle(10);
  await press(/^Added: 17 /);
  await settle();
  await type("Comment on line 17", "Round this to cents");
  await press("Ask for the change");
  await settle(6);
  expect(actions).toEqual([{ action: "send", prompt: "`src/cart/totals.ts:17`\nRound this to cents" }]);
  expect(words()).toContain("Round this to cents");
});

test("words that didn't reach the app come back to where they were written", async () => {
  const { server } = serve({ task: task({ ...PULL, canMerge: true }), files: FIXED_FILES }, (api) => {
    api.code.act = async () => {
      throw new Error("offline");
    };
  });
  await show(<ChangeScreen id="cart" path="src/cart/totals.ts" readOnly={false} />, { server });
  await settle(10);
  await press(/^Added: 17 /);
  await settle();
  await type("Comment on line 17", "Round this to cents");
  await press("Ask for the change");
  await settle(6);
  expect((on().getByLabelText("Comment on line 17") as HTMLTextAreaElement).value).toBe("Round this to cents");
  await show(<SessionScreen id="cart" opened={{}} />, { server });
  await settle(8);
  await type(/another/i, "Now the shipping");
  await press("Send");
  await settle(6);
  expect((on().getByRole("textbox") as HTMLTextAreaElement).value).toBe("Now the shipping");
  // It has no checks: it can still merge, and says so.
  expect(words()).toContain("No check results");
});

test("a session that is only to look at takes no comment on its lines", async () => {
  const { server } = serve({ task: task(PULL), files: FIXED_FILES });
  await show(<ChangeScreen id="cart" path="src/cart/totals.ts" readOnly />, { server });
  await settle(10);
  expect(words()).toContain("couponValue");
  expect(controls().filter((name) => name.startsWith("Added"))).toEqual([]);
});

test("a person names one of their sessions with #, and the message carries which one it was", async () => {
  const posted: unknown[] = [];
  const { server } = serve({ task: task() }, (api) => {
    api.code.ownSessions = async () => ({
      connected: true,
      sessions: [
        {
          connectionId: "0f9617ac-3f17-4e7d-8ec0-5116994a05dc",
          id: "s-1",
          handle: "new-checkout",
          title: "Move the checkout to the new cart",
          project: "acme/shop",
          state: "working",
          updatedAt: new Date().toISOString(),
          app: { id: "t3", name: "T3 Code", icon: null },
        },
      ],
    });
    const post = api.chat.post;
    api.chat.post = async (_org, _channel, input) => {
      posted.push(input.codingRefs);
      return new Promise<Awaited<ReturnType<typeof post>>>(() => {});
    };
  });
  const picked: string[] = [];
  const picker = <ChannelPicker query="checkout" pick={(name) => picked.push(name)} />;
  await openChat({ state: started(), server, over: picker });
  await press(/^Move the checkout to the new cart/);
  expect(picked).toEqual(["new-checkout"]);
  await say(`How is #${picked[0]}`);
  expect(posted).toEqual([
    [{ handle: "new-checkout", connectionId: "0f9617ac-3f17-4e7d-8ec0-5116994a05dc", sessionId: "s-1" }],
  ]);
  // Still on its way, it already says the session's name.
  expect(words()).toContain("How is ");
  expect(words()).not.toContain("#new-checkout");
});

test("a session named in a message says its title and opens from there", async () => {
  const { server } = serve({ task: task({ kind: "link", threadId: null, state: "working", text: null }) });
  const state = seedState();
  state.messages = [
    message({
      body: "Look at #the-cart before lunch",
      meta: {
        codingRefs: {
          "the-cart": { id: "cart", title: "Fix the cart total", app: { id: "t3", name: "T3 Code", icon: null } },
        },
      },
    }),
  ];
  await openChat({ state, server });
  expect(words()).not.toContain("#the-cart");
  await press(toPress(/^Fix the cart total, T3 Code/));
  expect(phone.opened.at(-1)).toBe("/session/cart");
});
