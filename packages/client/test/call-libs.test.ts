import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  agentCallUpdateOf,
  applyCallEvent,
  callKeys,
  callPointerOf,
  callRemovedIn,
  callRingEndedOf,
  callRingingOf,
  callRingOf,
  callRingOverOf,
} from "../src/calls";
import {
  agentCallOf,
  agentMissedOf,
  callIdentity,
  callMissedOf,
  callRecapOf,
  missedCallWords,
  parseCallIdentity,
  RECAP_WRITING_MAX_MS,
  recapCanMakeTasks,
  recapStateOf,
  transcriptShown,
  transcriptTurns,
} from "../src/lib/call-card";
import {
  applyFaceEvent,
  CAPTION_WAIT_MS,
  type CaptionLine,
  captionWaiting,
  FACE_IDLE,
  gazeToward,
  parseCaption,
  parseFaceEvent,
  rmsOfBytes,
  withoutWaitsBefore,
} from "../src/lib/call-faces";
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
import { callInvitees, INVITE_BUSY_KEY } from "../src/lib/call-invite";
import {
  CAPTIONS_KEPT,
  captionsFollow,
  createCallStore,
  peopleIn,
  receiveCaption,
  withCaption,
} from "../src/lib/call-store";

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
    // Waiting for an agent's AI: nothing is being written now, and the transcript is there to read.
    const ai = { agentId: "a1", code: "limit", reason: "plan_limit", resetsAt: meta.callRecap.endedAt };
    const waits = callRecapOf({ callRecap: { ...meta.callRecap, state: "writing", ai } });
    expect(waits?.ai).toEqual(ai as never);
    expect(waits && recapStateOf(waits, ended + 30_000)).toBe("failed");
    expect(callRecapOf({ callRecap: { ...meta.callRecap, ai: { code: "later", agentId: "a1" } } })?.ai).toBeUndefined();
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

  test("a hand is a row of its own in the reader's words, and a line cut short ends where it was cut", () => {
    const shown = transcriptShown(
      [
        { speaker: "a:1", startMs: 0, endMs: 0, text: "", lang: null, mark: "hand" },
        { speaker: "a:1", startMs: 500, endMs: 2000, text: "The deploy failed because", lang: "en", mark: "cut" },
        { speaker: "a:1", startMs: 2100, endMs: 2100, text: "", lang: null, mark: "hand_down" },
      ],
      { handUp: "(raised a hand)", handDown: "(lowered their hand)" },
    );
    expect(transcriptTurns(shown).map((t) => t.text)).toEqual([
      "(raised a hand)",
      "The deploy failed because—",
      "(lowered their hand)",
    ]);
  });
});

