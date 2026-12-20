import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { applyCallEvent, callKeys, callRingEndedOf, callRingingOf } from "../src/calls";
import {
  callIdentity,
  callRecapOf,
  parseCallIdentity,
  RECAP_WRITING_MAX_MS,
  recapCanMakeTasks,
  recapStateOf,
  transcriptTurns,
} from "../src/lib/call-card";
import { applyFaceEvent, FACE_IDLE, gazeToward, parseCaption, parseFaceEvent, rmsOfBytes } from "../src/lib/call-faces";
import {
  agentKeepsCallAwake,
  CALL_IDLE_LEAVE_MS,
  CALL_IDLE_PROMPT_MS,
  callIdleActivity,
  callIdleNextCheck,
  callIdlePeople,
  callIdleStage,
  callIdleStart,
} from "../src/lib/call-idle";
import { callInvitees } from "../src/lib/call-invite";
import { CAPTIONS_KEPT, createCallStore, peopleIn, withCaption } from "../src/lib/call-store";

describe("call idle", () => {
  const alone = callIdlePeople(callIdleStart(0), 1, 0);

  test("alone and quiet: the prompt at 4:00, leaving at 5:00", () => {
    expect(callIdleStage(alone, CALL_IDLE_PROMPT_MS - 1)).toBe("active");
    expect(callIdleStage(alone, CALL_IDLE_PROMPT_MS)).toBe("prompt");
    expect(callIdleStage(alone, CALL_IDLE_LEAVE_MS)).toBe("leave");
    expect(callIdleNextCheck(alone, 0)).toBe(CALL_IDLE_PROMPT_MS);
    expect(callIdleNextCheck(alone, CALL_IDLE_PROMPT_MS)).toBe(CALL_IDLE_LEAVE_MS - CALL_IDLE_PROMPT_MS);
  });

  test("Stay or speaking starts the count again", () => {
    const stayed = callIdleActivity(alone, CALL_IDLE_PROMPT_MS + 10);
    expect(callIdleStage(stayed, CALL_IDLE_PROMPT_MS + 20)).toBe("active");
    expect(callIdleStage(stayed, CALL_IDLE_PROMPT_MS + 10 + CALL_IDLE_PROMPT_MS)).toBe("prompt");
  });

  test("two or more people never see it, however long the silence", () => {
    const company = callIdlePeople(callIdleStart(0), 2, 0);
    expect(callIdleStage(company, 60 * 60_000)).toBe("active");
    expect(callIdleNextCheck(company, 0)).toBeNull();
  });

  test("an agent speaking, thinking or at work for the call keeps it awake; one listening doesn't", () => {
    expect(agentKeepsCallAwake({ activity: "working", speaking: false })).toBe(true);
    expect(agentKeepsCallAwake({ activity: "thinking", speaking: false })).toBe(true);
    expect(agentKeepsCallAwake({ activity: "listening", speaking: true })).toBe(true);
    expect(agentKeepsCallAwake({ activity: "listening", speaking: false })).toBe(false);
    expect(agentKeepsCallAwake({ activity: null, speaking: false })).toBe(false);
  });

  test("being left alone counts from then, not from my last word", () => {
    const left = callIdlePeople(callIdlePeople(callIdleStart(0), 2, 0), 1, 10 * 60_000);
    expect(callIdleStage(left, 10 * 60_000 + 1)).toBe("active");
    expect(callIdleStage(left, 10 * 60_000 + CALL_IDLE_PROMPT_MS)).toBe("prompt");
  });
});

