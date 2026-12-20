import { describe, expect, test } from "bun:test";
import {
  clampMini,
  MINI_MARGIN,
  MINI_MIN,
  miniGrip,
  miniStart,
  miniTileCount,
  resizeMini,
  snapMini,
} from "../src/lib/call-mini";
import {
  activityOf,
  HAND_SPEECH_MS,
  handComesDown,
  isAtWork,
  MY_CAPTION_WAIT_MS,
  MY_SPEECH_IDLE,
  myCaptionPending,
  mySpeechAfter,
  mySpeechCaptioned,
  speakerOrder,
  stageAgentPeer,
  stampSpeakers,
  takenOut,
} from "../src/lib/call-room";
import { CALL_IDLE_SNAPSHOT, withMembers } from "../src/lib/call-store";

const view = { width: 1280, height: 800 };

describe("the call's small window", () => {
  test("starts in the bottom right corner, inside the margins", () => {
    const box = miniStart(view);
    expect(box.x + box.w).toBe(view.width - MINI_MARGIN);
    expect(box.y + box.h).toBe(view.height - MINI_MARGIN);
  });

  test("let go, it pulls to the nearer side, and into a corner near the top or the bottom", () => {
    const size = { w: 300, h: 200 };
    // Dropped a little left of the middle of the right half: it goes to the right edge, at its height.
    expect(snapMini({ ...size, x: 700, y: 300 }, view)).toEqual({ ...size, x: view.width - 300 - MINI_MARGIN, y: 300 });
    // Left half: the left edge.
    expect(snapMini({ ...size, x: 400, y: 300 }, view).x).toBe(MINI_MARGIN);
    // Near the top: the top corner; near the bottom: the bottom corner.
    expect(snapMini({ ...size, x: 100, y: 40 }, view)).toMatchObject({ x: MINI_MARGIN, y: MINI_MARGIN });
    expect(snapMini({ ...size, x: 900, y: 560 }, view)).toMatchObject({ y: view.height - 200 - MINI_MARGIN });
    // Dragged past the page: kept whole inside it.
    expect(snapMini({ ...size, x: 5000, y: -400 }, view)).toMatchObject({ x: view.width - 300 - MINI_MARGIN, y: 16 });
  });

  test("resized from the corner facing the page's middle, within its limits", () => {
    const docked = miniStart(view);
    expect(miniGrip(docked, view)).toEqual({ left: true, top: true });
    // Dragging its top-left grip up and left grows it there; its bottom-right corner stays.
    const grown = resizeMini(docked, -100, -60, view);
    expect(grown.w).toBe(docked.w + 100);
    expect(grown.h).toBe(docked.h + 60);
    expect(grown.x + grown.w).toBe(docked.x + docked.w);
    expect(grown.y + grown.h).toBe(docked.y + docked.h);
    const tiny = resizeMini(docked, 900, 900, view);
    expect([tiny.w, tiny.h]).toEqual([MINI_MIN.w, MINI_MIN.h]);
    expect(clampMini({ x: 0, y: 0, w: 10_000, h: 10_000 }, view).w).toBeLessThan(view.width);
  });

  test("a bigger window shows more faces", () => {
    expect(miniTileCount({ w: 300, h: 220 }).count).toBe(1);
    expect(miniTileCount({ w: 520, h: 300 })).toEqual({ columns: 3, count: 6 });
  });
});

