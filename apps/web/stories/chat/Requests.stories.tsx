import type { ChatStyle } from "@agenteschat/client/lib/chat-look";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { type FakeState, seedDm, withChatPrefs } from "../../test/fake-api";
import { emailToReadFirst, pagesToReadFirst } from "../../test/fakes/read-first-sample";
import { ADA_ID, ENG_ID, NOW, ORG_ID, screen, storyI18n } from "../app";
import { codingConversation } from "./coding-task";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Requests",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: [
        "components/RequestCard.tsx",
        "components/ApprovalAsk.tsx",
        "components/ChatCards.tsx",
        "components/code/CodeSuggestionCard.tsx",
        "components/code/CodingThread.tsx",
        "components/code/CodingIndicator.tsx",
        "components/ChannelSideSections.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/**
 * One conversation where Ada asks for five things in a row (a code session, an approval, a question, a secret and an
 * event), each one more of its messages (ADR 0273, addendum of 2026-12-13): no sky or face of its own, one width, and
 * one anatomy (addendum of 2026-12-14): its kind's mark and name on its first line, then what it asks, then the
 * decision. `askerId`: who the code session was suggested to.
 */
const asks =
  (style: ChatStyle, askerId?: string) =>
  (s: FakeState): FakeState => {
    const dm = seedDm(s, { type: "agent", id: ADA_ID }, { ago: 40, body: "Hi Ada" });
    const me = s.me?.user.id ?? "";
    const ada = { type: "agent", id: ADA_ID } as const;
    const run = { agentRunId: "r-asks" };
    s.messages.push(
      said("q-1", { type: "person", id: me }, "Can you group the agents in the sidebar?", 30, {}, dm),
      said("q-2", ada, "I'll look at the screenshot and find the project for this sidebar change.", 29, run, dm),
      said(
        "q-3",
        ada,
        "A code session lets me build and test the groups you open and close before the change goes in.",
        28,
        {
          ...run,
          meta: {
            codeSuggestion: {
              id: "s-1",
              agentId: ADA_ID,
              repo: "shop",
              title: "Group agents in the sidebar",
              request: "Can you group the agents in the sidebar?",
              requestMessageId: "q-1",
              askerId: askerId ?? me,
              status: "pending",
            },
          },
        },
        dm,
      ),
      said("q-4", ada, "I fixed the token refresh and opened PR #42 with its test.", 6, run, dm),
      said(
        "q-5",
        ada,
        "Approval request: Merge PR #42 into main",
        5,
        {
          ...run,
          meta: {
            approvalId: "ap-merge",
            bodyCode: "approval_request",
            bodyParams: { title: "Merge PR #42 into main" },
          },
        },
        dm,
      ),
      said(
        "q-6",
        ada,
        "",
        4,
        {
          ...run,
          meta: {
            question: {
              id: "q-ask",
              agentId: ADA_ID,
              runId: "r-asks",
              channelId: dm,
              threadId: null,
              messageId: "q-6",
              text: "Do I roll back the 9 am deploy or wait for the fix?",
              choices: ["Roll back now", "Wait for the fix"],
              status: "open",
              answer: null,
              answeredByUserId: null,
            },
          },
        },
        dm,
      ),
    );
    const secretRequest = {
      id: "00000000-0000-4000-8000-0000000000e9",
      agentId: ADA_ID,
      channelId: dm,
      threadId: null,
      messageId: "q-7",
      requestedForUserId: me,
      name: "NPM_TOKEN",
      purpose: "publish the package to npm",
      target: { kind: "env" },
      machineId: null,
      publicKey: "pk",
      status: "pending",
      expiresAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
      deliveredAt: null,
      removed: false,
    };
    // Tomorrow at 13:00 UTC, half an hour: a round time in every zone the catalog runs in.
    const start = new Date(NOW.getTime() + 24 * 60 * 60_000);
    start.setUTCHours(13, 0, 0, 0);
    s.messages.push(
      said(
        "q-7",
        ada,
        "Secret request: NPM_TOKEN",
        2,
        { ...run, meta: { secretRequestId: secretRequest.id, secretRequest } },
        dm,
      ),
      said(
        "q-8",
        ada,
        "Event proposal: Sidebar groups review",
        1,
        {
          ...run,
          meta: {
            bodyCode: "calendar_proposal",
            bodyParams: { title: "Sidebar groups review" },
            calendarProposalId: "p-review",
            calendarProposal: {
              id: "p-review",
              agentId: ADA_ID,
              requesterUserId: askerId ?? me,
              title: "Sidebar groups review",
              start: start.toISOString(),
              end: new Date(start.getTime() + 30 * 60_000).toISOString(),
              participants: [
                { type: "person", id: "u-joao" },
                { type: "agent", id: ADA_ID },
              ],
              note: "João wants to see the groups open and close before Friday.",
              status: "pending",
            },
          },
        },
        dm,
      ),
    );
    // The seed's merge request, asked here: its card is message q-5.
    const approval = s.approvals.find((a) => a.id === "ap-merge");
    if (approval)
      Object.assign(approval, {
        channelId: dm,
        threadId: null,
        messageId: "q-5",
        createdAt: ago(5),
        params: { owner: "agentes-chat", repo: "app", pullNumber: 42, merge_method: "squash" },
        why: "The tests passed and João approved the review. The merge ships the login fix.",
      });
    return withChatPrefs(s, { dmStyle: style, channelStyle: style });
  };

