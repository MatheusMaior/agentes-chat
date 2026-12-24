import { beforeEach, describe, expect, test } from "bun:test";
import type { CallParticipant, CallView } from "../src/calls/types";
import { callSeats, forgetCallSeats, whoDidNotPickUp } from "../src/lib/call-seat";

const ME = "me";
const T0 = "2026-12-01T10:00:00.000Z";
const T6 = "2026-12-01T10:00:06.000Z";
const T9 = "2026-12-01T10:00:09.000Z";

const person = (id: string, state: CallParticipant["state"], joinedAt?: string | null): CallParticipant => ({
  kind: "person",
  id,
  state,
  voice: null,
  ...(joinedAt === undefined ? {} : { joinedAt }),
});
const agent = (state: CallParticipant["state"], joinedAt?: string | null, id = "ada"): CallParticipant => ({
  ...person(id, state, joinedAt),
  kind: "agent",
  voice: "on",
});
const call = (kind: CallView["kind"], participants: CallParticipant[], patch: Partial<CallView> = {}): CallView => ({
  id: "c1",
  channelId: "ch1",
  kind,
  state: "live",
  startedAt: T0,
  startedBy: { kind: "person", id: ME },
  endedAt: null,
  endReason: null,
  participants,
  ...patch,
});
const room = (...ids: string[]) => new Set([`u:${ME}`, ...ids]);
const seat = (c: CallView, inRoom: ReadonlySet<string> | null, id = "a:ada") => callSeats(c, inRoom, ME).seats.get(id);
const me = person(ME, "in", T0);

beforeEach(forgetCallSeats);

