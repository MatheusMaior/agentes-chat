import type { CodingTask } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import {
  daysOfSteps,
  type FakeSession,
  FIXED_FILES,
  fixSteps,
  MANY_FILES,
  withSessions,
} from "../../test/fakes/coding";
import { ADA_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Coding sessions",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: [
        "components/code/CodingTaskCard.tsx",
        "components/code/CodingPanel.tsx",
        "components/code/CodingFiles.tsx",
        "components/code/CodingRef.tsx",
        "components/code/SessionParts.tsx",
        "components/code/SessionTrace.tsx",
        "components/code/session-context.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const PULL = { prUrl: "https://github.com/acme/shop/pull/318", prState: "open" } as const;
const ASKED =
  "Should the shipping go back to the full price when the coupon goes?\n• Yes, full price\n• No, keep it free";
const DONE =
  "Removing a coupon now works the total out again, shipping included. The test that caught it covers guests and signed-in people.";

const session = (over: Partial<CodingTask> = {}, rest: Omit<FakeSession, "task"> = {}): FakeSession => ({
  task: {
    id: "cart",
    kind: "task",
    threadId: "coding",
    provider: "t3",
    project: "acme/shop",
    targetLabel: "Engineering",
    branch: "fix/cart-coupon",
    title: "Recalculate the cart after removing a coupon",
    state: "completed",
    text: DONE,
    url: "t3-thread://v2/env/mcp:launch:ab2",
    prUrl: null,
    prState: null,
    ci: null,
    canControl: true,
    canMerge: false,
    tracksSteps: true,
    startedAt: new Date(NOW.getTime() - 12 * 60_000).toISOString(),
    updatedAt: new Date(NOW.getTime() - 20_000).toISOString(),
    ...over,
  } as CodingTask,
  ...rest,
});

const WORKING = session(
  { state: "working", text: null },
  {
    steps: fixSteps().map((s, i, all) => (i === all.length - 1 ? { ...s, status: "running" } : s)),
    files: FIXED_FILES,
  },
);
const ASKING = session({ state: "waiting", waitingFor: "answer", text: ASKED }, { steps: fixSteps(ASKED) });
const READY = session(
  { ...PULL, ci: "passed", canMerge: true, changes: { files: 3, additions: 47, deletions: 5 } },
  { steps: fixSteps(DONE), files: FIXED_FILES },
);
const LONG = (): FakeSession =>
  session(
    {
      ...PULL,
      ci: "passed",
      canMerge: true,
      title: "Move the checkout to the new cart",
      branch: "feat/new-cart",
      changes: { files: 24, additions: 1051, deletions: 611 },
      text: "The totals match on all 1,204 orders from last month, so I removed the old cart.",
      startedAt: new Date(NOW.getTime() - 3 * 86_400_000).toISOString(),
    },
    { ...daysOfSteps(), files: MANY_FILES },
  );
const ORCA = session(
  {
    ...PULL,
    provider: "orca",
    targetLabel: "devbox",
    url: null,
    ci: "passed",
    canMerge: true,
    tracksSteps: false,
    changes: { files: 3, additions: 47, deletions: 5 },
  },
  { files: FIXED_FILES, words: [{ id: "o1", userId: null, text: DONE, at: NOW.toISOString() }] },
);

/** Someone asked Ada for a change in #eng, and the session she started is under her answer. */
const chat = (row: FakeSession) => ({
  state: (s: FakeState) => {
    const me = { type: "person", id: s.me?.user.id ?? "" } as const;
    const ada = { type: "agent", id: ADA_ID } as const;
    s.messages.push(
      said("asked", me, "The total stays wrong after someone removes a coupon. Can you fix it?", 14),
      said("coding", ada, "On it. I'll reproduce it with a test first.", 13, {
        meta: { codingTask: { id: row.task.id, requestId: "asked", acknowledged: true } },
      }),
    );
    return s;
  },
  prepare: (api: Parameters<typeof withSessions>[0]) => withSessions(api, [row]),
});
const card = (row: FakeSession): StoryObj => screen(`/org/${ORG_ID}/c/${ENG_ID}`, chat(row));
const find = <T extends Element>(selector: string) =>
  waitFor(() => {
    const el = document.querySelector<T>(selector);
    if (!el) throw new Error(`Waiting for ${selector}`);
    return el;
  });
const panel = (row: FakeSession, then?: () => Promise<unknown>): StoryObj =>
  screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    ...chat(row),
    play: async () => {
      await userEvent.click(await find(".coding-card__head"));
      await find(".coding-panel__flow > *");
      await then?.();
    },
  });