/** Waits for the five requests. */
const arrived = async () => {
  await waitFor(
    () => {
      if (document.querySelectorAll(".ac-msg__body > .rq").length < 5)
        throw new Error("the five requests aren't in yet");
    },
    { timeout: 5000 },
  );
};

/** In Bolhas: each request as wide as the widest bubble, its corners joined to the turn's bubbles around it. */
export const InBubbles: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: asks("bubbles"),
  play: arrived,
});

/** The secret's request out of time: how it ended, and Ask again for the person it was for. */
export const SecretExpired: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: (s) => {
    const ready = asks("bubbles")(s);
    const secret = ready.messages.find((m) => m.id === "q-7")?.meta?.secretRequest;
    Object.assign(secret as object, { status: "expired", publicKey: null });
    return ready;
  },
  play: async (context) => {
    const { t } = storyI18n(context);
    await within(document.body).findByRole("button", { name: t("approvals.again") }, { timeout: 5000 });
  },
});

/**
 * In Bolhas with the requests docked over the composer: each one waiting leaves a stub where it was asked, its plate
 * (on hover, and on a touch screen after a tap) on the bubbles' edge and its icon where their words start.
 */
export const DockedInBubbles: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: (s) => {
    const ready = asks("bubbles")(s);
    const prefs = ready.me?.organizations[0]?.chatPrefs;
    return withChatPrefs(ready, { ...prefs, dockRequests: true });
  },
  play: async () => {
    await waitFor(
      () => {
        if (document.querySelectorAll(".rq-stub").length < 3) throw new Error("the stubs aren't in yet");
      },
      { timeout: 5000 },
    );
  },
});

/** One open question over the composer, with bold words: its tray follows the field, its stub reads without the marks. */
export const DockedQuestion: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state(s) {
    const ada = { type: "agent", id: ADA_ID } as const;
    const dm = seedDm(s, ada, { ago: 5, body: "How can I help?" });
    s.approvals = s.approvals.filter((a) => a.agentId !== ADA_ID);
    s.messages.push(
      said("m-card", { type: "person", id: s.me?.user.id ?? "" }, "Is my card worth its yearly fee?", 2, {}, dm),
      said(
        "m-ask",
        ada,
        "",
        1,
        {
          agentRunId: "r-card",
          meta: {
            question: {
              id: "q-card",
              agentId: ADA_ID,
              runId: "r-card",
              channelId: dm,
              threadId: null,
              messageId: "m-ask",
              text: "In the bank's app, is your card earning **points or cashback**?",
              choices: [],
              status: "open",
              answer: null,
              answeredByUserId: null,
            },
          },
        },
        dm,
      ),
    );
    return withChatPrefs(s, { dmStyle: "bubbles", dockRequests: true });
  },
  async play() {
    await waitFor(
      () => {
        if (!document.querySelector(".rq--docked .rq__lead b, .rq--docked .rq__lead strong"))
          throw new Error("the question isn't over the composer");
      },
      { timeout: 5000 },
    );
  },
});

