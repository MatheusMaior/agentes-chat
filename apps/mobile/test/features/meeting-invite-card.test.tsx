import { expect, test } from "bun:test";
import {
  ApiError,
  type MeetingInviteAnswer,
  type MeetingInviteCard,
  type Message,
  useMessages,
} from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { act } from "react";
import {
  ADA_ID,
  controls,
  ENG_ID,
  GENERAL_ID,
  ORG_ID,
  phone,
  press,
  seedState,
  settle,
  show,
  until,
  words,
} from "../render";

const { connect, live, openChat, sockets } = await import("../chat");
const { EventLine } = await import("../../src/features/chat/EventLine");

const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

const cardOf = (patch: Partial<MeetingInviteCard> = {}): MeetingInviteCard => ({
  inviteId: "i1",
  platform: "meet",
  title: "Design review",
  startsAt: at(50 * HOUR),
  endsAt: at(51 * HOUR),
  repeats: false,
  role: "organizer",
  organizer: null,
  state: "asked",
  by: null,
  soon: false,
  joined: false,
  error: null,
  ...patch,
});
const guest = { role: "guest", organizer: "sam@example.com" } as const;
const going = { state: "going", by: "yes" } as const;

const line = (card: object, id = "msg-invite", createdAt = at(-MIN)): Message => ({
  ...(seedState().messages[0] as Message),
  id,
  channelId: GENERAL_ID,
  author: { type: "agent", id: ADA_ID },
  body: "Lodi: meeting invitation",
  createdAt,
  meta: { bodyCode: "meeting_invite", bodyParams: { name: "Lodi" }, meetingInvite: card } as Message["meta"],
});
const draw = (card: object, { writes = true, ...options }: Parameters<typeof show>[1] & { writes?: boolean } = {}) =>
  show(<EventLine message={line(card)} gap={0} canWrite={writes} />, options);

/** The invitation's messages from the conversation's own, as its list draws them: an answer changes them there. */
function Conversation() {
  const messages = useMessages(ORG_ID, GENERAL_ID).data?.filter((m) => m.id.startsWith("msg-invite")) ?? [];
  return messages.map((m) => <EventLine key={m.id} message={m} gap={0} canWrite />);
}
const holding = (...messages: Message[]) => {
  const state = seedState();
  state.messages.push(...messages);
  return state;
};
/** What the server keeps on a message from now on, said to nobody. */
const store = (state: ReturnType<typeof seedState>, id: string, meetingInvite: MeetingInviteCard) => {
  const held = state.messages.find((m) => m.id === id);
  if (held) held.meta = { ...held.meta, meetingInvite };
};

test("the organizer is asked with Yes, No and Always, all held while the answer goes, then Undo", async () => {
  const card = cardOf();
  const sent: MeetingInviteAnswer[] = [];
  let answer = Promise.withResolvers<MeetingInviteCard>();
  await show(<Conversation />, {
    state: holding(line(card)),
    server: (api) => {
      api.calls.answerMeetingInvite = (_, id, what) => {
        expect(id).toBe("i1");
        sent.push(what);
        return answer.promise;
      };
    },
  });
  expect(words()).toContain("Lodi · Google Meet");
  expect(words()).toContain("You invited Lodi to Design review, ");
  expect(words()).toContain(formatTime("en", card.startsAt));
  expect(words()).not.toContain("repeats");
  expect(controls()).toEqual(["Yes", "No", "Always join meetings I organize"]);
  await press("Yes");
  expect(controls()).toEqual(["Yes (off)", "No (off)", "Always join meetings I organize (off)"]);
  answer.resolve({ ...card, ...going });
  await settle();
  expect(words()).toContain("I'll be there ");
  // The sentence no longer names it: its title stays on the card.
  expect(words()).toContain("Design review");
  expect(controls()).toEqual(["Undo"]);
  answer = Promise.withResolvers();
  await press("Undo");
  answer.resolve(card);
  await settle();
  expect(sent).toEqual(["yes", "undo"]);
  expect(controls()).toEqual(["Yes", "No", "Always join meetings I organize"]);
});

