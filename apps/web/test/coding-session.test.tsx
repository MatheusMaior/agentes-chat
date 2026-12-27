import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient, CodingAction, CodingTask } from "@agenteschat/client";
import { act, cleanup, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, type FakeState, ORG_ID, seedState } from "./fake-api";
import { daysOfSteps, type FakeSession, FIXED_FILES, fixSteps, MANY_FILES, withSessions } from "./fakes/coding";
import { click, press, typeIn } from "./new-agent-flow";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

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

async function chat(session: FakeSession, more?: (state: FakeState, api: ApiClient) => void) {
  const state = seedState();
  const base = { channelId: ENG_ID, threadId: null, mentionedAgentIds: [], agentRunId: null };
  state.messages.push({
    ...base,
    id: "coding",
    author: { type: "agent", id: ADA_ID },
    body: "On it.",
    meta: { codingTask: { id: "cart", acknowledged: true } },
    createdAt: new Date().toISOString(),
  });
  const api = createFakeApi(state);
  withSessions(api, [session]);
  const actions: CodingAction[] = [];
  api.code.act = async (_o, _id, input) => {
    actions.push(input);
    session.task = { ...session.task, state: "working", text: null, updatedAt: new Date().toISOString() };
    return session.task;
  };
  more?.(state, api);
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  await showIn(app.services, "en");
  const card = () => within(screen().getByRole("region", { name: "Session in T3 Code" }));
  const panel = () => within(screen().getByRole("complementary", { name: "Session in T3 Code" }));
  return { app, state, api, actions, card, panel };
}

test("a question is answered from its card, with the app's own options", async () => {
  const asked = "Should shipping go back too?\n• Yes, full price\n• No, keep it free";
  const { card, actions } = await chat({
    task: task({ state: "waiting", waitingFor: "answer", text: asked }),
    steps: fixSteps(asked),
  });
  expect(card().getByText("Should shipping go back too?")).toBeTruthy();
  await click(card().getByRole("button", { name: "No, keep it free" }));
  await settle(5);
  expect(actions).toEqual([{ action: "send", prompt: "No, keep it free" }]);
  expect(card().queryByRole("button", { name: "Yes, full price" })).toBeNull();
});

test("someone else's question shows without buttons to answer it", async () => {
  const { card } = await chat({
    task: task({ state: "waiting", waitingFor: "answer", text: "Which one?\n• A\n• B", canControl: false }),
  });
  expect(card().getByText("Which one?")).toBeTruthy();
  expect(card().queryByRole("button", { name: "A" })).toBeNull();
  expect(card().getByText("Waiting for the person who asked")).toBeTruthy();
});

test("reviewing opens the code, a comment on a line goes to the app, and the merge asks the server", async () => {
  let merged = 0;
  const { card, panel, actions } = await chat(
    {
      task: task({ ...PULL, ci: "passed", canMerge: true, changes: { files: 3, additions: 47, deletions: 5 } }),
      steps: fixSteps("Fixed, with a test."),
      files: FIXED_FILES,
    },
    (_, api) => {
      api.code.merge = async () => {
        merged++;
        return { ...task({ ...PULL, prState: "merged" }), queued: false };
      };
    },
  );
  await click(card().getByRole("button", { name: "Review changes" }));
  await settle(10);
  const file = within(panel().getByRole("region", { name: "src/cart/totals.ts" }));
  await click(file.getByRole("button", { name: "Comment on line 17" }));
  await typeIn(file.getByRole("textbox") as HTMLTextAreaElement, "Round this to cents");
  await click(file.getByRole("button", { name: "Ask for the change" }));
  await settle(5);
  expect(actions).toEqual([{ action: "send", prompt: "`src/cart/totals.ts:17`\nRound this to cents" }]);
  // At work again: nothing to merge until it is done.
  expect(panel().queryByRole("button", { name: "Merge" })).toBeNull();
  expect(merged).toBe(0);
});

