import { describe, expect, test } from "bun:test";
import {
  activityDue,
  CAPTION_LINES,
  callClock,
  callDropOf,
  callDropWords,
  callerOf,
  callRecapOf,
  captionOf,
  captionsAfter,
  columnsFor,
  faceEventOf,
  gazeOf,
  IDLE_LEAVE_MS,
  IDLE_PROMPT_MS,
  identityOf,
  idlePhase,
  liveCallIn,
  mayMakeTasks,
  offersCall,
  previewLang,
  type RoomMember,
  ringEventOf,
  ringsHere,
  rippleModeOf,
  tilesOf,
  transcriptParagraphs,
  voiceBackOn,
  voiceLabels,
} from "../../src/features/calls/logic";
import type { CallView } from "../../src/features/calls/types";
import { hrefForPush } from "../../src/features/links/logic";
import { readPushData } from "../../src/lib/push-payload";

const call = (participants: CallView["participants"], state: CallView["state"] = "live"): CallView => ({
  id: "call-1",
  channelId: "dm-1",
  kind: "dm",
  state,
  startedAt: "2026-12-12T10:00:00.000Z",
  endedAt: null,
  endReason: null,
  participants,
});

const member = (identity: string, o: Partial<RoomMember> = {}): RoomMember => ({
  identity,
  speaking: false,
  mic: true,
  camera: false,
  attributes: {},
  ...o,
});

describe("idle", () => {
  test("a lone person is asked at 4:00 and leaves at 5:00", () => {
    expect(idlePhase(1, 0, IDLE_PROMPT_MS - 1)).toBe("awake");
    expect(idlePhase(1, 0, IDLE_PROMPT_MS)).toBe("prompt");
    expect(idlePhase(1, 0, IDLE_LEAVE_MS)).toBe("leave");
  });

  test("Stay (a tap or speech) starts the quiet clock again", () => {
    const stayedAt = IDLE_PROMPT_MS + 10_000;
    expect(idlePhase(1, stayedAt, stayedAt + 1000)).toBe("awake");
  });

  test("two or more people are never asked, however quiet", () => {
    expect(idlePhase(2, 0, IDLE_LEAVE_MS * 10)).toBe("awake");
    expect(idlePhase(0, 0, IDLE_LEAVE_MS * 10)).toBe("awake");
  });

  test("activity reaches the server at most every 30 s", () => {
    expect(activityDue(null, 0)).toBe(true);
    expect(activityDue(0, 29_999)).toBe(false);
    expect(activityDue(0, 30_000)).toBe(true);
  });
});

describe("tiles", () => {
  test("agents show their state from the room; one not in the room yet is joining", () => {
    const view = call([
      { kind: "person", id: "me", state: "in", voice: null },
      { kind: "agent", id: "ada", state: "in", voice: "on" },
      { kind: "agent", id: "atlas", state: "joining", voice: null },
      { kind: "agent", id: "rex", state: "in", voice: "on" },
    ]);
    const tiles = tilesOf(
      view,
      [
        member("u:me"),
        member("a:ada", { attributes: { state: "thinking", voice: "on" } }),
        member("a:rex", { speaking: true, attributes: { state: "listening" } }),
      ],
      "me",
    );
    expect(tiles.map((t) => [t.identity, t.chip])).toEqual([
      ["u:me", null],
      ["a:ada", "thinking"],
      ["a:atlas", "joining"],
      ["a:rex", null],
    ]);
    expect(tiles[0]?.me).toBe(true);
  });

  test("an agent's tile sky: rings while it speaks, motes while it thinks, the field alone while it joins", () => {
    const view = call([
      { kind: "agent", id: "ada", state: "in", voice: "on" },
      { kind: "agent", id: "atlas", state: "joining", voice: null },
      { kind: "agent", id: "rex", state: "in", voice: "on" },
      { kind: "agent", id: "lia", state: "in", voice: "on" },
    ]);
    const tiles = tilesOf(
      view,
      [
        member("a:ada", { attributes: { state: "thinking", voice: "on" } }),
        member("a:rex", { speaking: true, attributes: { state: "listening" } }),
        member("a:lia", { attributes: { state: "listening" } }),
      ],
      "me",
    );
    expect(tiles.map((t) => [t.identity, rippleModeOf(t)])).toEqual([
      ["a:ada", "thinking"],
      ["a:atlas", "quiet"],
      ["a:rex", "speaking"],
      ["a:lia", "listening"],
    ]);
  });

  test("an agent at the month's voice cap carries the muted mark, from the room or the server", () => {
    const view = call([
      { kind: "agent", id: "ada", state: "in", voice: "capped" },
      { kind: "agent", id: "atlas", state: "in", voice: "on" },
    ]);
    const tiles = tilesOf(view, [member("a:ada"), member("a:atlas", { attributes: { voice: "capped" } })], "me");
    expect(tiles.map((t) => t.capped)).toEqual([true, true]);
  });

  test("people who left, declined or missed it don't show; one still ringing does", () => {
    const view = call([
      { kind: "person", id: "me", state: "in", voice: null },
      { kind: "person", id: "ana", state: "ringing", voice: null },
      { kind: "person", id: "bo", state: "declined", voice: null },
      { kind: "person", id: "cy", state: "left", voice: null },
      { kind: "person", id: "di", state: "missed", voice: null },
    ]);
    const tiles = tilesOf(view, [member("u:me")], "me");
    expect(tiles.map((t) => [t.id, t.chip])).toEqual([
      ["me", null],
      ["ana", "ringing"],
    ]);
  });

  test("someone in the room the server doesn't list yet still shows; a muted person carries the mark", () => {
    const tiles = tilesOf(undefined, [member("u:me"), member("u:ana", { mic: false, camera: true })], "me");
    expect(tiles.map((t) => [t.id, t.muted, t.camera])).toEqual([
      ["me", false, false],
      ["ana", true, true],
    ]);
  });

  test("one column for two, two columns from three", () => {
    expect([1, 2, 3, 6, 9].map(columnsFor)).toEqual([1, 1, 2, 2, 2]);
  });
});