export const Opening: StoryObj = card(session({ state: "starting", text: null }));
export const Working: StoryObj = { ...card(WORKING), tags: ["narrow"] };
export const Asking: StoryObj = { ...card(ASKING), tags: ["narrow"] };
export const AskingOthers: StoryObj = card({ ...ASKING, task: { ...ASKING.task, canControl: false } });
export const Permission: StoryObj = card(
  session({ state: "waiting", waitingFor: "app", text: null }, { steps: fixSteps() }),
);
export const Ready: StoryObj = { ...card(READY), tags: ["narrow"] };
export const ChecksFailed: StoryObj = card({ ...READY, task: { ...READY.task, ci: "failed" } });
export const Merged: StoryObj = card({ ...READY, task: { ...READY.task, prState: "merged", canMerge: false } });
export const Stopped: StoryObj = card(session({ state: "stopped", text: null }, { steps: fixSteps().slice(0, 7) }));
export const Offline: StoryObj = card(session({ state: "disconnected", text: null }, { steps: fixSteps() }));
export const Orca: StoryObj = card(ORCA);
export const LongTitle: StoryObj = {
  ...card(
    session(
      {
        ...PULL,
        ci: "pending",
        title: "Keep the checkout total visible when the order has several discounts, a gift card and split payments",
        project: "acme/storefront-and-checkout-services",
        branch: "fix/keep-the-checkout-total-visible-with-several-discounts",
        changes: { files: 214, additions: 18_402, deletions: 9_377 },
      },
      { ...daysOfSteps() },
    ),
  ),
  tags: ["narrow", "long-text"],
};

export const PanelWorking: StoryObj = panel(WORKING);
export const PanelAsking: StoryObj = { ...panel({ ...ASKING, files: FIXED_FILES }), tags: ["narrow"] };
export const PanelReview: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    ...chat(READY),
    play: async () => {
      await userEvent.click(await find(".coding-card__acts button"));
      await find(".coding-line");
      await userEvent.click(await find('.coding-line[data-kind="add"] .coding-line__add'));
      await find(".coding-note textarea");
    },
  }),
  tags: ["narrow"],
};
export const PanelDays: StoryObj = { ...panel(LONG()), tags: ["narrow"] };
export const PanelOrca: StoryObj = panel(ORCA);

/** An app nobody here adapted, by the JSON its server declares. */
const RUNS = { id: null, name: "Acme Runs", icon: null };
const T3 = { id: "t3" as const, name: "T3 Code", icon: null };

/** A person names one of their own sessions: its title and how it stands, in the sentence. */
export const Mentioned: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  state: (s: FakeState) => {
    const me = { type: "person", id: s.me?.user.id ?? "" } as const;
    s.messages.push(
      said("named", me, "Before #cart-coupon goes in, can someone look at the shipping rule in #new-cart?", 3, {
        meta: {
          codingRefs: {
            "cart-coupon": { id: "cart", title: "Coupon lost when a quantity changes", app: T3 },
            "new-cart": { id: "long", title: "Move the checkout to the new cart", app: RUNS },
          },
        },
      }),
    );
    return s;
  },
  prepare: (api) => {
    const long = LONG();
    withSessions(api, [
      { ...WORKING, task: { ...WORKING.task, kind: "link", threadId: null } },
      { ...long, task: { ...long.task, id: "long", kind: "link", threadId: null, provider: "mcp", app: RUNS } },
    ]);
  },
  play: async () => {
    await userEvent.hover(await find(".coding-ref"));
    await find(".coding-ref-card .coding-card");
  },
});

/** "#" lists the person's sessions after the channels, app by app: T3 Code's, and those of a server that
 * only declares it has some. */
export const MentionMenu: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  prepare: (api) => {
    const own = [WORKING, LONG(), ASKING].map(({ task }, i) => ({
      connectionId: i === 2 ? "runs" : "t3",
      app: i === 2 ? RUNS : T3,
      id: `s${i}`,
      handle: ["cart-coupon", "new-cart", "receipts-pdf"][i] ?? "",
      title: i === 2 ? "Export receipts as PDF" : task.title,
      project: task.project ?? "",
      state: task.state,
      updatedAt: task.updatedAt,
    }));
    api.code.ownSessions = async () => ({ connected: true, sessions: own });
  },
  play: async () => {
    const box = await find<HTMLTextAreaElement>(".composer textarea, [role=combobox]");
    await userEvent.type(box, "Look at #c");
    await waitFor(() => {
      if (!document.body.textContent?.includes("Move the checkout")) throw new Error("Waiting for the sessions");
    });
  },
});