describe("call faces", () => {
  test("reads only the packets it knows, bounded", () => {
    expect(parseFaceEvent({ k: "gaze", to: "u:1" })).toEqual({ k: "gaze", to: "u:1" });
    expect(parseFaceEvent({ k: "gaze", to: null })).toEqual({ k: "gaze", to: null });
    expect(parseFaceEvent({ k: "nod", amp: 9 })).toEqual({ k: "nod", amp: 0.3 });
    expect(parseFaceEvent({ k: "wave" })).toBeNull();
    expect(parseFaceEvent("nod")).toBeNull();
    expect(parseCaption({ id: "c", speaker: "a:1", text: "Hi", final: true })).toEqual({
      id: "c",
      speaker: "a:1",
      text: "Hi",
      final: true,
      lang: null,
    });
    expect(parseCaption({ id: "c", text: "Hi" })).toBeNull();
  });

  test("each nod is a new key; speaking ends; praise is a short happy face", () => {
    let s = applyFaceEvent(FACE_IDLE, { k: "nod", amp: 0.15 }, 0);
    s = applyFaceEvent(s, { k: "nod", amp: 0.12 }, 0);
    expect(s.nodKey).toBe(2);
    s = applyFaceEvent(s, { k: "speak", p: "pre" }, 0);
    expect(s.speak).toBe("pre");
    s = applyFaceEvent(s, { k: "speak", p: "end" }, 0);
    expect(s.speak).toBeNull();
    expect(applyFaceEvent(s, { k: "expr", e: "happy", ms: 1500 }, 100).happyUntil).toBe(1600);
  });

  test("a reaction is one the camera knows, and the same one twice plays twice", () => {
    expect(parseFaceEvent({ k: "react", r: "laugh" })).toEqual({ k: "react", r: "laugh" });
    expect(parseFaceEvent({ k: "react", r: "dance" })).toBeNull();
    let s = applyFaceEvent(FACE_IDLE, { k: "react", r: "hello" }, 0);
    s = applyFaceEvent(s, { k: "react", r: "hello" }, 0);
    expect(s.reaction).toEqual({ id: "hello", key: 2, at: 0 });
  });

  test("gaze points at the other tile, straight out at me, nowhere for nobody", () => {
    const from = { x: 0, y: 0, width: 100, height: 100 };
    expect(gazeToward(from, { x: 200, y: 0, width: 100, height: 100 })).toEqual([1, 0]);
    expect(gazeToward(from, { x: 0, y: -200, width: 100, height: 100 })).toEqual([0, -1]);
    expect(gazeToward(from, "me")).toEqual([0, 0]);
    expect(gazeToward(from, null)).toBeNull();
  });

  test("the level of 8-bit samples", () => {
    expect(rmsOfBytes(new Uint8Array([128, 128]))).toBe(0);
    expect(rmsOfBytes(new Uint8Array([255, 0]))).toBeGreaterThan(0.9);
  });
});

describe("call recap card", () => {
  const meta = {
    callRecap: {
      v: 1,
      callId: "call-1",
      title: "Standup",
      startedAt: "2026-12-12T10:00:00.000Z",
      endedAt: "2026-12-12T10:14:00.000Z",
      participants: [
        { kind: "agent", id: "a1", name: "Ada" },
        { kind: "robot", id: "x" },
      ],
      actionItems: [
        { id: "i1", text: "Retry the migration", owner: { kind: "agent", id: "a1" }, due: null },
        { text: "" },
      ],
      decisions: ["Ship Friday", 3],
      sections: [{ title: "Deploy", text: "It failed", atMs: 1200 }],
      words: 320,
      state: "posted",
    },
  };

  test("reads what it can, drops what is broken", () => {
    const card = callRecapOf(meta);
    expect(card?.durationMs).toBe(14 * 60_000);
    expect(card?.participants).toEqual([{ kind: "agent", id: "a1", name: "Ada" }]);
    expect(card?.actionItems).toHaveLength(1);
    expect(card?.actionItems[0]?.taskNumber).toBeNull();
    expect(card?.decisions).toEqual(["Ship Friday"]);
    expect(card && recapCanMakeTasks(card)).toBe(true);
    expect(callRecapOf({ callRecap: { ...meta.callRecap, state: "tasks_made" } })?.state).toBe("tasks_made");
    expect(callRecapOf({ callRecap: { title: "x" } })).toBeNull();
    expect(callRecapOf(null)).toBeNull();
  });

  test("a card writing as its call ends, and one whose writing stopped long ago, reads as failed", () => {
    const writing = callRecapOf({ callRecap: { ...meta.callRecap, state: "writing" } });
    expect(writing?.state).toBe("writing");
    expect(callRecapOf({ callRecap: { ...meta.callRecap, state: "failed" } })?.state).toBe("failed");
    expect(callRecapOf({ callRecap: { ...meta.callRecap, state: "later" } })?.state).toBe("posted");
    const ended = Date.parse(meta.callRecap.endedAt);
    expect(writing && recapStateOf(writing, ended + 30_000)).toBe("writing");
    expect(writing && recapStateOf(writing, ended + RECAP_WRITING_MAX_MS + 1)).toBe("failed");
    expect(writing && recapCanMakeTasks(writing)).toBe(false);
  });

  test("identities both ways, and one speaker's lines run together", () => {
    expect(callIdentity("agent", "a1")).toBe("a:a1");
    expect(parseCallIdentity("u:user-1")).toEqual({ kind: "person", id: "user-1" });
    expect(parseCallIdentity("x:1")).toBeNull();
    const turns = transcriptTurns([
      { speaker: "u:1", startMs: 2500, endMs: 3000, text: "now", lang: null },
      { speaker: "u:1", startMs: 0, endMs: 2000, text: "Right", lang: null },
      { speaker: "a:1", startMs: 4000, endMs: 5000, text: "On it", lang: null },
    ]);
    expect(turns.map((t) => t.text)).toEqual(["Right now", "On it"]);
  });
});