describe("an agent's activity", () => {
  test("an agent's state; working counts as at work", () => {
    expect(activityOf("working")).toBe("working");
    expect(activityOf("dancing")).toBe("listening");
    expect(isAtWork("working") && isAtWork("thinking") && !isAtWork("speaking")).toBe(true);
  });

  test("a hand comes down once its person has spoken a moment after raising it, never on a cough", () => {
    expect(handComesDown(100, 200, 200 + HAND_SPEECH_MS - 1)).toBe(false);
    expect(handComesDown(100, 200, 200 + HAND_SPEECH_MS)).toBe(true);
    // Raised while already speaking: that speech isn't the floor it asked for.
    expect(handComesDown(300, 200, 5000)).toBe(false);
    expect(handComesDown(null, 200, 5000)).toBe(false);
  });

  test("the small window shows who speaks, then who spoke last, agents before people, me always last", () => {
    const m = (identity: string, kind: "person" | "agent", speaking = false) => ({ identity, kind, speaking });
    const members = [m("u:me", "person"), m("a:rex", "agent"), m("a:ada", "agent"), m("u:bo", "person")];
    expect(speakerOrder(members, {}, "u:me").map((x) => x.identity)).toEqual(["a:rex", "a:ada", "u:bo", "u:me"]);
    expect(speakerOrder(members, { "u:bo": 5, "a:ada": 9 }, "u:me")[0]?.identity).toBe("a:ada");
    const talking = members.map((x) => (x.identity === "u:bo" ? { ...x, speaking: true } : x));
    expect(speakerOrder(talking, { "a:ada": 9 }, "u:me")[0]?.identity).toBe("u:bo");
    // Me speaking: a window one face wide keeps the last other speaker, never my own face.
    const meTalking = members.map((x) => (x.identity === "u:me" ? { ...x, speaking: true } : x));
    expect(speakerOrder(meTalking, { "a:ada": 9, "u:me": 10 }, "u:me").map((x) => x.identity)).toEqual([
      "a:ada",
      "a:rex",
      "u:bo",
      "u:me",
    ]);
    expect(speakerOrder(members, { "u:me": 99 }, "u:me").at(-1)?.identity).toBe("u:me");
    const stamped = stampSpeakers({}, talking, 42);
    expect(stamped).toEqual({ "u:bo": 42 });
    expect(stampSpeakers(stamped, members, 50)).toBe(stamped);
  });
});

describe("my caption on its way", () => {
  test("shows while I speak and a while after, until a caption of mine comes", () => {
    let s = mySpeechAfter(MY_SPEECH_IDLE, true, 1000);
    expect(myCaptionPending(s, 1000)).toBe(true);
    s = mySpeechAfter(s, false, 3000);
    expect(myCaptionPending(s, 3000 + MY_CAPTION_WAIT_MS - 1)).toBe(true);
    expect(myCaptionPending(s, 3000 + MY_CAPTION_WAIT_MS)).toBe(false);
    expect(myCaptionPending(mySpeechCaptioned(s, 3500), 3600)).toBe(false);
    // Speaking again after that caption: waiting again.
    const again = mySpeechAfter(mySpeechCaptioned(s, 3500), true, 4000);
    expect(myCaptionPending(again, 4000)).toBe(true);
    expect(myCaptionPending(MY_SPEECH_IDLE, 0)).toBe(false);
  });

  test("the store follows my speech and who spoke from the room's members", () => {
    const member = (identity: string, speaking: boolean) => ({
      identity,
      kind: "person" as const,
      id: identity.slice(2),
      speaking,
      micOn: true,
      cameraOn: false,
      screenOn: false,
      activity: null,
      voice: null,
      hand: null,
      quiet: false,
    });
    const next = withMembers(CALL_IDLE_SNAPSHOT, [member("u:me", true), member("u:bo", false)], "u:me", 77);
    expect(next.mySpeech).toMatchObject({ speaking: true, since: 77 });
    expect(next.spokeAt).toEqual({ "u:me": 77 });
  });
});

test("let go by the media server: taken out when my seat is left, my other device when it is still mine", () => {
  const agent = { kind: "agent" as const, id: "me", state: "in" as const, voice: "on" as const };
  const seat = (state: "in" | "joining" | "left") => ({
    participants: [agent, { kind: "person" as const, id: "me", state, voice: null }],
  });
  expect(takenOut(seat("left"), "u:me")).toBe(true);
  expect(takenOut(seat("in"), "u:me")).toBe(false);
  expect(takenOut(seat("joining"), "u:me")).toBe(false);
  // An agent with the same id is not me.
  expect(takenOut({ participants: [agent] }, "u:me")).toBe(true);
});

test("the stage follows the agent's own presence in its file: editing first, never someone else", () => {
  const peer = (clientId: number, kind: string, id: string, mode: string) => ({
    clientId,
    user: { kind, id },
    state: { mode },
  });
  const peers = [
    peer(1, "person", "a-1", "editing"),
    peer(2, "agent", "a-1", "viewing"),
    peer(3, "agent", "a-1", "editing"),
    peer(4, "agent", "a-2", "editing"),
  ];
  expect(stageAgentPeer(peers, "a-1")?.clientId).toBe(3);
  expect(stageAgentPeer(peers.slice(0, 2), "a-1")?.clientId).toBe(2);
  expect(stageAgentPeer(peers, "a-3")).toBeNull();
});