/** A first read needs access that will outlast it. Both the scope and the intended use precede the decision. */
export const ConnectorAccess: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state(s) {
    const ada = { type: "agent", id: ADA_ID } as const;
    const dm = seedDm(s, ada, { ago: 5, body: "How can I help?" });
    const base = s.approvals.find((a) => a.id === "ap-merge");
    if (!base) throw new Error("Missing approval");
    s.approvals = s.approvals.filter((a) => a.agentId !== ADA_ID);
    const title = "Turn on: GitHub";
    s.approvals.push({
      ...base,
      id: "ap-access",
      runId: "r-access",
      channelId: dm,
      threadId: null,
      messageId: "m-access",
      tool: "request_permission",
      scope: "",
      title,
      detail: "",
      params: { permission: "connector:conn-gh" },
      why: "I'll read the open pull requests in acme/shop and list the ones waiting for your review. I won't change any of them.",
      createdAt: ago(1),
    });
    s.messages.push(
      said(
        "m-review",
        { type: "person", id: s.me?.user.id ?? "" },
        "Which PRs need my review in acme/shop?",
        2,
        {},
        dm,
      ),
      said("m-access", ada, "", 1, { agentRunId: "r-access", meta: { approvalId: "ap-access" } }, dm),
    );
    return withChatPrefs(s, { dmStyle: "bubbles", dockRequests: true });
  },
  async play() {
    await waitFor(
      () => {
        const card = document.querySelector('.rq--docked[data-ask-id="ap-access"]');
        if (
          !card?.querySelector(".rq__where") ||
          !card.querySelector(".rq__why") ||
          !card.querySelector("[data-approve]")
        )
          throw new Error("Waiting for the scope, first use and decision");
      },
      { timeout: 5000 },
    );
  },
});

/** A request to read first, whole on its card: the outsider's email, the line that says why, the answer, its decision. */
const readFirst = (make: (s: FakeState) => unknown): StoryObj =>
  screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: (s) => {
      make(s);
      return s;
    },
    play: async () => {
      await within(document.body).findByText(/Read it before you approve/, {}, { timeout: 5000 });
    },
  });
export const EmailToReadFirst: StoryObj = readFirst((s) => emailToReadFirst(s, { now: NOW.getTime() }));
/** At its worst: 18 long addresses, a long question folded, sixty paragraphs. */
export const LongEmailToReadFirst: StoryObj = {
  ...readFirst((s) => emailToReadFirst(s, { long: true, now: NOW.getTime() })),
  tags: ["long-text"],
};
/** An email with files, on the card's face before the decision: one of the Drive, a long name, one it forwards. */
export const EmailWithFiles: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  state: (s) => {
    const approval = emailToReadFirst(s, { now: NOW.getTime() });
    approval.readFirst = false;
    if (approval.email)
      approval.email.files = [
        { id: "f-1", version: 1, name: "October invoice.pdf", size: 84_000 },
        {
          id: "f-2",
          version: null,
          name: "Supply agreement between Acme and Northwind, second revision with annexes, signed.docx",
          size: 310_000,
        },
        { id: null, version: null, name: "order.zip", size: 9_400_000 },
      ];
    return s;
  },
  play: async () => {
    await within(document.body).findByText("order.zip", {}, { timeout: 5000 });
  },
});

/** Pages to open after looking inside: every address whole. */
export const PagesToReadFirst: StoryObj = { ...readFirst(pagesToReadFirst), tags: ["long-text"] };

/** Without bubbles: each request a card's width, under its message's name. */
export const InComfortable: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: asks("comfortable"),
  play: arrived,
});

/** In Esquerda: the same cards under each message's name, every row on the left (ADR 0273, addendum of 2026-12-14). */
export const InLeft: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: asks("left"),
  play: arrived,
});

/** In Compacto: the same cards in the tight rhythm, a card's anatomy unchanged. */
export const InCompact: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: asks("compact"),
  play: arrived,
});

/** Both requests are for other people. A long list of approvers gets its own line below the title. */
export const WaitingForSomeoneElse: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state(s) {
    const ready = asks("bubbles", "u-joao")(s);
    const approval = ready.approvals.find((a) => a.id === "ap-merge");
    if (!approval) throw new Error("Missing merge request");
    ready.messages = ready.messages.filter(
      (m) => m.channelId !== approval.channelId || !["q-6", "q-7", "q-8"].includes(m.id),
    );
    approval.canDecide = false;
    approval.approvers = {
      label: "Rui Almeida, Jo Castro and Marina Lima",
      requestedByUserId: null,
      requesterDecides: false,
    };
    return ready;
  },
  async play() {
    await waitFor(
      () => {
        const card = document.querySelector('[data-ask-id="ap-merge"]');
        const title = card?.querySelector(".rq__top-words");
        const names = card?.querySelector(".rq__waits");
        if (!title || !names?.textContent?.includes("Marina Lima")) throw new Error("Waiting for the approvers");
        if (title.getBoundingClientRect().bottom > names.getBoundingClientRect().top + 1)
          throw new Error("The approvers are crowding the title");
      },
      { timeout: 5000 },
    );
  },
});