describe("ring", () => {
  test("a live call rings here while the server has me ringing; the caller is who is in it", () => {
    const view = call([
      { kind: "agent", id: "atlas", state: "in", voice: "on" },
      { kind: "person", id: "me", state: "ringing", voice: null },
    ]);
    expect(ringsHere(view, "me")).toBe(true);
    expect(ringsHere({ ...view, state: "ended" }, "me")).toBe(false);
    expect(ringsHere(view, "ana")).toBe(false);
    expect(callerOf(view, "me")?.id).toBe("atlas");
  });

  test("ring events read from untrusted data", () => {
    expect(ringEventOf({ type: "call.ringing", callId: "c1", channelId: "d1" })).toEqual({
      type: "ringing",
      callId: "c1",
      channelId: "d1",
    });
    expect(ringEventOf({ type: "call.ring_ended", call: { id: "c1", channelId: "d1" } })).toEqual({
      type: "ended",
      callId: "c1",
      channelId: "d1",
    });
    expect(ringEventOf({ type: "approval.created" })).toBeNull();
    expect(ringEventOf({ type: "call.ringing" })).toBeNull();
    expect(ringEventOf(null)).toBeNull();
  });

  test("a ringing call's push opens its screen; a missed one opens its conversation", () => {
    const data = readPushData({ kind: "call_incoming", callId: "call-1", channelId: "dm-1", server: "x", user: "u" });
    expect(data.callId).toBe("call-1");
    expect(hrefForPush(data)).toBe("/call/call-1");
    expect(hrefForPush(readPushData({ kind: "call_missed", callId: "call-1", channelId: "dm-1" }))).toBe(
      "/chat/dm-1?end=1",
    );
    expect(hrefForPush({ kind: "call_incoming", callId: "../x" })).not.toBe("/call/../x");
  });
});

describe("faces and captions", () => {
  test("gaze turns toward the viewer, aside toward anyone else, nowhere special for none or itself", () => {
    expect(gazeOf("u:me", "u:me", "a:ada")).toBe("you");
    expect(gazeOf("u:ana", "u:me", "a:ada")).toBe("aside");
    expect(gazeOf(null, "u:me", "a:ada")).toBeUndefined();
    expect(gazeOf("a:ada", "u:me", "a:ada")).toBeUndefined();
  });

  test("face events and captions are read whole or not at all", () => {
    expect(faceEventOf('{"k":"nod","amp":0.15}')).toEqual({ k: "nod", amp: 0.15 });
    expect(faceEventOf('{"k":"gaze","to":null}')).toEqual({ k: "gaze", to: null });
    expect(faceEventOf('{"k":"expr","e":"angry","ms":1}')).toBeNull();
    expect(faceEventOf("not json")).toBeNull();
    expect(captionOf('{"id":"1","speaker":"a:ada","text":"Hi","final":true,"lang":"en"}')?.final).toBe(true);
    expect(captionOf('{"id":1}')).toBeNull();
  });

  test("captions: a line replaces its own id, the newest lines stay for the box to scroll back", () => {
    let lines = captionsAfter([], { id: "1", speaker: "a:ada", text: "Hel", final: false, lang: null }, 0);
    lines = captionsAfter(lines, { id: "1", speaker: "a:ada", text: "Hello", final: true, lang: null }, 100);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.text).toBe("Hello");
    for (let i = 2; i <= CAPTION_LINES + 1; i++)
      lines = captionsAfter(lines, { id: String(i), speaker: "u:me", text: "x", final: true, lang: null }, 200 * i);
    expect(lines).toHaveLength(CAPTION_LINES);
    expect(lines[0]?.id).toBe("2");
    expect(lines.at(-1)?.id).toBe(String(CAPTION_LINES + 1));
  });
});

