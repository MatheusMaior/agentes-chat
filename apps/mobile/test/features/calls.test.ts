import { describe, expect, test } from "bun:test";
import { MARK_SCENARIOS } from "@agenteschat/client/calls/testing";
import { type CallMarks, NO_MARKS } from "@agenteschat/client/lib/call-room";
import { type OfficeView, officeFor, officeScene } from "@agenteschat/ui/camera/office";
import { cameraLayers } from "../../src/features/calls/camera-layers";
import {
  activityDue,
  agentsBusy,
  answerHref,
  CAPTION_LINES,
  callClock,
  callDropOf,
  callDropWords,
  callEndedIn,
  callerOf,
  callIsOver,
  callMediaListOf,
  callRecapOf,
  captionOf,
  captionsAfter,
  endTellsServer,
  faceEventOf,
  faceGaze,
  gazeOf,
  IDLE_LEAVE_MS,
  IDLE_PROMPT_MS,
  identityOf,
  idlePhase,
  liveCallIn,
  mayMakeTasks,
  nameMarks,
  offersCall,
  officeViewsOf,
  phoneCallsShape,
  previewLang,
  type RoomMember,
  ringEventOf,
  ringsHere,
  rippleModeOf,
  roomSignalsOf,
  SPEAKING_HOLD_MS,
  sfuMembers,
  speakingFrom,
  stageTiles,
  stripFaces,
  tileActions,
  tilesOf,
  transcriptParagraphs,
  videoLayerFor,
  voiceBackOn,
  voiceLabels,
} from "../../src/features/calls/logic";
import type { CallMediaList, CallView } from "../../src/features/calls/types";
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

/** A member of a room, its marks the defaults but for `marks`. */
const member = (
  identity: string,
  o: Partial<Omit<RoomMember, "marks">> & { marks?: Partial<CallMarks> } = {},
): RoomMember => ({
  identity,
  speaking: o.speaking ?? false,
  mic: o.mic ?? true,
  camera: o.camera ?? false,
  attributes: o.attributes ?? {},
  marks: { ...NO_MARKS, ...o.marks },
});