/**
 * Two of Ada's own requests (`request_approval`, ADR 0126), one refused and one approved, each answered by her reply:
 * decided, a request stays its card (in Bolhas the agent's bubble), its title and why kept, how it ended in the
 * buttons' place, and "Details" opening her words alone, never the tool's values.
 */
const decided =
  (style: ChatStyle) =>
  (s: FakeState): FakeState => {
    const dm = seedDm(s, { type: "agent", id: ADA_ID }, { ago: 40, body: "Hi, what should I test?" });
    const me = s.me?.user.id ?? "";
    const ada = { type: "agent", id: ADA_ID } as const;
    const base = s.approvals.find((a) => a.id === "ap-merge");
    if (!base) return s;
    // Only these two of hers: none asked before them still waits, so neither says it waits behind one.
    s.approvals = s.approvals.filter((a) => a.agentId !== ADA_ID);
    const ask = (id: string, messageId: string, title: string, status: "approved" | "refused", minutes: number) => ({
      ...base,
      id,
      tool: "request_approval",
      scope: "",
      connectionId: null,
      connector: null,
      channelId: dm,
      threadId: null,
      messageId,
      title,
      detail: "After the decision I only say in the chat whether it was approved or refused. Nothing else changes.",
      params: {
        summary: title,
        details: "After the decision I only say in the chat whether it was approved or refused. Nothing else changes.",
      },
      why: "You asked for a test of the approval flow: approving or refusing changes nothing.",
      status,
      reason: status === "refused" ? "Wait for the finance team's review before notifying everyone." : null,
      createdAt: ago(minutes),
      decidedAt: ago(minutes - 1),
      decidedByUserId: me,
      canDecide: true,
    });
    s.approvals.push(
      ask("ap-test-1", "d-2", "Test card: approving or refusing changes nothing", "refused", 20),
      ask("ap-test-2", "d-5", "Test card 2: approving or refusing changes nothing", "approved", 10),
    );
    const card = (id: string, approvalId: string, title: string, minutes: number) =>
      said(
        id,
        ada,
        `Approval request: ${title}`,
        minutes,
        { meta: { approvalId, bodyCode: "approval_request", bodyParams: { title } } },
        dm,
      );
    s.messages.push(
      said("d-1", { type: "person", id: me }, "Send me a test card", 22, {}, dm),
      card("d-2", "ap-test-1", "Test card: approving or refusing changes nothing", 20),
      said("d-3", ada, "You refused the card, so I changed nothing and won't try again.", 18, {}, dm),
      said("d-4", { type: "person", id: me }, "Send another one", 12, {}, dm),
      card("d-5", "ap-test-2", "Test card 2: approving or refusing changes nothing", 10),
      said("d-6", ada, "You approved the test card. Nothing stands behind it, so nothing changed.", 8, {}, dm),
    );
    return withChatPrefs(s, { dmStyle: style, channelStyle: style });
  };

/** Waits for the two decided requests. */
const settled = async () => {
  await waitFor(
    () => {
      const cards = document.querySelectorAll(".rq--ended");
      if (cards.length < 2) throw new Error("the two decided requests aren't in yet");
      for (const card of cards) {
        const title = card.querySelector(".rq__top-words");
        const result = card.querySelector(".rq__result-text");
        const note = card.querySelector(".rq__result-note p");
        if (!title || !result || (card.querySelector('[data-tone="danger"]') && !note))
          throw new Error("Waiting for the decision and reason");
        const edge = title.getBoundingClientRect().left;
        for (const line of [result, note]) {
          if (line && Math.abs(line.getBoundingClientRect().left - edge) > 1)
            throw new Error("Decision and reason must line up with the request title");
        }
      }
    },
    { timeout: 5000 },
  );
};

/** Decided in Bolhas: each request stays Ada's bubble, how it ended where its buttons were. */
export const DecidedInBubbles: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: decided("bubbles"),
  play: settled,
});

/** Decided without bubbles: each request stays its white card under her name. */
export const DecidedInComfortable: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: decided("comfortable"),
  play: settled,
});