describe("call store and events", () => {
  test("captions keep the newest few, a growing line in place", () => {
    let list = withCaption([], { id: "1", speaker: "a:1", text: "Hel", final: false, lang: null });
    list = withCaption(list, { id: "1", speaker: "a:1", text: "Hello", final: true, lang: null });
    expect(list).toHaveLength(1);
    const last = CAPTIONS_KEPT + 8;
    for (let i = 2; i <= last; i++)
      list = withCaption(list, { id: String(i), speaker: "u:1", text: "x", final: true, lang: null });
    expect(list).toHaveLength(CAPTIONS_KEPT);
    expect(list[list.length - 1]?.id).toBe(String(last));
  });

  test("the store tells its listeners", () => {
    const store = createCallStore();
    let heard = 0;
    const off = store.subscribe(() => heard++);
    store.set({ micOn: false });
    store.set((s) => ({ captionsOn: !s.captionsOn }));
    off();
    store.set({ micOn: true });
    expect(heard).toBe(2);
    expect(store.get().captionsOn).toBe(false);
    expect(peopleIn({ members: [] })).toBe(0);
  });

  test("call events ask the lists again; ringing is read strictly", async () => {
    const qc = new QueryClient();
    qc.setQueryData(callKeys.live("o"), []);
    expect(applyCallEvent(qc, "o", { type: "calls.changed" })).toBe(true);
    expect(qc.getQueryState(callKeys.live("o"))?.isInvalidated).toBe(true);
    expect(applyCallEvent(qc, "o", { type: "message.created" })).toBe(false);
    expect(
      callRingingOf({ type: "call.ringing", callId: "c", channelId: "d", from: { kind: "agent", id: "a" } } as never),
    ).toEqual({
      callId: "c",
      channelId: "d",
      from: { kind: "agent", id: "a" },
    });
    expect(callRingingOf({ type: "call.ringing", callId: "c" } as never)).toBeNull();
    expect(callRingEndedOf({ type: "call.ring_ended", callId: "c" } as never)).toBe("c");
  });
});