describe("a seat in a call", () => {
  test("an agent on its way rings, whether the room has it already or not; so does one the room doesn't have yet", () => {
    for (const kind of ["dm", "channel"] as const) {
      forgetCallSeats();
      expect(seat(call(kind, [me, agent("joining", null)]), room())).toBe("calling");
      expect(seat(call(kind, [me, agent("joining", null)]), room("a:ada"))).toBe("calling");
      expect(seat(call(kind, [me, agent("in", T6)]), room())).toBe("calling");
      expect(seat(call(kind, [me, agent("in", T6)]), room("a:ada"))).toBe("in");
    }
  });

  test("one that was in reconnects and never rings: as the server says, or as this device saw", () => {
    expect(seat(call("dm", [me, agent("joining", T6)]), room())).toBe("back");
    // An older server says nothing of when: this device saw it in the room.
    forgetCallSeats();
    expect(seat(call("dm", [me, agent("in")]), room("a:ada"))).toBe("in");
    expect(seat(call("dm", [me, agent("joining")]), room())).toBe("back");
    expect(seat(call("dm", [me, agent("in")]), room())).toBe("back");
  });

  test("one the server says is in, before this device is, reconnects when the room doesn't have it", () => {
    // A tab opened later, or reloaded: its own connection comes up while the agent's is being made again.
    expect(seat(call("dm", [me, agent("in", T6)]), null)).toBe("in");
    expect(callSeats(call("dm", [me, agent("in", T6)]), room(), ME)).toMatchObject({ ringing: false, since: T6 });
    expect(seat(call("dm", [me, agent("in", T6)]), room())).toBe("back");
  });

  test("one that left and is called again rings again", () => {
    expect(seat(call("channel", [me, agent("in", T6)]), room("a:ada"))).toBe("in");
    expect(seat(call("channel", [me, agent("left", T6)]), room())).toBeUndefined();
    expect(seat(call("channel", [me, agent("joining", null)]), room())).toBe("calling");
  });

  test("an agent that called me is connecting, never rung", () => {
    const from = { startedBy: { kind: "agent" as const, id: "ada" } };
    expect(callSeats(call("dm", [me, agent("joining", null)], from), room(), ME)).toMatchObject({
      tone: false,
      ringing: false,
    });
    expect(seat(call("dm", [me, agent("joining", null)], from), room())).toBe("connecting");
    expect(seat(call("dm", [me, agent("in", T6)], from), room())).toBe("connecting");
  });

  test("a person rings until they are in; one answering a direct call keeps ringing on their way", () => {
    expect(seat(call("channel", [me, person("ana", "ringing", null)]), room(), "u:ana")).toBe("calling");
    expect(seat(call("dm", [me, person("ana", "joining", null)]), room(), "u:ana")).toBe("calling");
    expect(seat(call("dm", [me, person("ana", "in", T6)]), room(), "u:ana")).toBe("calling");
    expect(seat(call("dm", [me, person("ana", "ringing", null)]), room("u:ana"), "u:ana")).toBe("in");
  });

  test("a person back from a drop never rings again; rung again after leaving, they do", () => {
    const [here, gone] = [room("u:ana"), room()];
    // An older server says nothing of when they came: this device saw them in the room.
    for (const at of [T6, undefined]) {
      forgetCallSeats();
      expect(seat(call("dm", [me, person("ana", "in", at)]), here, "u:ana")).toBe("in");
      expect(seat(call("dm", [me, person("ana", "left", at)]), gone, "u:ana")).toBeUndefined();
      expect(seat(call("dm", [me, person("ana", "joining", at)]), gone, "u:ana")).toBe("in");
      expect(seat(call("dm", [me, person("ana", "in", at)]), gone, "u:ana")).toBe("in");
      expect(seat(call("dm", [me, person("ana", "left", at)]), gone, "u:ana")).toBeUndefined();
      expect(seat(call("dm", [me, person("ana", "ringing", at)]), gone, "u:ana")).toBe("calling");
      expect(seat(call("dm", [me, person("ana", "joining", at)]), gone, "u:ana")).toBe("calling");
    }
  });

  test("a guest isn't told who left, only sees their seat go: the same for them", () => {
    const theirs = (participants: CallParticipant[]) =>
      call("dm", participants, { guest: true, startedBy: { kind: "person", id: "kim" } });
    const there = theirs([me, person("ana", "in", T6), agent("in", T6)]);
    expect([...callSeats(there, room("u:ana", "a:ada"), ME).seats.values()]).toEqual(["in", "in", "in"]);
    callSeats(theirs([me]), room(), ME);
    const again = callSeats(theirs([me, person("ana", "joining", T6), agent("joining", null)]), room(), ME).seats;
    expect([again.get("u:ana"), again.get("a:ada")]).toEqual(["in", "calling"]);
  });

  test("away from the call, the server alone says who is in", () => {
    const { seats } = callSeats(call("channel", [me, agent("in", T6), agent("joining", null, "max")]), null, ME);
    expect([...seats]).toEqual([
      ["u:me", "in"],
      ["a:ada", "in"],
      ["a:max", "calling"],
    ]);
  });

  test("whoever the room has before the call's row says so is in", () => {
    expect(seat(call("channel", [me]), room("a:ada"))).toBe("in");
    expect([...callSeats(undefined, room("a:ada"), ME).seats.values()]).toEqual(["in", "in"]);
  });
});