test("each state says where the invitation stands and offers what still fits", async () => {
  const soon = { ...going, soon: true, startsAt: at(9 * MIN), endsAt: at(HOUR) };
  const past = { startsAt: at(-2 * HOUR), endsAt: at(-HOUR) };
  const cases: [Partial<MeetingInviteCard>, string, string[]][] = [
    [
      { repeats: true },
      "Your answer is for this one and every time it repeats.",
      ["Yes", "No", "Always join meetings I organize"],
    ],
    [guest, "organized by sam@example.com.", ["Yes", "No"]],
    [{ ...guest, ...going }, "I'll be there ", ["Undo"]],
    [{ ...going, repeats: true }, ", and every time it repeats.", ["Undo"]],
    [{ ...going, by: "always" }, ", and at the next meetings you organize.", ["Undo"]],
    [{ state: "no" }, "I won't go.", ["Undo"]],
    [{ state: "no", repeats: true }, "I won't go to this one or any time it repeats.", ["Undo"]],
    [{ ...guest, state: "no", repeats: true }, "I won't go.", ["Undo"]],
    [soon, "I'm joining Design review at ", ["Skip"]],
    [{ ...soon, by: "always" }, "I'm joining Design review at ", ["Skip", "Ask me first"]],
    [{ ...soon, repeats: true }, "I'm joining Design review at ", ["Skip", "Ask me first"]],
    [{ ...soon, by: "always", joined: true }, "I'm joining Design review at ", []],
    [{ ...soon, state: "skipped" }, "I won't join.", ["Undo"]],
    [{ ...soon, state: "skipped", startsAt: at(-MIN) }, "I won't join.", []],
    [{ state: "changed" }, "The link or the organizer changed, so I'm asking again.", []],
    [{ state: "off" }, "Design review is off, so I won't go.", []],
    [{ state: "past" }, "Design review is over.", []],
    // Nobody answered, and it ran out before the server said so.
    [past, "Design review is over.", []],
    [{ title: "" }, "You invited Lodi to Untitled meeting, ", ["Yes", "No", "Always join meetings I organize"]],
  ];
  for (const [patch, says, answers] of cases) {
    await draw(cardOf(patch));
    expect(words()).toContain(says);
    // On the guest list, Lodi is let in with nobody asked.
    expect(words()).not.toContain("let Lodi in");
    expect(controls()).toEqual(answers);
  }
});

test("a guest at a repeating meeting reads no promise about its other dates", async () => {
  await draw(cardOf({ ...guest, repeats: true }));
  expect(words()).not.toContain("repeats");
  await draw(cardOf({ ...guest, ...going, repeats: true }));
  expect(words()).not.toContain("repeats");
});

test("a stranger's title is plain words: no Markdown, no link, no placeholder filled", async () => {
  const title = "**Pay** [here](https://example.com) {{when}} $t(common.close)";
  await draw(cardOf({ title }));
  expect(words()).toContain(`You invited Lodi to ${title}, `);
});

test("it couldn't go: the cause in the same words as a sent link, and the way to where Lodi is", async () => {
  await draw(cardOf({ state: "failed", error: { code: "meeting.busy" } }));
  expect(words()).toContain("I couldn't join Design review.");
  expect(words()).toContain("Every seat Lodi has is taken right now.");
  expect(controls()).toEqual([]);
  // No cause to act on: the way on is said all the same.
  await draw(cardOf({ state: "failed" }));
  expect(words()).toContain("Something went wrong on my side. Send me the meeting's link here and I'll join.");
  await draw(
    cardOf({
      state: "failed",
      error: { code: "meeting.already_there", params: { channelId: ENG_ID, messageId: "msg-there" } },
    }),
  );
  await press("Open it");
  expect(phone.opened).toEqual([`/chat/${ENG_ID}?m=msg-there`]);
});

