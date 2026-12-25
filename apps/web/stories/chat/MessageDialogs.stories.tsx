import type { Message } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { filesScreen } from "../files/page";
import { dialogOpen, keyFocus, onPage, press } from "../plays";
import { edited } from "../shell/shell";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Message dialogs",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: [
        "components/MessageFeedback.tsx",
        "components/SaveToWiki.tsx",
        "components/TableCard.tsx",
        "components/MessageReceipts.tsx",
        "components/ReturnLine.tsx",
        "components/NoAi.tsx",
        "components/VoiceSetupDialog.tsx",
        "components/UsageQueue.tsx",
        "components/UsagePauseCard.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;
const page = () => within(document.body);
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

/** The row of a message, found by its words: its actions show on hover only, which a touch screen has none of. */
async function hoverMessage(words: RegExp) {
  const [text] = await page().findAllByText(words, {}, { timeout: 5000 });
  const row = (text as HTMLElement).closest("article") ?? (text as HTMLElement);
  await userEvent.hover(row);
  return within(row as HTMLElement);
}

/** Correct reply, from the actions on an agent's answer: what it should have said, for it to learn. */
export const CorrectReply: StoryObj = screen(ENG, {
  play: async () => {
    const row = await hoverMessage(/^Found it:/);
    await userEvent.click(await row.findByRole("button", { name: "Correct reply" }, { timeout: 5000 }), {
      pointerEventsCheck: 0,
    });
    await dialogOpen("Correct Ada's reply");
  },
});

/** Save to wiki, from a message's menu: the message becomes a page. */
export const SaveToWiki: StoryObj = filesScreen(ENG, {
  play: async () => {
    const row = await hoverMessage(/login has been answering/);
    await userEvent.click(await row.findByRole("button", { name: "More message actions" }, { timeout: 5000 }), {
      pointerEventsCheck: 0,
    });
    await userEvent.click(await page().findByRole("menuitem", { name: "Save to wiki" }, { timeout: 5000 }));
    await dialogOpen();
  },
});

const TABLE = [
  "Here is where each check stands:",
  "",
  "| Check | Result | Owner | Link |",
  "|---|---|---|---|",
  "| Login | 401 after the deploy | Ada | https://status.example.com/login |",
  "| Refresh token | Compares seconds with milliseconds | Ada | https://example.com/pulls/42 |",
  "| Sign-up | Passing | Atlas | https://status.example.com/signup |",
  "| Password reset | Passing | Atlas | https://status.example.com/reset |",
  "| Billing page | Not checked yet | Walter | https://example.com/billing |",
  "| Invitations | Passing | João | https://example.com/invites |",
  "| Webhooks | Slow, 2.4 s on average | Ada | https://example.com/webhooks |",
].join("\n");

const withTable = edited((s) => {
  s.messages.push(said("m-table", { type: "agent", id: ADA_ID }, TABLE, 30, { agentRunId: "r-table" }));
});

/** A table in an agent's reply, opened full screen. */
export const TableFullScreen: StoryObj = screen(ENG, {
  state: withTable,
  play: async () => {
    const [full] = await page().findAllByRole("button", { name: "Full screen" }, { timeout: 5000 });
    await userEvent.click(full as HTMLElement);
    await dialogOpen("Table");
  },
});

const withReceipt = edited((s) => {
  const ask = s.messages.find((m) => m.id === "m-1");
  if (ask)
    (ask as Message & { receipts?: unknown }).receipts = {
      seenBy: [ADA_ID, ATLAS_ID],
      pickedBy: [ADA_ID],
      handled: [{ agentId: ADA_ID, runId: "r-1", status: "done" }],
      blocked: [],
      referenced: [ATLAS_ID],
    };
});

/** A message's receipt opened: which agents saw it, which one answered, and why. */
export const ReceiptOpen: StoryObj = screen(ENG, {
  state: withReceipt,
  play: async () => {
    // An earlier message reveals its check on keyboard focus or hover.
    await keyFocus(await onPage('article[data-message-id="m-1"] .ac-receipt__check'));
    await userEvent.keyboard("{Enter}");
    await dialogOpen("Agents");
  },
});

const withReturns = (s: FakeState) => {
  s.followUps = [
    {
      messageId: "fu-1",
      agentId: ADA_ID,
      channelId: ENG_ID,
      channelKind: "channel",
      channelName: "eng",
      threadId: null,
      at: at(48),
      about: "check that the login stays fixed after the next deploy",
      runId: "r-fu-1",
      replyMessageId: null,
      held: false,
      canCancel: true,
    },
    {
      messageId: "fu-2",
      agentId: ATLAS_ID,
      channelId: ENG_ID,
      channelKind: "channel",
      channelName: "eng",
      threadId: null,
      at: at(24 * 60 + 300),
      about: "send the weekly numbers",
      runId: "r-fu-2",
      replyMessageId: null,
      held: false,
      canCancel: false,
    },
  ];
  return s;
};