describe("a direct call's line and tone", () => {
  const calling = call("dm", [me, agent("joining", null)]);
  const picked = call("dm", [me, agent("in", T6)]);

  test("rings until the first pickup, then its clock starts there and never jumps back", () => {
    expect(callSeats(calling, room(), ME)).toMatchObject({ ringing: true, tone: true, since: null });
    expect(callSeats(picked, room("a:ada"), ME)).toMatchObject({ ringing: false, tone: false, since: T6 });
    // It dropped, came back with a later time, then left, and another came in: one clock all along.
    for (const next of [
      call("dm", [me, agent("joining", T6)]),
      call("dm", [me, agent("in", T9)]),
      call("dm", [me, agent("left", T9), person("ana", "in", T9)]),
      call("dm", [me, agent("joining", null)]),
    ])
      expect(callSeats(next, room(), ME)).toMatchObject({ ringing: false, tone: false, since: T6 });
  });

  test("a guest rings, picks up and starts the clock as anyone called does, and nobody who comes later moves it", () => {
    const gil = (state: CallParticipant["state"], joinedAt: string | null) => ({
      ...person("gil", state, joinedAt),
      guest: true as const,
    });
    const ana = person("ana", "ringing", null);
    const rung = callSeats(call("dm", [me, ana, gil("ringing", null)]), room(), ME);
    expect(rung).toMatchObject({ ringing: true, tone: true, since: null });
    expect(rung.seats.get("u:gil")).toBe("calling");
    const came = callSeats(call("dm", [me, ana, gil("in", T6)]), room("u:gil"), ME);
    expect(came).toMatchObject({ ringing: false, tone: false, since: T6 });
    expect([came.seats.get("u:gil"), came.seats.get("u:ana")]).toEqual(["in", "calling"]);
    const both = call("dm", [me, person("ana", "in", T9), gil("in", T6)]);
    expect(callSeats(both, room("u:gil", "u:ana"), ME).since).toBe(T6);
    // Taken out, no guest any more: the clock stays.
    expect(callSeats(call("dm", [me, person("gil", "left", T6)]), room(), ME).since).toBe(T6);
  });

  test("a guest in it after who placed it left picked it up: no tone of theirs, whoever it still rings", () => {
    const theirs = call("dm", [person("ana", "ringing", null), person(ME, "in", T6)], { startedBy: null, guest: true });
    expect(callSeats(theirs, room(), ME)).toMatchObject({ ringing: false, tone: false, since: T6 });
  });

  test("a device that opens the call after who picked up has left keeps the same clock", () => {
    const left = call("dm", [me, agent("left", T6)]);
    expect(callSeats(left, room(), ME)).toMatchObject({ ringing: false, tone: false, since: T6 });
  });

  test("someone who answers me starts it, and so do I when I answer", () => {
    const theirs = { startedBy: { kind: "person" as const, id: "ana" } };
    // Until I'm in, it rings for me too, with no tone of theirs.
    for (const state of ["ringing", "joining"] as const) {
      const rung = call("dm", [person("ana", "in", T0), person(ME, state, null)], theirs);
      expect(callSeats(rung, null, ME)).toMatchObject({ ringing: true, tone: false, since: null });
    }
    const answered = call("dm", [person("ana", "in", T0), person(ME, "in", T6)], theirs);
    expect(callSeats(answered, room("u:ana"), ME)).toMatchObject({ ringing: false, tone: false, since: T6 });
  });

  test("nobody left to call makes no tone: taken out, declined or missed", () => {
    for (const state of ["left", "declined", "missed"] as const) {
      forgetCallSeats();
      callSeats(calling, room(), ME);
      expect(callSeats(call("dm", [me, agent(state, null)]), room(), ME)).toMatchObject({
        ringing: false,
        tone: false,
        since: null,
      });
    }
  });

  test("a channel's call has no tone and no clock of its own", () => {
    const joining = call("channel", [me, agent("joining", null)]);
    expect(callSeats(joining, room(), ME)).toMatchObject({ ringing: false, tone: false, since: null });
    expect(callSeats(call("channel", [me, agent("in", T6)]), room("a:ada"), ME).since).toBeNull();
  });

  test("a server that says nothing of when they came keeps the call's own clock; the tone still plays", () => {
    const older = call("dm", [person(ME, "in"), agent("joining")], { startedBy: undefined });
    expect(callSeats(older, room(), ME)).toMatchObject({ ringing: false, tone: true, since: null });
    const there = call("dm", [person(ME, "in"), agent("in")], { startedBy: undefined });
    expect(callSeats(there, room("a:ada"), ME)).toMatchObject({ ringing: false, tone: false, since: null });
    expect(callSeats(there, room("a:ada"), ME).seats.get("a:ada")).toBe("in");
  });
});