describe("call store and events", () => {
  test("captions keep the newest few, a growing line in place", () => {
    let list = withCaption([], { id: "1", speaker: "a:1", text: "Hel", final: false, lang: null }, 0);
    list = withCaption(list, { id: "1", speaker: "a:1", text: "Hello", final: true, lang: null }, 0);
    expect(list).toHaveLength(1);
    const last = CAPTIONS_KEPT + 8;
    for (let i = 2; i <= last; i++)
      list = withCaption(list, { id: String(i), speaker: "u:1", text: "x", final: true, lang: null }, 0);
    expect(list).toHaveLength(CAPTIONS_KEPT);
    expect(list[list.length - 1]?.id).toBe(String(last));
  });

  test("a speaker's line shows bars until its words, and goes when the hearing found none", () => {
    const waiting = { id: "u:1:0", speaker: "u:1", text: "", final: false, lang: null };
    let list = withCaption([], waiting, 0);
    expect(list.map(captionWaiting)).toEqual([true]);
    list = withCaption(list, { ...waiting, text: "Bom" }, 0);
    expect(list.map(captionWaiting)).toEqual([false]);
    list = withCaption(list, { id: "u:2:0", speaker: "u:2", text: "", final: false, lang: null }, 0);
    expect(list.map((c) => c.speaker)).toEqual(["u:1", "u:2"]); // two people talking at once: a line each
    list = withCaption(list, { id: "u:2:0", speaker: "u:2", text: "", final: true, lang: null }, 0);
    expect(list.map((c) => c.id)).toEqual(["u:1:0"]);
  });

  test("two people talking at once are two runs of lines; answers and an agent talked over keep their order", () => {
    const say = (list: readonly CaptionLine[], id: string, final = true) =>
      withCaption(list, { id, speaker: `${id[0]}:${id[1]}`, text: "x", final, lang: null }, 0);
    const ids = (list: readonly CaptionLine[]) => list.map((c) => c.id);
    // u1 goes on over u2's open line, twice, then u2 over u1's.
    let list = say(say(say([], "u1-a"), "u2-a", false), "u1-b");
    expect(ids(list)).toEqual(["u1-a", "u1-b", "u2-a"]);
    list = say(say(list, "u2-a"), "u2-b", false);
    expect(ids(say(list, "u1-c"))).toEqual(["u1-a", "u1-b", "u1-c", "u2-a", "u2-b"]);
    // One after the other: each line answers the one before it.
    expect(ids(say(say(say([], "u1-a"), "u2-a"), "u1-b"))).toEqual(["u1-a", "u2-a", "u1-b"]);
    // Cutting in on an agent.
    expect(ids(say(say(say([], "u1-a"), "a1-a", false), "u1-b"))).toEqual(["u1-a", "a1-a", "u1-b"]);
  });

  test("bars whose final never came go after their wait; a rejoin takes every waiting line away", () => {
    let list = withCaption([], { id: "u:1:0", speaker: "u:1", text: "", final: false, lang: null }, 1000);
    list = withCaption(list, { id: "u:2:0", speaker: "u:2", text: "", final: false, lang: null }, 5000);
    list = withCaption(list, { id: "u:3:0", speaker: "u:3", text: "Oi", final: false, lang: null }, 1000);
    const at = (now: number) => now - CAPTION_WAIT_MS;
    expect(withoutWaitsBefore(list, at(1000 + CAPTION_WAIT_MS - 1))).toBe(list);
    expect(withoutWaitsBefore(list, at(1000 + CAPTION_WAIT_MS)).map((c) => c.id)).toEqual(["u:2:0", "u:3:0"]);
    expect(withoutWaitsBefore(list, 5000).map((c) => c.id)).toEqual(["u:3:0"]); // words stay
  });

  test("a waiting caption checks back after its wait, and keeps a line that moved since", () => {
    const real = globalThis.setTimeout;
    const later: { fn: () => void; ms: number }[] = [];
    globalThis.setTimeout = ((fn: () => void, ms: number) => later.push({ fn, ms })) as unknown as typeof setTimeout;
    let lines: CaptionLine[] = [];
    const update = (next: (l: readonly CaptionLine[]) => CaptionLine[]) => {
      lines = next(lines);
    };
    try {
      receiveCaption({ id: "u:1:0", speaker: "u:1", text: "", final: false, lang: null }, update);
      receiveCaption({ id: "u:2:0", speaker: "u:2", text: "", final: false, lang: null }, update);
      receiveCaption({ id: "u:2:0", speaker: "u:2", text: "Bom", final: false, lang: null }, update);
    } finally {
      globalThis.setTimeout = real;
    }
    expect(later.map((l) => l.ms)).toEqual([CAPTION_WAIT_MS, CAPTION_WAIT_MS]);
    lines = lines.map((c) => ({ ...c, at: c.at - CAPTION_WAIT_MS }));
    for (const l of later) l.fn();
    expect(lines.map((c) => c.id)).toEqual(["u:2:0"]);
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
    // Off until the person turns them on, as on the phone.
    expect(store.get().captionsOn).toBe(true);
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
    const out = { type: "call.ring_ended", callId: "c", reason: "removed" };
    expect(callRemovedIn(out, "c")).toBe(true);
    expect(callRemovedIn(out, "d")).toBe(false);
    const ring = {
      ringId: "r",
      callId: "c",
      orgId: "o2",
      orgName: "Acme",
      kind: "channel",
      channelId: "d",
      from: { kind: "person", id: "u", name: "Ana", image: null },
      endsAt: "2026-12-12T15:00:45.000Z",
    };
    expect(callRingOf({ type: "call.ring", ...ring } as never)).toEqual(ring as never);
    expect(callRingOf({ type: "call.ring", ...ring, channelId: undefined } as never)).not.toHaveProperty("channelId");
    for (const broken of [{ ringId: null }, { orgId: 1 }, { endsAt: "soon" }, { from: null }])
      expect(callRingOf({ type: "call.ring", ...ring, ...broken } as never)).toBeNull();
    expect(callRingOf({ type: "call.ringing", ...ring } as never)).toBeNull();
    const over = { ringId: "r", callId: "c", orgId: "o2" };
    expect(callRingOverOf({ type: "call.ring_over", ...over, reason: "declined" } as never)).toEqual({
      ...over,
      reason: "declined",
    });
    expect(callRingOverOf({ type: "call.ring_over", ...over, reason: "later" } as never)?.reason).toBe("ended");
    expect(callRingOverOf({ type: "call.ring_over", callId: "c" } as never)).toBeNull();
    // Said to who it still rings as the call ends, too.
    expect(callRemovedIn({ ...out, reason: "ended" } as never, "c")).toBe(false);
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

test("a routine's declined firing says when it runs next, in the reader's words", async () => {
  const { resources } = await import("@agenteschat/i18n");
  const i18next = (await import("i18next")).default;
  const { serverBody } = await import("../src/lib/message-body");
  const instance = i18next.createInstance();
  void instance.init({ lng: "en", fallbackLng: "en", resources, initAsync: false });
  const t = instance.t.bind(instance) as unknown as import("i18next").TFunction;
  const at = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const line = serverBody(t, "FALLBACK", { bodyCode: "routine_declined", bodyParams: { at } }, "en");
  expect(line).toStartWith("Ok, I won't run it this time. It runs again on ");
  expect(serverBody(t, "FALLBACK", { bodyCode: "routine_declinedNoNext", bodyParams: {} }, "en")).toBe(
    "Ok, I won't run it this time.",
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

test("an agent's computer changes hands in a call: whether this person sees it is asked again, and only then", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  const { keys } = await import("../src");
  const qc = new QueryClient();
  const call = (controlledBy?: string | null) => ({
    id: "c1",
    channelId: "ch",
    state: "live",
    participants: [{ kind: "agent", id: "a1", ...(controlledBy === undefined ? {} : { controlledBy }) }],
  });
  const key = keys.agentDesktop("o", "a1");
  qc.setQueryData(callKeys.live("o"), [call()]);
  const askedAgain = (controlledBy?: string | null) => {
    qc.setQueryData(key, {});
    applyCallEvent(qc, "o", { type: "call.updated", call: call(controlledBy) } as never);
    return qc.getQueryState(key)?.isInvalidated;
  };
  expect([askedAgain(null), askedAgain("ana"), askedAgain("ana"), askedAgain(null)]).toEqual([
    false,
    true,
    false,
    true,
  ]);
});

test("an agent shares its screen in a call, or no longer, or I come in or go meanwhile: whether I see it is asked again", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  const { keys } = await import("../src");
  const qc = new QueryClient();
  const call = (screenOn: boolean, ...people: string[]) => ({
    id: "c1",
    channelId: "ch",
    state: "live",
    participants: [
      { kind: "agent", id: "a1", state: "in", screenOn },
      ...people.map((id) => ({ kind: "person", id, state: "in" })),
    ],
  });
  qc.setQueryData(keys.me, { user: { id: "ana" } });
  qc.setQueryData(callKeys.live("o"), [call(false, "ana")]);
  const both = [keys.agentDesktop("o", "a1"), keys.agentDesktop("o", "a1:shared")];
  const askedAgain = (next: ReturnType<typeof call>) => {
    for (const key of both) qc.setQueryData(key, {});
    applyCallEvent(qc, "o", { type: "call.updated", call: next } as never);
    return both.map((key) => qc.getQueryState(key)?.isInvalidated);
  };
  const [again, not] = [
    [true, true],
    [false, false],
  ];
  expect(askedAgain(call(false, "ana", "rui"))).toEqual(not);
  expect(askedAgain(call(true, "ana", "rui"))).toEqual(again);
  // Others coming and going change nothing of mine.
  expect(askedAgain(call(true, "rui", "ana", "eva"))).toEqual(not);
  expect(askedAgain(call(true, "ana"))).toEqual(not);
  expect(askedAgain(call(true, "rui"))).toEqual(again);
  expect(askedAgain(call(true, "rui", "ana"))).toEqual(again);
  expect(askedAgain(call(false, "ana"))).toEqual(again);
});

test("the pointer of the person in control: only for that call and computer, and only a point on it", () => {
  const event = { type: "call.desktop.pointer", callId: "c1", agentId: "a1", userId: "ana", x: 0.2, y: 1, act: "move" };
  expect(callPointerOf(event, "c1", "a1")).toEqual({ userId: "ana", x: 0.2, y: 1, act: "move" });
  expect(callPointerOf({ ...event, shared: true } as never, "c1", "a1", true)).not.toBeNull();
  const others = [
    { callId: "c2" },
    { agentId: "a2" },
    { shared: true },
    { x: 2 },
    { act: "type" },
    { type: "call.room" },
  ];
  for (const other of others) expect(callPointerOf({ ...event, ...other }, "c1", "a1")).toBeNull();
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
  const seats = new Map([
    ["u:me", "in"],
    ["u:bo", "calling"],
    ["a:zed", "in"],
  ] as const);

  test("people of the conversation, and agents, not in the call or ringing, never me", () => {
    const out = callInvitees({ me: "me", people, agents, members, mayAdd: false, dm: false, guests: false, seats });
    expect(out.people.map((p) => [p.userId, p.joins])).toEqual([["ana", false]]);
    expect(out.agents.map((a) => a.id)).toEqual(["max", "ora"]);
  });

  test("whoever may add people sees everyone: who isn't a member joins, who declined is rung again", () => {
    const out = callInvitees({ me: "me", people, agents, members, mayAdd: true, dm: false, guests: false, seats });
    expect(out.people.map((p) => [p.userId, p.joins])).toEqual([
      ["ana", false],
      ["cy", true],
      ["di", true],
    ]);
  });

  test("a direct call offers its people, then everyone else as a guest; from an older server, its people alone", () => {
    const direct = { me: "me", people: [...people].reverse(), agents, members, mayAdd: false, dm: true, seats };
    expect(callInvitees({ ...direct, guests: true }).people.map((p) => [p.userId, p.guest, p.joins])).toEqual([
      ["ana", false, false],
      ["di", true, false],
      ["cy", true, false],
    ]);
    expect(callInvitees({ ...direct, guests: false }).people.map((p) => p.userId)).toEqual(["ana"]);
    // Who is in the conversation isn't known yet: nobody is called a guest before it is.
    expect(callInvitees({ ...direct, guests: true, members: undefined }).people).toEqual([]);
    // A channel has no guests: whoever isn't in it joins it, or isn't offered.
    expect(callInvitees({ ...direct, dm: false, guests: true }).people.map((p) => p.userId)).toEqual(["ana"]);
  });

  test("who is in the call or on their way comes back as here, with why; I never do", () => {
    const { here } = callInvitees({
      me: "me",
      people: [{ userId: "me" }, { userId: "ana" }, { userId: "bo" }],
      agents: [{ id: "ora" }, { id: "max" }, { id: "zed" }],
      members: null,
      mayAdd: true,
      dm: false,
      guests: false,
      seats: new Map([
        ["u:me", "in"],
        ["u:bo", "calling"],
        ["a:ora", "back"],
        ["a:max", "calling"],
      ] as const),
    });
    expect(here.people).toEqual([{ userId: "bo", busy: "calling" }]);
    expect(here.agents).toEqual([
      { id: "ora", busy: "back" },
      { id: "max", busy: "calling" },
    ]);
    expect(here.agents.map((a) => INVITE_BUSY_KEY[a.busy])).toEqual(["call.inviteIn", "call.ringing"]);
  });

  test("a channel's ring says so; a DM's, or one from a server from before, has no kind or says dm", () => {
    const base = { type: "call.ringing", callId: "c1", channelId: "ch1", from: { kind: "person", id: "ana" } };
    expect(callRingingOf({ ...base, kind: "channel" } as { type: string })?.kind).toBe("channel");
    expect(callRingingOf(base)?.kind).toBeUndefined();
    expect(callRingingOf({ ...base, kind: "elsewhere" } as { type: string })?.kind).toBeUndefined();
  });
});

describe("the captions' box follows the newest line", () => {
  const box = (scrollTop: number, scrollHeight = 400) => ({ scrollTop, scrollHeight, clientHeight: 128 });
  const atEnd = { follows: true, top: 272 };

  test("a nudge up doesn't stop it; scrolling up past a line does, and coming back near the end follows again", () => {
    expect(captionsFollow(atEnd, box(262)).follows).toBe(true);
    expect(captionsFollow(atEnd, box(252)).follows).toBe(true);
    const up = captionsFollow(atEnd, box(212));
    expect(up.follows).toBe(false);
    expect(captionsFollow(up, box(230)).follows).toBe(false);
    expect(captionsFollow(up, box(250)).follows).toBe(true);
  });

  test("a line that grows while the box is on its way down doesn't stop it halfway", () => {
    expect(captionsFollow(atEnd, box(290, 460)).follows).toBe(true);
  });
});

test("what an agent's call left: on its own message alone, and closed only by whom it called", () => {
  const callMissed = {
    v: 1,
    callId: "c1",
    from: { kind: "agent", id: "ada", name: "Ada" },
    to: { kind: "person", id: "ana", name: "Ana" },
    how: "declined",
    reason: "The report is ready",
    words: "call me when the report is ready",
  };
  const meta = { callMissed, agentCall: { callId: "c1", personId: "ana", closed: true } };
  const line = agentMissedOf({ author: { type: "agent" }, meta });
  expect(line).toEqual({
    from: { kind: "agent", id: "ada" },
    to: { kind: "person", id: "ana" },
    how: "declined",
    reason: callMissed.reason,
    words: callMissed.words,
  });
  // The line a call between two people leaves is nobody's message.
  const people = { callMissed: { ...callMissed, from: { kind: "person", id: "bia" } } };
  expect(agentMissedOf({ author: { type: "person" }, meta })).toBeNull();
  expect(agentMissedOf({ author: { type: "agent" }, meta: people })).toBeNull();

  expect(agentCallOf(meta, "ana")).toEqual({ callId: "c1", personId: "ana", closed: true });
  expect(agentCallOf(meta, "bia")).toBeNull();
  expect(agentCallOf({ callMissed }, "ana")).toBeNull();
  const why = { callId: "c1", personId: "ana", reason: "The report is ready" };
  expect(agentCallOf({ agentCall: why }, "ana")).toEqual({ ...why, closed: false });
  const event = { type: "agent_call.updated", channelId: "d1", threadId: null, messageId: "m1" };
  expect(agentCallUpdateOf({ ...event, agentCall: { callId: "c1", personId: "ana" } } as { type: string })).toEqual({
    channelId: "d1",
    messageId: "m1",
    agentCall: { callId: "c1", personId: "ana", closed: false },
  });
  expect(agentCallUpdateOf({ ...event, agentCall: {} } as { type: string })).toBeNull();
});

test("a missed call's line: who missed it and who called read each their side of it; a broken one is none", () => {
  const callMissed = {
    v: 1,
    callId: "c1",
    from: { kind: "person", id: "ana", name: "Ana" },
  };
  const line = callMissedOf({ callMissed });
  if (!line) throw new Error("no line");
  const missed = { said: "chat.body.call_missed", call: "call.missed.callBack" } as const;
  expect(missedCallWords(line, "bento")).toEqual(missed);
  expect(missedCallWords(line, "ana")).toEqual({ said: "call.missed.noAnswer", call: "call.ended.again" });
  // An agent that called is never the person reading.
  expect(missedCallWords({ ...line, from: { kind: "agent", id: "ana" } }, "ana")).toEqual(missed);
  for (const broken of [{}, { callMissed: { ...callMissed, from: null } }]) expect(callMissedOf(broken)).toBeNull();
});