/** The line above the composer when agents will come back later: Ada's return, then the list behind its button. */
export const FollowUps: StoryObj = screen(ENG, {
  state: withReturns,
  play: async () => {
    const [more] = await page().findAllByRole("button", { name: "Follow-ups" }, { timeout: 5000 });
    await userEvent.click(more as HTMLElement);
    await dialogOpen("Follow-ups");
  },
});

/** A message with what looks like an API key: before it goes out, the composer asks. */
export const KeyInMessage: StoryObj = screen(ENG, {
  play: async () => {
    const box = await page().findByRole("combobox", { name: "Message #eng" }, { timeout: 5000 });
    await userEvent.click(box);
    await userEvent.paste("Use this one: sk-ant-api03-FAKEKEY0000EXAMPLE0000ONLY");
    await userEvent.click(await onPage(".ac-composer__send"));
    await dialogOpen("This looks like an API key");
  },
});

const voiceNotReady = (owner: { userId: string; name: string }) => (s: FakeState) => {
  s.media = { ...s.media, speechState: "none", speechOwner: owner };
  return s;
};

const pressMic = async () => {
  const [mic] = await page().findAllByRole("button", { name: "Record audio" }, { timeout: 5000 });
  await userEvent.click(mic as HTMLElement);
};

/** The first press of the microphone for the server's owner, where voice does not become text yet: the ways to choose. */
export const VoiceSetupOwner: StoryObj = screen(ENG, {
  state: (s) => {
    s.speechKey = { provider: null, hint: null, state: "off", envProviders: [] };
    return voiceNotReady({ userId: "u-walter", name: "Walter" })(s);
  },
  play: async () => {
    await pressMic();
    await dialogOpen("Choose what turns voice into text");
  },
});

/** The same press for anyone else: ask the owner, or record anyway. */
export const VoiceSetupMember: StoryObj = screen(ENG, {
  state: voiceNotReady({ userId: "u-joao", name: "João" }),
  play: async () => {
    await pressMic();
    await dialogOpen("Voice isn't on here yet");
  },
});

const waitingNote = said("w-line", { type: "agent", id: ATLAS_ID }, "The Claude plan hit its limit", 5, {
  agentRunId: "r-w-line",
  meta: {
    bodyCode: "plan_limit_wait_unknown",
    bodyParams: { plan: "Claude" },
    usageWait: { code: "plan_limit", runId: "r-w-line", forUserId: "u-joao" },
  },
} as Partial<Message>);

/** The ⋯ at the end of the note's line: what can be done about the wait. */
const noteMenu = async () => {
  const line = await onPage('article[data-message-id="w-line"] .rq-open');
  await userEvent.click(within(line).getByRole("button", { name: "More options" }));
};

const row = (runId: string, over: Record<string, unknown> = {}) => ({
  runId,
  kind: "conversation" as const,
  channelId: ENG_ID,
  threadId: null,
  channelKind: "channel",
  channelName: "eng",
  messageId: "m-1",
  askers: ["u-joao"],
  since: at(-3 * 24 * 60),
  after: { count: 12, names: ["Walter", "Ada"] },
  state: "queued" as const,
  title: null,
  mayStop: true,
  ...over,
});

const withQueue = edited((s) => {
  s.messages.push(waitingNote);
  s.usageQueues = {
    [ATLAS_ID]: {
      agentId: ATLAS_ID,
      reason: "plan",
      plan: "Claude",
      resetsAt: null,
      sharedWith: [ADA_ID],
      chain: 2,
      rows: [
        row("r-a", { state: "answering" }),
        row("r-b"),
        row("r-c", { channelName: "sales", askers: ["u-joao"], mayStop: false }),
      ],
      hidden: 1,
      mayStopAll: true,
      closed: [],
    },
  };
});

/** An agent at its plan's limit with no other account: its note, and one more account as the way out, behind its ⋯. */
export const PlanLimitNote: StoryObj = screen(ENG, {
  state: edited((s) => {
    s.messages.push(waitingNote);
  }),
  play: async () => {
    await noteMenu();
    await expect(await page().findByRole("menuitem", { name: "Connect an AI" }, { timeout: 5000 })).toBeVisible();
  },
});

/** An agent at its plan's limit: what it picks up when the plan is back, in order. */
export const UsageQueue: StoryObj = screen(ENG, {
  state: withQueue,
  play: async () => {
    await noteMenu();
    await press("See queue", "menuitem");
    await dialogOpen();
  },
});