describe("whoDidNotPickUp", () => {
  test("names who a direct call rang and never got", () => {
    expect(whoDidNotPickUp(call("dm", [me, agent("missed", null)]), ME)).toEqual({ kind: "agent", id: "ada" });
    expect(whoDidNotPickUp(call("dm", [me, person("ana", "declined", null)]), ME)).toEqual({
      kind: "person",
      id: "ana",
    });
    // The media says the call ended a moment before the server's word on who missed it.
    expect(whoDidNotPickUp(call("dm", [me, agent("joining", null)]), ME)).toEqual({ kind: "agent", id: "ada" });
    // An older server's.
    expect(whoDidNotPickUp(call("dm", [person(ME, "in"), person("ana", "missed")]), ME)).toEqual({
      kind: "person",
      id: "ana",
    });
  });

  test("nobody, once someone was in, in a channel, or where I didn't call", () => {
    expect(whoDidNotPickUp(call("dm", [me, agent("left", T6)]), ME)).toBeNull();
    expect(whoDidNotPickUp(call("dm", [me, agent("missed", null), person("ana", "left", T6)]), ME)).toBeNull();
    expect(whoDidNotPickUp(call("channel", [me, agent("missed", null)]), ME)).toBeNull();
    expect(whoDidNotPickUp(call("dm", [me]), ME)).toBeNull();
    expect(whoDidNotPickUp(undefined, ME)).toBeNull();
    const theirs = { startedBy: { kind: "agent" as const, id: "ada" } };
    expect(whoDidNotPickUp(call("dm", [me, agent("joining", null)], theirs), ME)).toBeNull();
  });

  test("a guest called into a call that others left, whose no or silence ended it, is named as theirs to ring", () => {
    const gil = (state: CallParticipant["state"], joinedAt: string | null = null) => ({
      ...person("gil", state, joinedAt),
      guest: true as const,
    });
    const over = (participants: CallParticipant[], patch: Partial<CallView> = {}) =>
      whoDidNotPickUp(call("dm", participants, { state: "ended", endReason: "empty", ...patch }), ME);
    const named = { kind: "person", id: "gil", guest: true } as const;
    for (const state of ["declined", "missed"] as const)
      expect(over([person("ana", "left", T6), gil(state), me])).toEqual(named);
    // The media says it ended a moment before the server does; never while someone else was still in it.
    const live = { state: "live", endReason: null } as const;
    expect(over([person("ana", "left", T6), gil("ringing"), me], live)).toEqual(named);
    expect(over([person("ana", "in", T6), gil("declined"), me], live)).toBeNull();
    // Whoever is left in it reads the same, whoever placed it, but never a guest: they invite nobody.
    expect(over([person("ana", "left", T6), gil("missed"), me], { startedBy: { kind: "person", id: "ana" } })).toEqual(
      named,
    );
    expect(over([gil("missed"), me], { guest: true })).toBeNull();
    // Not what ended it: the call went on after, for the others or until I was quiet.
    expect(over([gil("declined"), person("ana", "left", T6), me])).toBeNull();
    expect(over([person("ana", "left", T6), gil("missed"), me], { endReason: "idle" })).toBeNull();
    // Nobody came at all: calling again rings the conversation's own person, so they are the one named.
    expect(over([gil("declined"), person("ana", "missed", null), me])).toEqual({ kind: "person", id: "ana" });
  });

  test("a guest taken out while they rang didn't miss the call", () => {
    const out = person("gil", "left", null);
    expect(whoDidNotPickUp(call("dm", [me, out]), ME)).toBeNull();
    expect(
      whoDidNotPickUp(call("dm", [person("ana", "left", T6), out, me], { state: "ended", endReason: "empty" }), ME),
    ).toBeNull();
    // Nor does it hide who did.
    expect(whoDidNotPickUp(call("dm", [me, out, person("ana", "missed", null)]), ME)).toEqual({
      kind: "person",
      id: "ana",
    });
  });
});