describe("recap", () => {
  const meta = {
    callRecap: {
      v: 1,
      callId: "call-1",
      title: "Standup",
      startedAt: "2026-12-12T10:00:00.000Z",
      endedAt: "2026-12-12T10:14:00.000Z",
      durationMs: 840_000,
      participants: [
        { kind: "person", id: "u1", name: "Walter Demo" },
        { kind: "agent", id: "a1", name: "Ada" },
        { kind: "robot", id: "x" },
      ],
      actionItems: [
        { id: "i1", text: "Ship the login fix", owner: { kind: "agent", id: "a1" }, due: null, taskNumber: null },
        { id: "i2", text: "" },
      ],
      decisions: ["Release on Friday", 3],
      sections: [{ title: "Deploy", text: "It failed at step 3", atMs: 1000 }],
      words: 320,
      state: "posted",
    },
  };

  test("a recap card is read and cleaned; anything else is none", () => {
    const card = callRecapOf(meta);
    expect(card?.participants).toHaveLength(2);
    expect(card?.actionItems.map((a) => a.id)).toEqual(["i1"]);
    expect(card?.decisions).toEqual(["Release on Friday"]);
    expect(card && mayMakeTasks(card)).toBe(true);
    expect(callRecapOf({ callRecap: { ...meta.callRecap, v: 2 } })).toBeNull();
    expect(callRecapOf({})).toBeNull();
  });

  test("Make tasks goes once the tasks are made", () => {
    const card = callRecapOf({ callRecap: { ...meta.callRecap, state: "tasks_made" } });
    expect(card && mayMakeTasks(card)).toBe(false);
  });

  test("a card writing as its call ends, or one that couldn't be written, keeps its state and offers no tasks", () => {
    for (const state of ["writing", "failed"] as const) {
      const card = callRecapOf({ callRecap: { ...meta.callRecap, state } });
      expect(card?.state).toBe(state);
      expect(card && mayMakeTasks(card)).toBe(false);
    }
  });

  test("the transcript reads as paragraphs, one speaker's pieces together", () => {
    const merged = transcriptParagraphs([
      { speaker: "u:me", startMs: 0, endMs: 1000, text: "Hi" },
      { speaker: "u:me", startMs: 1200, endMs: 2000, text: "Ada" },
      { speaker: "a:ada", startMs: 2500, endMs: 4000, text: "Hello" },
    ]);
    expect(merged.map((p) => p.text)).toEqual(["Hi Ada", "Hello"]);
  });
});

describe("words and places", () => {
  test("voices that share a word are numbered", () => {
    expect(
      voiceLabels([
        { id: "v1", word: "warm" },
        { id: "v2", word: "calm" },
        { id: "v3", word: "warm" },
      ]).map((v) => v.nth),
    ).toEqual([null, null, 2]);
  });

  test("voice comes back on the first of next month (UTC), December rolling into January", () => {
    expect(voiceBackOn(new Date("2026-12-12T10:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  test("the preview speaks the person's language among the three, else English", () => {
    expect(["pt-BR", "es", "de"].map(previewLang)).toEqual(["pt", "es", "en"]);
  });

  test("a call's clock", () => {
    expect([0, 65_000, 3_725_000].map(callClock)).toEqual(["0:00", "1:05", "1:02:05"]);
  });

  test("identities", () => {
    expect(identityOf("u:abc")).toEqual({ kind: "person", id: "abc" });
    expect(identityOf("a:xyz")).toEqual({ kind: "agent", id: "xyz" });
    expect(identityOf("x:1")).toBeNull();
  });

  test("a call is offered in a DM or a voice channel, never a thread, only where calls are on", () => {
    expect(offersCall({ available: true, thread: false, dm: true, voice: false })).toBe(true);
    expect(offersCall({ available: true, thread: false, dm: false, voice: true })).toBe(true);
    expect(offersCall({ available: true, thread: false, dm: false, voice: false })).toBe(false);
    expect(offersCall({ available: true, thread: true, dm: true, voice: false })).toBe(false);
    expect(offersCall({ available: false, thread: false, dm: true, voice: true })).toBe(false);
  });

  test("the live call in a conversation", () => {
    const view = call([]);
    expect(liveCallIn([view], "dm-1")?.id).toBe("call-1");
    expect(liveCallIn([{ ...view, state: "ended" }], "dm-1")).toBeNull();
    expect(liveCallIn(undefined, "dm-1")).toBeNull();
  });
});

describe("a dropped call", () => {
  test("its tiles: the loader while it reconnects, a mark once it gave up, nothing in a call going on", () => {
    expect(callDropOf("reconnecting")).toBe("trying");
    expect(callDropOf("lost")).toBe("lost");
    expect(callDropOf("connected")).toBeUndefined();
    expect(callDropOf("connecting")).toBeUndefined();
  });

  test("the line over the tabs says Reconnecting or Couldn't reconnect in place of the clock", () => {
    expect(callDropWords("reconnecting")).toBe("call.drop.title");
    expect(callDropWords("lost")).toBe("call.drop.lost");
    expect(callDropWords("connected")).toBeNull();
  });
});