function codingTask(over: Parameters<typeof codingConversation>[0]) {
  return screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}?thread=coding`, codingConversation(over));
}

export const CodingQuestion: StoryObj = { ...codingTask({}), tags: ["long-text", "narrow"] };
export const CodingReview: StoryObj = codingTask({
  state: "completed",
  provider: "orca",
  targetLabel: "devbox-02",
  changes: { files: 5, additions: 86, deletions: 24 },
  url: null,
  text: "The change covers guest carts and signed-in users.",
  prUrl: "https://example.com/shop/pull/17",
  prState: "open",
  ci: "passed",
});
export const CodingLaunchFailed: StoryObj = {
  ...codingTask({
    state: "failed",
    title: "Keep the checkout total visible when the order contains multiple discounts",
    branch: null,
    text: null,
    url: null,
    canControl: false,
  }),
  tags: ["mid-width", "narrow", "long-text"],
};
export const CodingOffline: StoryObj = codingTask({ state: "disconnected", text: null });
export const CodingWorking: StoryObj = codingTask({
  state: "working",
  text: "Testing the fix in the browser.",
  changes: { files: 3, additions: 42, deletions: 11 },
  prUrl: "https://example.com/shop/pull/17",
  prState: "open",
  ci: "pending",
});
export const CodingReader: StoryObj = codingTask({
  state: "working",
  text: "Testing the fix in the browser.",
  targetLabel: null,
  canControl: false,
});

export const CodingParallel: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  ...codingConversation({}, true),
  play: async () => {
    for (const app of ["t3", "orca"]) {
      const { link, bubble } = await waitFor(() => {
        const mark = document.querySelector(`.coding-card [data-mark="${app}"]`);
        const link = mark?.closest(".coding-card");
        const bubble = link?.closest(".ac-msg__body")?.querySelector(".ac-msg__text");
        if (!bubble || !link) throw new Error(`Missing the session card for ${app}`);
        return { link, bubble };
      });
      await expect(link.getBoundingClientRect().left).toBeCloseTo(bubble.getBoundingClientRect().left, 0);
    }
  },
});
export const CodingApproval: StoryObj = screen(
  `/org/${ORG_ID}/dm/agent/${ADA_ID}`,
  codingConversation({ provider: "orca", waitingFor: "approval", text: null, url: null, targetLabel: "devbox" }),
);
export const CodingChecksFailed: StoryObj = screen(
  `/org/${ORG_ID}/dm/agent/${ADA_ID}`,
  codingConversation(
    {
      state: "completed",
      text: "The change is in the pull request.",
      prUrl: "https://example.com/shop/pull/17",
      prState: "open",
      ci: "failed",
    },
    true,
  ),
);
export const CodingNoBranch: StoryObj = codingTask({
  state: "working",
  branch: null,
  text: "I reproduced it. The coupon clears, but the shipping fee stays the same.",
});
export const CodingPermission: StoryObj = codingTask({ state: "waiting", branch: null, text: null });
export const CodingDetails: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}?thread=coding`, {
  ...codingConversation({
    state: "completed",
    text: "The change covers guest carts and signed-in users.",
    changes: { files: 3, additions: 42, deletions: 11 },
    prUrl: "https://example.com/shop/pull/17",
    prState: "open",
    ci: "passed",
  }),
  play: async () => {
    const details = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(".thread-head .coding-details-toggle");
      if (!button) throw new Error("Waiting for session details");
      return button;
    });
    details.click();
    await waitFor(() => {
      if (!document.querySelector(".coding-panel__foot")) throw new Error("Waiting for the session");
    });
  },
});
export const CodingThread: StoryObj = screen(
  `/org/${ORG_ID}/dm/agent/${ADA_ID}?thread=coding`,
  codingConversation(
    {
      state: "working",
      text: "Both cases pass. I am checking the layout on mobile now.",
      changes: { files: 3, additions: 42, deletions: 11 },
      prUrl: "https://example.com/shop/pull/17",
      prState: "open",
      ci: "pending",
    },
    true,
  ),
);

export const CodingOrcaSession: StoryObj = screen(
  `/org/${ORG_ID}/dm/agent/${ADA_ID}?thread=coding`,
  codingConversation({
    provider: "orca",
    targetLabel: "devbox",
    url: null,
    state: "working",
    text: "Both cases pass. I am checking the layout on mobile now.",
  }),
);