test("an answer that no longer fits says so, and the card reads how it stands now", async () => {
  const state = holding(line(cardOf()));
  await show(<Conversation />, {
    state,
    server: (api) => {
      api.calls.answerMeetingInvite = async () => {
        store(state, "msg-invite", cardOf({ state: "off" }));
        throw new ApiError(409, "meeting.invite_changed", "This invitation changed.");
      };
    },
  });
  await press("Yes");
  await settle();
  expect(words()).toContain("Design review is off, so I won't go.");
  expect(controls()).not.toContain("Yes");
});

test("Ask me first says what it did, and this date still goes", async () => {
  const soon = cardOf({ ...going, by: "always", soon: true, startsAt: at(9 * MIN), endsAt: at(HOUR) });
  await show(<Conversation />, {
    state: holding(line(soon)),
    server: (api) => {
      api.calls.answerMeetingInvite = async () => ({ ...soon, by: "yes" });
    },
  });
  await press("Ask me first");
  expect(words()).toContain("I'll ask you before the next ones.");
  expect(words()).toContain("I'm joining Design review at ");
  expect(controls()).toContain("Skip");
  expect(controls()).not.toContain("Ask me first");
});

test("only the newest message of an invitation takes answers; who can't write there takes none", async () => {
  const soon = cardOf({ ...going, soon: true, startsAt: at(9 * MIN), endsAt: at(HOUR) });
  await show(<Conversation />, {
    state: holding(line(cardOf(going), "msg-invite", at(-2 * MIN)), line(soon, "msg-invite-2")),
  });
  expect(controls()).toEqual(["Skip"]);
  await draw(cardOf(), { writes: false });
  expect(words()).toContain("You invited Lodi to Design review");
  expect(controls()).toEqual([]);
});

test("the workspace is named only to someone with more than one", async () => {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (!org || !state.me) throw new Error("no workspace");
  org.name = "Acme Studio";
  await draw(cardOf(), { state });
  expect(words()).not.toContain("Acme Studio");
  state.me.organizations.push({ ...org, id: "org-2", name: "Side project" });
  await draw(cardOf(), { state });
  expect(words()).toContain("Acme Studio");
});

test("in its conversation it changes by its events, and one missed while offline is read again once back", async () => {
  const older = { ...line(cardOf({ state: "changed" }), "msg-invite", at(-2 * MIN)), channelId: ENG_ID };
  const newest = { ...line(cardOf(), "msg-invite-2"), channelId: ENG_ID };
  const state = holding(older, newest);
  await openChat({ state });
  await until(() => expect(words()).toContain("The link or the organizer changed"));
  const channel = { channelId: ENG_ID, messageId: "msg-invite-2" };
  await live(ENG_ID, { type: "meeting_invite.updated", ...channel, invite: cardOf(going) } as never);
  await until(() => expect(words()).toContain("I'll be there"));
  store(state, "msg-invite-2", cardOf({ state: "off" }));
  await act(async () => sockets.at(-1)?.drop());
  await until(() => expect(sockets.length).toBe(2));
  await connect(ENG_ID);
  await until(() => expect(words()).toContain("Design review is off, so I won't go."));
  expect(words()).toContain("The link or the organizer changed");
});

test("an answered card left behind keeps its answer: its own message is read, and only while it may still change", async () => {
  const answered = (hours: number) =>
    cardOf({ ...guest, repeats: true, state: "no", startsAt: at(-hours * HOUR), endsAt: at(-hours * HOUR + MIN) });
  const state = holding(
    { ...line({ ...answered(48), inviteId: "i0" }, "msg-long-over", at(-2 * MIN)), channelId: ENG_ID },
    { ...line(answered(1)), channelId: ENG_ID },
  );
  await openChat({ state });
  await until(() => expect(words()).toContain("I won't go."));
  const read = state.calls.flatMap((c) =>
    c.method === "chat.messages" ? [(c.args[1] as { around?: string }).around] : [],
  );
  expect(read).toContain("msg-invite");
  expect(read).not.toContain("msg-long-over");
  expect(controls()).not.toContain("Yes");
});