describe("how a call ends here", () => {
  test("leaving tells the server; an ended call, or a seat taken by the person's other device, never does", () => {
    expect(endTellsServer("left")).toBe(true);
    expect(endTellsServer("idle")).toBe(true);
    expect(endTellsServer("failed")).toBe(true);
    expect(endTellsServer("ended")).toBe(false);
    // A leave now would take the newer device's seat away.
    expect(endTellsServer("moved")).toBe(false);
  });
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

  test("an agent at work for the call, thinking or speaking counts as activity; a listening one doesn't", () => {
    const me = member("u:me");
    expect(agentsBusy([me, member("a:ada", { attributes: { state: "working" } })])).toBe(true);
    expect(agentsBusy([me, member("a:ada", { attributes: { state: "thinking" } })])).toBe(true);
    expect(agentsBusy([me, member("a:ada", { speaking: true, attributes: { state: "listening" } })])).toBe(true);
    expect(agentsBusy([me, member("a:ada", { attributes: { state: "listening" } })])).toBe(false);
    expect(agentsBusy([member("u:me", { speaking: true })])).toBe(false);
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

  test("an agent showing its computer's screen says so and opens it; a person's screen never counts", () => {
    const view = call([
      { kind: "agent", id: "ada", state: "in", voice: "on" },
      { kind: "agent", id: "rex", state: "in", voice: "on" },
    ]);
    const tiles = tilesOf(
      view,
      [
        member("a:ada", { attributes: { state: "listening" }, marks: { screen: true } }),
        member("a:rex", { attributes: { state: "thinking" }, marks: { screen: true } }),
        member("u:ana", { marks: { screen: true } }),
      ],
      "me",
    );
    expect(tiles.map((t) => [t.identity, t.chip, t.screen])).toEqual([
      ["a:ada", "sharing", true],
      ["a:rex", "thinking", true],
      ["u:ana", null, false],
    ]);
  });

  test("an agent is on its camera unless someone turned it off, in the room it changed to here", () => {
    const view = call([
      { kind: "agent", id: "ada", state: "in", voice: "on" },
      { kind: "agent", id: "atlas", state: "in", voice: "on" },
      { kind: "agent", id: "lia", state: "joining", voice: "on" },
    ]);
    const tiles = tilesOf(
      view,
      [member("a:ada", { marks: { scene: "cafe" } }), member("a:atlas", { marks: { camera: false } })],
      "me",
    );
    expect(tiles.map((t) => [t.agentCamera, t.scene])).toEqual([
      [true, "cafe"],
      [false, null],
      [false, null],
    ]);
  });

  test("a name carries the microphone-off mark, and a camera mark only while that camera is on", () => {
    const view = call([
      { kind: "agent", id: "ada", state: "in", voice: "on" },
      { kind: "agent", id: "atlas", state: "in", voice: "on" },
    ]);
    const tiles = tilesOf(
      view,
      [
        member("u:me"),
        member("u:ana", { mic: false, camera: true }),
        member("a:ada"),
        member("a:atlas", { marks: { camera: false } }),
      ],
      "me",
    );
    expect(Object.fromEntries(tiles.map((t) => [t.id, nameMarks(t)]))).toEqual({
      me: { micOff: false, cameraOn: false },
      ana: { micOff: true, cameraOn: true },
      ada: { micOff: false, cameraOn: true },
      atlas: { micOff: false, cameraOn: false },
    });
    const ada = tiles.find((t) => t.id === "ada");
    if (!ada) throw new Error("no tile for Ada");
    // Still joining, its camera isn't drawn yet.
    expect(nameMarks({ ...ada, chip: "joining" }).cameraOn).toBe(false);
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

  test("a raised hand, an agent stopped from speaking and an agent at work, from the room", () => {
    const view = call([
      { kind: "person", id: "me", state: "in", voice: null },
      { kind: "agent", id: "ada", state: "in", voice: "on" },
      { kind: "agent", id: "rex", state: "in", voice: "on" },
    ]);
    const tiles = tilesOf(
      view,
      [
        member("u:me", { marks: { hand: 1700 } }),
        member("a:ada", { attributes: { state: "working" }, marks: { quiet: true } }),
        member("a:rex", { attributes: { state: "thinking" }, marks: { hand: 1800 } }),
      ],
      "me",
    );
    expect(tiles.map((t) => [t.id, t.hand, t.quiet, t.atWork, t.chip])).toEqual([
      ["me", 1700, false, false, null],
      ["ada", null, true, true, "working"],
      ["rex", 1800, false, true, "thinking"],
    ]);
  });

  test("a tile's long press offers what the web's ⋯ does, by what the person may do", () => {
    const may = { talk: true, manage: false };
    const person = { kind: "person", me: false, muted: false, chip: null } as const;
    const agent = { kind: "agent", me: false, muted: false, chip: null } as const;
    expect(tileActions({ ...person, me: true }, may)).toEqual(["hand"]);
    expect(tileActions(agent, may)).toEqual(["quiet", "camera", "silence", "profile", "remove"]);
    expect(tileActions(agent, { ...may, talk: false })).toEqual(["camera", "silence", "profile"]);
    // Its camera only once it is in the call.
    expect(tileActions({ ...agent, chip: "joining" }, may)).toEqual(["quiet", "silence", "profile", "remove"]);
    expect(tileActions(person, may)).toEqual(["silence"]);
    // Owners and admins turn a person's microphone off for everyone, while it is on.
    expect(tileActions(person, { ...may, manage: true })).toEqual(["mute", "silence", "remove"]);
    expect(tileActions({ ...person, muted: true }, { ...may, manage: true })).toEqual(["silence", "remove"]);
  });

  test("the stage shows six at most: past it raised hands first, then whoever speaks, the last place a +N", () => {
    const ids = ["me", "a", "b", "c", "d", "e"];
    expect(
      stageTiles(
        tilesOf(
          undefined,
          ids.map((id) => member(`u:${id}`)),
          "me",
        ),
      ).more,
    ).toEqual([]);
    const crowd = tilesOf(
      undefined,
      [...ids, "f", "g"].map((id) =>
        member(`u:${id}`, id === "g" ? { marks: { hand: 5 } } : id === "f" ? { speaking: true } : {}),
      ),
      "me",
    );
    const { shown, more } = stageTiles(crowd);
    expect(shown.map((t) => t.id)).toEqual(["g", "f", "me", "a", "b"]);
    expect(more.map((t) => t.id)).toEqual(["c", "d", "e"]);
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
    // The caller's own media still on its way: they are still who calls.
    const fresh = call([
      { kind: "person", id: "ana", state: "joining", voice: null },
      { kind: "person", id: "me", state: "ringing", voice: null },
    ]);
    expect(callerOf(fresh, "me")?.id).toBe("ana");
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

  test("Answer on a ringing call's notification opens the call answering itself; a tap opens the ring", () => {
    expect(answerHref("/call/call-1", "call_incoming", "answer")).toBe("/call/call-1?answer=1");
    expect(answerHref("/call/call-1", "call_incoming", "expo.modules.notifications.actions.DEFAULT")).toBe(
      "/call/call-1",
    );
    expect(answerHref("/chat/c1", "mention", "answer")).toBe("/chat/c1");
    expect(answerHref(null, "call_incoming", "answer")).toBeNull();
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
    expect(faceEventOf('{"k":"react","r":"laugh"}')).toEqual({ k: "react", r: "laugh" });
    expect(faceEventOf('{"k":"react","r":"dance"}')).toBeNull();
    expect(faceEventOf('{"k":"walk","to":"a:bruno","at":5}')).toEqual({ k: "walk", to: "a:bruno", at: 5 });
    expect(faceEventOf('{"k":"walk","to":null,"at":9}')).toEqual({ k: "walk", to: null, at: 9 });
    expect(faceEventOf('{"k":"walk","to":"u:ana","at":9}')).toBeNull();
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

  test("the strip over the composer: who is in, the first five faces and how many more, no marks under them", () => {
    const view = call([
      { kind: "person", id: "u-joao", state: "in", voice: null, micOn: false, cameraOn: true, screenOn: true },
      { kind: "agent", id: "a-1", state: "in", voice: "capped" },
      { kind: "person", id: "u-bia", state: "ringing", voice: null },
      { kind: "person", id: "u-lia", state: "joining", voice: null, micOn: true, cameraOn: false, screenOn: false },
    ]);
    expect(stripFaces(view)).toEqual({
      shown: [
        { kind: "person", id: "u-joao" },
        { kind: "agent", id: "a-1" },
        { kind: "person", id: "u-lia" },
      ],
      more: 0,
    });
    const crowd = call(
      Array.from({ length: 7 }, (_, i) => ({
        kind: "person" as const,
        id: `u-${i}`,
        state: "in" as const,
        voice: null,
      })),
    );
    expect(stripFaces(crowd).shown.map((p) => p.id)).toEqual(["u-0", "u-1", "u-2", "u-3", "u-4"]);
    expect(stripFaces(crowd).more).toBe(2);
  });
});

describe("calls over our own media signaling", () => {
  const list: CallMediaList = {
    version: 3,
    members: ["u:me", "u:ana", "a:ada"],
    tracks: [
      { identity: "u:ana", name: "mic", gen: 1, muted: false, layers: [] },
      { identity: "u:ana", name: "camera", gen: 1, muted: true, layers: ["h", "q"] },
      { identity: "a:ada", name: "mic", gen: 2, muted: false, layers: [] },
      { identity: "u:bo", name: "mic", gen: 1, muted: true, layers: [] },
    ],
  };

  test("members: me first with my own state, then the list's, an agent's activity as its state", () => {
    const members = sfuMembers({
      list,
      me: "u:me",
      mic: false,
      camera: true,
      hand: null,
      speaking: new Set(["u:me", "a:ada"]),
      activity: { "a:ada": "thinking" },
    });
    expect(members.map((m) => m.identity)).toEqual(["u:me", "u:ana", "a:ada", "u:bo"]);
    expect(members[0]).toEqual({
      identity: "u:me",
      speaking: false,
      mic: false,
      camera: true,
      attributes: {},
      marks: NO_MARKS,
    });
    expect(members[1]).toMatchObject({ mic: true, camera: false, speaking: false });
    expect(members[2]).toMatchObject({ mic: true, speaking: true, attributes: { state: "thinking" } });
    expect(members[3]).toMatchObject({ mic: false });
  });

  test("speaking: a remote mic by its track, my own by its source, held a moment after the last loud reading", () => {
    const owners = new Map([["track-ana", "u:ana"]]);
    const loudAt = new Map<string, number>();
    const stats = (rows: Record<string, unknown>[]) => ({
      forEach: (cb: (s: Record<string, unknown>) => void) => rows.forEach(cb),
    });
    const loud = stats([
      { type: "inbound-rtp", kind: "audio", trackIdentifier: "track-ana", audioLevel: 0.2 },
      { type: "inbound-rtp", kind: "audio", trackIdentifier: "track-other", audioLevel: 0.9 },
      { type: "media-source", kind: "audio", audioLevel: 0.1 },
      { type: "inbound-rtp", kind: "video", trackIdentifier: "track-ana", audioLevel: 1 },
    ]);
    expect([...speakingFrom(loud, owners, "u:me", loudAt, 1000)].sort()).toEqual(["u:ana", "u:me"]);
    const quiet = stats([{ type: "inbound-rtp", kind: "audio", trackIdentifier: "track-ana", audioLevel: 0.001 }]);
    expect(speakingFrom(quiet, owners, "u:me", loudAt, 1000 + SPEAKING_HOLD_MS).size).toBe(2);
    expect(speakingFrom(quiet, owners, "u:me", loudAt, 1001 + SPEAKING_HOLD_MS).size).toBe(0);
  });

  test("the media list from the person's events: this call's only, bad tracks dropped", () => {
    const event = {
      type: "call.media",
      callId: "call-1",
      list: { ...list, tracks: [...list.tracks, { identity: "u:x", name: "tv", gen: 1 }] },
    };
    expect(callMediaListOf(event, "call-1")).toEqual(list);
    expect(callMediaListOf(event, "call-2")).toBeNull();
    expect(callMediaListOf({ type: "call.media", callId: "call-1", list: { version: "3" } }, "call-1")).toBeNull();
  });

  test("room events: faces and captions as their text, an agent's activity, anything else dropped", () => {
    const face = { k: "nod", amp: 0.4 };
    const caption = { id: "c1", speaker: "a:ada", text: "Hi", final: true, lang: "en" };
    const event = {
      type: "call.room",
      callId: "call-1",
      events: [
        { from: "a:ada", kind: "face", face },
        { from: "a:ada", kind: "caption", caption },
        { from: "a:ada", kind: "activity", activity: "speaking" },
        { from: "a:ada", kind: "activity", activity: "dancing" },
        { kind: "face", face },
        { from: "a:ada", kind: "address" },
      ],
    };
    const signals = roomSignalsOf(event, "call-1");
    expect(signals).toEqual([
      { from: "a:ada", kind: "face", text: JSON.stringify(face) },
      { from: "a:ada", kind: "captions", text: JSON.stringify(caption) },
      { from: "a:ada", kind: "activity", activity: "speaking" },
    ]);
    expect(faceEventOf(signals[0]?.kind === "face" ? signals[0].text : "")).toEqual({ k: "nod", amp: 0.4 });
    expect(roomSignalsOf(event, "call-2")).toEqual([]);
  });

  test("the call is over: its end on the conversation, or a refusal that says so", () => {
    expect(callEndedIn({ type: "call.ended", call: { id: "call-1" } }, "call-1")).toBe(true);
    expect(callEndedIn({ type: "call.updated", call: { id: "call-1" } }, "call-1")).toBe(false);
    expect(callEndedIn({ type: "call.ended", call: { id: "call-2" } }, "call-1")).toBe(false);
    expect(
      ["call.ended", "call.not_in", "call.not_found", "call.media_gone", "busy"].map((code) => callIsOver({ code })),
    ).toEqual([true, true, true, false, false]);
    expect(callIsOver(new Error("offline"))).toBe(false);
  });

  test("a tile asks for the camera layer its size needs", () => {
    expect([120, 199, 200, 390].map(videoLayerFor)).toEqual(["q", "q", "h", "h"]);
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
    expect(callDropWords("connecting")).toBe("call.voice.connecting");
    expect(callDropWords("connected")).toBeNull();
  });
});

test("the phone takes a client's calls only in its own shape, never the shared client's", () => {
  // The shared client's calls say `inviteAgent`: taking them broke inviting an agent and the voice picker.
  expect(phoneCallsShape({ inviteAgent: async () => ({}), voicePreviewUrl: () => "" })).toBe(false);
  expect(phoneCallsShape({ addAgent: async () => ({}) })).toBe(true);
  expect(phoneCallsShape(undefined)).toBe(false);
});

/** Someone's room member, from the marks the service keeps. */
const memberOn = (s: (typeof MARK_SCENARIOS)[number]): RoomMember | undefined =>
  sfuMembers({
    list: {
      version: 1,
      members: ["u:me", s.identity],
      tracks: [{ identity: s.identity, name: "mic", gen: 1, muted: false, layers: [] }],
      marks: { [s.identity]: s.sfu },
    },
    me: "u:me",
    mic: true,
    camera: false,
    hand: null,
    speaking: new Set(),
    activity: {},
  }).find((m) => m.identity === s.identity);

describe("a call's marks (phone)", () => {
  test.each(MARK_SCENARIOS)("$name", (s) => {
    const m = memberOn(s);
    expect(m?.marks).toEqual(s.shows);
    const tile = tilesOf(call([]), m ? [m] : [], "me").find((t) => t.identity === s.identity);
    const agent = s.identity.startsWith("a:");
    expect(tile).toMatchObject({
      hand: s.shows.hand,
      quiet: agent && s.shows.quiet,
      screen: agent && s.shows.screen,
      agentCamera: agent && s.shows.camera,
      scene: agent ? s.shows.scene : null,
    });
  });
});

test("my own hand on the sfu media shows on my tile from this phone", () => {
  const [me] = sfuMembers({
    list: { version: 1, members: ["u:me"], tracks: [], marks: { "u:me": { hand: 5 } } },
    me: "u:me",
    mic: true,
    camera: false,
    hand: 1_765_000_000_000,
    speaking: new Set(),
    activity: {},
  });
  expect(me?.marks.hand).toBe(1_765_000_000_000);
});

test("agents of one office group on office rooms share an office on the phone too; the rest keep their rooms", () => {
  const call: CallView = {
    id: "c1",
    channelId: "ch",
    kind: "channel",
    state: "live",
    startedAt: new Date(1_000_000).toISOString(),
    endedAt: null,
    endReason: null,
    participants: [
      { kind: "agent", id: "ada", state: "in", voice: "on", office: "g" },
      { kind: "agent", id: "bruno", state: "in", voice: "on", office: "g" },
      { kind: "agent", id: "clara", state: "in", voice: "on", office: null },
    ],
  };
  const room = ["a:ada", "a:bruno", "a:clara"].map((identity) => ({
    identity,
    speaking: identity === "a:bruno",
    mic: true,
    camera: false,
    attributes: {},
    marks: NO_MARKS,
  })) as RoomMember[];
  const tiles = tilesOf(call, room, "me");
  const scenes: Record<string, string> = { ada: "open", bruno: "tidy", clara: "cowork" };
  const walk = { from: "a:ada", to: "a:bruno", at: 2_000_000, back: null };
  const views = officeViewsOf(tiles, (x) => ({ scene: scenes[x.id], color: "sky" }), [walk], 1_000_000);
  expect([...views.keys()].sort()).toEqual(["a:ada", "a:bruno"]);
  expect(views.get("a:ada")?.office).toBe(views.get("a:bruno")?.office as never);
  expect(views.get("a:bruno")?.speaking.has("a:bruno")).toBe(true);
  expect(views.get("a:ada")?.walks).toEqual([walk]);
  expect(views.get("a:ada")?.clock0).toBe(1_000_000);
});

test("a face with its hand up looks at the hand until it speaks", () => {
  expect(faceGaze(true, false, "you")).toBe("hand");
  expect(faceGaze(true, true, "you")).toBe("you");
  expect(faceGaze(false, false, "aside")).toBe("aside");
});

test("an office camera is recorded once while everyone sits, and again for each moment of a walk", () => {
  const office = officeFor(["a:ada", "a:bruno"].map((who) => ({ who, color: "sky" as const })));
  const view: OfficeView = { office, desk: 0, walks: [], clock0: 0, speaking: new Set() };
  const scene = officeScene(view.office, view.desk);
  const seated = cameraLayers(scene, { view, who: office.desks[0]?.who as string, walk: null, now: 1 });
  expect(cameraLayers(scene, { view, who: office.desks[0]?.who as string, walk: null, now: 2 })).toBe(seated);
  const walk = { from: "a:ada", to: "a:bruno", at: 0, back: null };
  const moving = cameraLayers(scene, { view, who: "a:bruno", walk, now: 2000 });
  expect(cameraLayers(scene, { view, who: "a:bruno", walk, now: 2000 })).not.toBe(moving);
  expect(moving.back.length).toBeGreaterThan(0);
});
