import { expect, test } from "bun:test";
import { ApiError, type CallRecapCard, type Message } from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { seedDm } from "../../../web/test/fake-api";
import { fakeVoiceCalls } from "../../../web/test/fakes/calls";
import { live, openChat } from "../chat";
import {
  ADA_ID,
  agentFor,
  asked,
  controls,
  type FakeState,
  ORG_ID,
  phone,
  press,
  pressable,
  seedState,
  show,
  until,
  words,
} from "../render";

const { MessageRow } = await import("../../src/features/chat/MessageRow");
const { BrakesSection } = await import("../../src/features/agents/BrakesSection");
const { NotificationsPage } = await import("../../src/features/me/PreferencePages");

/** An agent that calls a person (ADR 0298): what it leaves in their conversation, and the switches for it. */

const ME = "u-walter";
const CALL = "call-ada";
const AT = new Date(Date.now() - 60_000).toISOString();
const ASK = "Don't call me for this";
const DONE = "No more calls about this";
const mark = (personId = ME) => ({ agentCall: { callId: CALL, personId } });
const missed = (more: Record<string, unknown> = {}, personId = ME) => ({
  callMissed: {
    v: 1,
    callId: CALL,
    from: { kind: "agent", id: ADA_ID, name: "Ada" },
    to: { kind: "person", id: personId, name: "Walter" },
    how: "missed",
    reason: "The report is ready",
    ...more,
  },
  ...mark(personId),
});
const left = (meta: Record<string, unknown>, channelId = "dm-ada"): Message => ({
  ...(seedState().messages[0] as Message),
  id: "m-left",
  channelId,
  author: { type: "agent", id: ADA_ID },
  body: "It is ready. Shall I send it?",
  createdAt: AT,
  meta: meta as Message["meta"],
});
const withCalls = (more = {}): FakeState => {
  const state = seedState();
  state.voiceCalls = fakeVoiceCalls(more);
  return state;
};
const row = async (meta: Record<string, unknown>, { state = withCalls(), readOnly = false } = {}) => {
  await show(<MessageRow message={left(meta)} grouped meId={ME} canReply readOnly={readOnly} />, {
    state,
    // The phone's own calls (`phoneCallsShape`).
    server: (api) => void Object.assign(api.calls, { addAgent: () => {} }),
  });
  return state;
};

test("a missed call of an agent: one line over its message says when and why, my own words over its own", async () => {
  await row(missed({ words: "call me when the report is ready" }));
  expect(words()).toContain(`Missed call. The report is ready${formatTime("en", AT)}`);
  expect(words()).toContain("You asked: “call me when the report is ready”");
  expect(words()).toContain("Shall I send it?");
  await until(() => expect(controls()).toEqual(expect.arrayContaining(["Call back", ASK])));
  await row(missed({ how: "declined" }));
  expect(words()).toContain("Declined call. The report is ready");
  expect(words()).not.toContain("You asked");
});

test("Don't call me for this: one press, its Undo in the same place, and the server told each time", async () => {
  // The row alone, its message in no cache: as in a page of older messages.
  const state = await row(missed());
  await press(ASK);
  expect(words()).toContain(DONE);
  // An iPhone has no live regions: it is told.
  expect(phone.said).toEqual([DONE]);
  expect(pressable(ASK)).toBeNull();
  await press("Undo");
  expect(words()).not.toContain(DONE);
  expect(pressable(ASK)).not.toBeNull();
  expect(asked(state, "calls.closeAgentCall")).toEqual([
    [CALL, true],
    [CALL, false],
  ]);
});

test("refused by the server, it is as it was and says why", async () => {
  await show(<MessageRow message={left(missed())} grouped meId={ME} canReply />, {
    state: withCalls(),
    server: (api) => {
      api.calls.closeAgentCall = async () => {
        throw new ApiError(429, "rate_limited", "Slow down");
      };
    },
  });
  await press(ASK);
  expect(pressable(ASK)).not.toBeNull();
  expect(words()).toMatch(/too many|wait/i);
});