test("voice comes back on the first of next month, across the year's end", async () => {
  const { voiceBackDate } = await import("../src/lib/call-card");
  expect(voiceBackDate(new Date("2026-12-12T10:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  expect(voiceBackDate(new Date("2026-03-31T23:00:00Z")).toISOString()).toBe("2026-04-01T00:00:00.000Z");
});

test("two voices with one word are numbered, an unknown word reads as the first", async () => {
  const { voiceNames } = await import("../src/lib/call-card");
  const names = voiceNames(
    [
      { id: "a", word: "warm" },
      { id: "b", word: "clear" },
      { id: "c", word: "warm" },
      { id: "d", word: "mystery" },
    ],
    ["clear", "warm"],
  );
  expect(names.get("a")).toEqual({ word: "warm", n: 1 });
  expect(names.get("c")).toEqual({ word: "warm", n: 2 });
  expect(names.get("b")).toEqual({ word: "clear", n: 1 });
  expect(names.get("d")?.word).toBe("clear");
});

test("the voice-capped line names the day voice comes back, in the reader's words", async () => {
  const { resources } = await import("@agenteschat/i18n");
  const i18next = (await import("i18next")).default;
  const { serverBody } = await import("../src/lib/message-body");
  const instance = i18next.createInstance();
  void instance.init({ lng: "en", fallbackLng: "en", resources, initAsync: false });
  const t = instance.t.bind(instance) as unknown as import("i18next").TFunction;
  const line = serverBody(t, "FALLBACK", { bodyCode: "call_voice_capped", bodyParams: { date: "2027-01-01" } }, "en");
  expect(line).toContain("January 1");
  expect(serverBody(t, "FALLBACK", { bodyCode: "call_recap", bodyParams: { name: "Standup" } }, "en")).toBe(
    "Call recap: Standup",
  );
});

test("a call event carries the whole call: the live list takes it, an ended one leaves", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  const { applyCallEvent, callKeys, callRecapUpdateOf } = await import("../src/calls");
  const qc = new QueryClient();
  const call = {
    id: "c1",
    channelId: "ch",
    kind: "channel" as const,
    state: "live" as const,
    startedAt: "2026-12-12T10:00:00Z",
    endedAt: null,
    endReason: null,
    participants: [],
  };
  qc.setQueryData(callKeys.live("o"), []);
  applyCallEvent(qc, "o", { type: "call.started", call } as never);
  expect(qc.getQueryData<unknown[]>(callKeys.live("o"))).toHaveLength(1);
  applyCallEvent(qc, "o", { type: "call.ended", call: { ...call, state: "ended" } } as never);
  expect(qc.getQueryData<unknown[]>(callKeys.live("o"))).toHaveLength(0);
  expect(
    callRecapUpdateOf({ type: "call_recap.updated", channelId: "ch", messageId: "m", recap: {} } as never),
  ).toBeNull();
});

test("an agent finds its voice under the listed voice that sounds the same", async () => {
  const { listedVoiceId } = await import("../src/lib/call-card");
  const voices = [
    { id: "a", word: "warm", also: ["c", "d"] },
    { id: "b", word: "clear" },
  ];
  expect(listedVoiceId(voices, "a")).toBe("a");
  expect(listedVoiceId(voices, "d")).toBe("a");
  expect(listedVoiceId(voices, "b")).toBe("b");
  expect(listedVoiceId(voices, "zz")).toBe("zz");
  expect(listedVoiceId(voices, null)).toBeNull();
});

describe("call invite", () => {
  const people = [{ userId: "me" }, { userId: "ana" }, { userId: "bo" }, { userId: "cy" }, { userId: "di" }];
  const agents = [{ id: "zed" }, { id: "max" }, { id: "ora" }];
  const members = [
    { type: "person", id: "me" },
    { type: "person", id: "ana" },
    { type: "person", id: "bo" },
    { type: "agent", id: "zed" },
  ];
  const participants = [
    { kind: "person", id: "me", state: "in" },
    { kind: "person", id: "bo", state: "ringing" },
    { kind: "person", id: "di", state: "declined" },
    { kind: "agent", id: "zed", state: "in" },
    { kind: "agent", id: "max", state: "left" },
  ];

  test("people of the conversation, and agents, not in the call or ringing, never me", () => {
    const out = callInvitees({ me: "me", people, agents, members, mayAdd: false, participants });
    expect(out.people.map((p) => [p.userId, p.joins])).toEqual([["ana", false]]);
    expect(out.agents.map((a) => a.id)).toEqual(["max", "ora"]);
  });

  test("whoever may add people sees everyone: who isn't a member joins, who declined is rung again", () => {
    const out = callInvitees({ me: "me", people, agents, members, mayAdd: true, participants });
    expect(out.people.map((p) => [p.userId, p.joins])).toEqual([
      ["ana", false],
      ["cy", true],
      ["di", true],
    ]);
  });

  test("an agent the room has already is not offered, before the call's row says so", () => {
    const out = callInvitees({
      me: "me",
      people,
      agents,
      members: null,
      mayAdd: false,
      participants: [],
      present: new Set(["ora"]),
    });
    expect(out.people).toEqual([]);
    expect(out.agents.map((a) => a.id)).toEqual(["zed", "max"]);
  });

  test("a channel's ring says so; a DM's, or one from a server from before, has no kind or says dm", () => {
    const base = { type: "call.ringing", callId: "c1", channelId: "ch1", from: { kind: "person", id: "ana" } };
    expect(callRingingOf({ ...base, kind: "channel" } as { type: string })?.kind).toBe("channel");
    expect(callRingingOf(base)?.kind).toBeUndefined();
    expect(callRingingOf({ ...base, kind: "elsewhere" } as { type: string })?.kind).toBeUndefined();
  });
});