test("words that didn't reach the app come back to where they were written", async () => {
  const { card, panel } = await chat(
    { task: task({ ...PULL, canMerge: true }), steps: fixSteps("Fixed, with a test."), files: FIXED_FILES },
    (_, api) => {
      api.code.act = async () => {
        throw new Error("offline");
      };
    },
  );
  await click(card().getByRole("button", { name: "Review changes" }));
  await settle(10);
  const file = within(panel().getByRole("region", { name: "src/cart/totals.ts" }));
  await click(file.getByRole("button", { name: "Comment on line 17" }));
  await typeIn(file.getByRole("textbox") as HTMLTextAreaElement, "Round this to cents");
  await click(file.getByRole("button", { name: "Ask for the change" }));
  await settle(5);
  expect((file.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Round this to cents");
  await click(file.getByRole("button", { name: "Cancel" }));
  const box = panel().getByRole("textbox") as HTMLTextAreaElement;
  await typeIn(box, "Now the shipping");
  await press(box, "Enter");
  await settle(5);
  expect(box.value).toBe("Now the shipping");
  // It has no checks: it can still merge, and says so.
  expect(panel().getByText("No check results")).toBeTruthy();
});

test("the app at work: Esc in the box never stops it, not even one that something over the page holds back", async () => {
  const { panel, actions } = await chat({ task: task({ state: "working", text: null }), steps: fixSteps() });
  await click(document.querySelector(".coding-card__head") as HTMLElement);
  await settle(10);
  const layer = document.body.appendChild(document.createElement("div"));
  layer.setAttribute("data-esc-layer", "");
  try {
    await press(panel().getByRole("textbox"), "Escape");
    await settle(5);
    expect(actions).toEqual([]);
    expect(panel().getByRole("button", { name: "Stop" })).toBeTruthy();
  } finally {
    layer.remove();
  }
});

test("the merge button merges, and waits for checks that failed", async () => {
  let merged = 0;
  const merge = (_: FakeState, api: ApiClient) => {
    api.code.merge = async () => {
      merged++;
      return { ...task({ ...PULL, prState: "merged" }), queued: false };
    };
  };
  const good = await chat({ task: task({ ...PULL, ci: "passed", canMerge: true }), files: FIXED_FILES }, merge);
  await click(good.card().getByRole("button", { name: /Fix the cart total/ }));
  await settle(8);
  await click(good.panel().getByRole("button", { name: "Merge" }));
  await settle(5);
  expect(merged).toBe(1);
  expect(good.panel().queryByRole("button", { name: "Merge" })).toBeNull();
  expect(good.panel().getByText("Merged")).toBeTruthy();
  cleanup();
  const bad = await chat({ task: task({ ...PULL, ci: "failed", canMerge: true }), files: FIXED_FILES }, merge);
  expect(bad.card().getByRole("button", { name: "Ask for a fix" })).toBeTruthy();
  await click(bad.card().getByRole("button", { name: /Fix the cart total/ }));
  await settle(8);
  expect(bad.panel().getByRole("button", { name: "Merge" }).hasAttribute("disabled")).toBe(true);
});

test("work of days opens on today, with the days before folded and the biggest files first", async () => {
  const { card, panel } = await chat({
    task: task({ ...PULL, changes: { files: 24, additions: 1051, deletions: 611 } }),
    ...daysOfSteps(),
    files: MANY_FILES,
  });
  await click(card().getByRole("button", { name: /Fix the cart total/ }));
  await settle(10);
  expect(panel().getByText(/The totals match on all/)).toBeTruthy();
  expect(panel().queryByText(/The old checkout is split/)).toBeNull();
  expect(panel().queryByText("src/pages/account/")).toBeNull();
  await click(panel().getByRole("button", { name: "Show 18 more files" }));
  expect(panel().getAllByRole("region", { name: /src\/pages\/account/ })).toHaveLength(18);
  await click(panel().getAllByRole("button", { expanded: false, name: /108 steps/ })[0] as HTMLElement);
  expect(panel().getByText(/The old checkout is split/)).toBeTruthy();
});

test("a person mentions one of their sessions, and the message carries which one it was", async () => {
  const posted: unknown[] = [];
  const { api } = await chat({ task: task() }, (_, fake) => {
    fake.code.ownSessions = async () => ({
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
    const post = fake.chat.post;
    fake.chat.post = async (_org, _channel, input) => {
      posted.push(input.codingRefs);
      return new Promise<Awaited<ReturnType<typeof post>>>(() => {});
    };
  });
  expect(api).toBeTruthy();
  const box = within(screen().getByRole("main")).getByRole("combobox") as HTMLTextAreaElement;
  await typeIn(box, "How is #checkout");
  await settle(6);
  await click(screen().getByRole("option", { name: /Move the checkout to the new cart/ }));
  await press(box, "Enter");
  await settle(8);
  expect(posted).toEqual([
    [{ handle: "new-checkout", connectionId: "0f9617ac-3f17-4e7d-8ec0-5116994a05dc", sessionId: "s-1" }],
  ]);
  // Still on its way, it already says the session's name.
  const main = screen().getByRole("main").textContent;
  expect(main).toContain("Move the checkout to the new cart");
  expect(main).not.toContain("#new-checkout");
});

test("a mentioned session shows its title in the sentence, says when it goes back to work, and opens from it", async () => {
  const session: FakeSession = { task: task({ kind: "link", threadId: null }) };
  const { app, panel } = await chat(session, (state) => {
    const named = state.messages.at(-1);
    if (named) {
      named.body = "Look at #the-cart before lunch";
      named.meta = {
        codingRefs: {
          "the-cart": { id: "cart", title: "Fix the cart total", app: { id: "t3", name: "T3 Code", icon: null } },
        },
      };
    }
  });
  const named = (state: string) => screen().getByRole("button", { name: `Fix the cart total · T3 Code · ${state}` });
  expect(named("Done")).toBeTruthy();
  // An agent took a request to it: at rest nobody asks how it is, so the server says so.
  session.task = { ...session.task, state: "working", text: null };
  const socket = app.sockets.last();
  await act(async () => socket.open());
  await act(async () => socket.push({ type: "subscribed", channelId: ENG_ID }));
  await act(async () =>
    socket.push({
      type: "event",
      channelId: ENG_ID,
      event: { type: "coding.session", channelId: ENG_ID, sessionId: "cart" },
    }),
  );
  await settle(6);
  await click(named("In progress"));
  await settle(8);
  expect(panel().getByRole("heading", { name: "Fix the cart total" })).toBeTruthy();
});