test("in the conversation, a press and another device's word both stand on the message", async () => {
  const state = withCalls();
  const channelId = seedDm(state, { type: "agent", id: ADA_ID });
  state.messages.push(left(missed(), channelId));
  await openChat({ state, channelId });
  await press(ASK);
  expect(words()).toContain(DONE);
  await press("Undo");
  expect(words()).not.toContain(DONE);
  const agentCall = { callId: CALL, personId: ME, closed: true };
  await live(channelId, {
    type: "agent_call.updated",
    channelId,
    threadId: null,
    messageId: "m-left",
    agentCall,
  } as never);
  expect(words()).toContain(DONE);
});

test("someone else's call, a conversation only read, an older server and calls off offer only what they can do", async () => {
  await row(missed({ words: "call Ana" }, "u-joao"));
  expect(words()).toContain("Missed call. The report is ready");
  expect(words()).not.toContain("You asked");
  const offered = () => ["Call back", ASK].filter((name) => pressable(name));
  expect(offered()).toEqual([]);
  await row(missed(), { readOnly: true });
  expect(offered()).toEqual([]);
  const { agentCall: _, ...before } = missed();
  await row(before);
  await until(() => expect(offered()).toEqual(["Call back"]));
  await row(missed(), { state: seedState() });
  expect(offered()).toEqual([ASK]);
});

test("a call I answered that has no recap: a line of its own, with why, Call back and the same button", async () => {
  const { EventLine } = await import("../../src/features/chat/EventLine");
  const message = left({
    bodyCode: "call_answered",
    notice: { kind: "call_answered" },
    ...missed({ how: "answered" }),
  });
  await show(<EventLine message={message} gap={0} canWrite />, {
    state: withCalls(),
    server: (api) => void Object.assign(api.calls, { addAgent: () => {} }),
  });
  expect(words()).toContain("Answered call. The report is ready");
  expect(words()).not.toContain("Shall I send it?");
  await until(() => expect(controls()).toEqual(["Call back", ASK]));
  await press(ASK);
  expect(words()).toContain(DONE);
});

test("after a call I answered, its recap has the same button", async () => {
  const { RecapCard } = await import("../../src/features/calls/RecapCard");
  const callRecap: CallRecapCard = {
    v: 1,
    callId: CALL,
    title: "The report",
    startedAt: AT,
    endedAt: AT,
    durationMs: 60_000,
    participants: [
      { kind: "person", id: ME, name: "Walter" },
      { kind: "agent", id: ADA_ID, name: "Ada" },
    ],
    actionItems: [],
    decisions: [],
    sections: [],
    words: 40,
    state: "posted",
  };
  const agentCall = { ...mark().agentCall, reason: "The sales are in" };
  await show(<RecapCard message={left({ callRecap, agentCall })} />, { state: withCalls() });
  expect(words()).toContain("The sales are in");
  await press(ASK);
  expect(words()).toContain(DONE);
  expect(pressable("Undo")).not.toBeNull();
  await show(<RecapCard message={left({ callRecap })} />, { state: withCalls() });
  expect(pressable(ASK)).toBeNull();
});

test("the agent's switch shows only where agents may call people, and is saved", async () => {
  const name = "Can call people when it's urgent";
  for (const agentCalls of [true, false]) {
    const state = withCalls({ agentCalls });
    await show(<BrakesSection agent={await agentFor(state, ADA_ID)} />, { state });
    if (!agentCalls) {
      expect(words()).toContain("Agents it may call");
      expect(pressable(name)).toBeNull();
    } else {
      await press(name);
      expect(asked(state, "agents.update").at(-1)).toEqual([ORG_ID, ADA_ID, { brakes: { callPeople: false } }]);
    }
  }
});

test("the person's own switch is where the server says it", async () => {
  const state = seedState();
  await show(<NotificationsPage />, {
    state,
    server: (api) => {
      const prefs = api.notifications.prefs;
      api.notifications.prefs = async (orgId) => {
        const known = await prefs(orgId);
        return { ...known, categories: [...known.categories, { id: "agentCalls", on: true }] };
      };
    },
  });
  await press("Agents can call me when it's urgent");
  expect(asked(state, "notifications.setPref").at(-1)).toEqual([ORG_ID, "agentCalls", false]);
});
