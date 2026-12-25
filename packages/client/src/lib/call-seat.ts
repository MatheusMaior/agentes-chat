import type { CallParticipant, CallView } from "../calls/types";
import { callIdentity, parseCallIdentity } from "./call-card";

/**
 * Where someone's seat in a call stands on this device, for the web and the phone. Nobody looks in before they hear:
 * `calling`: not there yet, never was, so they ring as anyone called does; `connecting`: the same, but this agent
 * placed the call; `back`: they were in and their connection is on its way back, which never rings; `in`.
 */
export type CallSeatState = "calling" | "connecting" | "back" | "in";

type Seat = Pick<CallParticipant, "kind" | "id" | "state" | "joinedAt" | "guest">;
type Call = Pick<CallView, "id" | "kind" | "startedBy" | "guest" | "endReason"> & { participants: readonly Seat[] };

/** Who a direct call rang and never got. `guest`: only being invited again rings them, calling the conversation doesn't. */
export interface CallNoAnswer {
  kind: CallParticipant["kind"];
  id: string;
  guest?: true;
}

export interface CallSeats {
  /** By room identity, in the call's order, then whoever only the room has yet. Who left, declined or missed it isn't. */
  seats: ReadonlyMap<string, CallSeatState>;
  /** A direct call nobody called is in yet, me included: "Ringing" stands where its clock goes. */
  ringing: boolean;
  /** The caller hears the ring: as `ringing` for anyone but me, and with an older server too. */
  tone: boolean;
  /** When a direct call was first picked up, for its clock; null while nobody did, and wherever the clock is the call's. */
  since: string | null;
}

/** What this device saw of a call, so nobody it saw in rings again and a clock once started never moves. */
interface Seen {
  in: Set<string>;
  /** Who was in it and went: back without being rung, they are on their way in, never called anew. */
  out: Set<string>;
  since: string | null;
}
const CALLS_KEPT = 20;
const calls = new Map<string, Seen>();

function seenOf(callId: string): Seen {
  const known = calls.get(callId);
  if (known) return known;
  const seen: Seen = { in: new Set(), out: new Set(), since: null };
  calls.set(callId, seen);
  for (const id of calls.keys()) if (calls.size > CALLS_KEPT) calls.delete(id);
  return seen;
}

/** Forgets what this device saw of its calls (tests, whose calls share ids). */
export const forgetCallSeats = () => calls.clear();

/** Seats of who isn't in the call and isn't on their way to it. */
export const GONE = new Set<string>(["left", "declined", "missed"]);

function seatOf(
  p: Seat,
  o: { dm: boolean; here: boolean | null; seen: boolean; back: boolean; placed: boolean },
): CallSeatState {
  if (p.kind === "agent") {
    if (p.state === "in" && o.here !== false) return "in";
    // `in` for the server and not in the room yet: its picture is on its way, or it dropped a moment ago.
    if (o.seen || (p.state === "joining" && p.joinedAt)) return "back";
    return o.placed ? "connecting" : "calling";
  }
  if (o.here) return "in";
  if (p.state === "ringing") return "calling";
  // Answered a direct call and on their way: their tile goes on ringing, never gone for a moment.
  const arrived = o.back || (o.here === null ? p.state === "in" : o.seen);
  return o.dm && !o.placed && !arrived ? "calling" : "in";
}

/**
 * Everyone's seat in the call, and its line. `room`: the identities the media room has, null where this device isn't in
 * it (or not yet), which leaves the server's word alone.
 */
export function callSeats(call: Call | null | undefined, room: ReadonlySet<string> | null, meId: string): CallSeats {
  const seats = new Map<string, CallSeatState>();
  if (!call) {
    for (const id of room ?? []) seats.set(id, "in");
    return { seats, ringing: false, tone: false, since: null };
  }
  const seen = seenOf(call.id);
  const dm = call.kind === "dm";
  const me = callIdentity("person", meId);
  // Unsaid for a guest once that person left, who is never the guest.
  const caller = call.startedBy ? callIdentity(call.startedBy.kind, call.startedBy.id) : call.guest ? null : me;
  /** Whoever was in it and left picked it up all the same, on a device that comes to the call later too. */
  let met = false;
  // A guest isn't told who left: their seat is just not there any more.
  const seated = new Set(call.participants.map((p) => callIdentity(p.kind, p.id)));
  for (const id of seen.in) if (!seated.has(id) && !room?.has(id) && seen.in.delete(id)) seen.out.add(id);
  for (const p of call.participants) {
    const id = callIdentity(p.kind, p.id);
    const here = room?.has(id) ?? null;
    if (GONE.has(p.state)) {
      if (p.joinedAt && id !== caller) met = true;
      if (seen.in.delete(id) || p.joinedAt) seen.out.add(id);
      if (here) seats.set(id, "in");
      continue;
    }
    if (p.state === "ringing") seen.out.delete(id);
    const seat = seatOf(p, { dm, here, seen: seen.in.has(id), back: seen.out.has(id), placed: id === caller });
    // Away from the room too: what the server said of it holds as this device's own connection comes up.
    if (seat === "in" && here !== false) seen.in.add(id);
    seats.set(id, seat);
  }
  for (const id of room ?? []) if (!seats.has(id)) seats.set(id, "in");
  if (!dm) return { seats, ringing: false, tone: false, since: null };

  met ||= [...seats].some(([id, seat]) => id !== caller && (seat === "in" || seat === "back"));
  if (met && !seen.since) {
    const times = call.participants.flatMap((p) =>
      p.joinedAt && callIdentity(p.kind, p.id) !== caller ? [p.joinedAt] : [],
    );
    seen.since = times.sort()[0] ?? new Date().toISOString();
  }
  const called = seen.since ? [] : [...seats].flatMap(([id, seat]) => (seat === "calling" ? [id] : []));
  // A server from before says nothing of when they came: the call's own clock then.
  const says = call.participants.some((p) => p.joinedAt !== undefined);
  return {
    seats,
    tone: called.some((id) => id !== me),
    ringing: says && called.length > 0,
    since: says ? seen.since : null,
  };
}

/** Who is in a live call, from outside it: who is only being called isn't. */
export const seatedIn = (call: Call, meId: string) =>
  [...callSeats(call, null, meId).seats].flatMap(([identity, seat]) => {
    const who = seat === "in" || seat === "back" ? parseCallIdentity(identity) : null;
    return who ? [{ key: identity, ...who }] : [];
  });

/**
 * Who a direct call rang and never got, once it is over: of one I placed that nobody came to, or the guest whose silence
 * ended the one I was left alone in. Someone taken out while they rang is neither. Null for any other call.
 */
export function whoDidNotPickUp(call: Call | null | undefined, meId: string): CallNoAnswer | null {
  if (call?.kind !== "dm" || call.guest) return null;
  const seen = seenOf(call.id);
  const cameNever = (p: Seat) => !p.joinedAt && !seen.in.has(callIdentity(p.kind, p.id));
  const others = call.participants.filter(
    (p) => !(p.kind === "person" && p.id === meId) && !(p.state === "left" && p.joinedAt === null && cameNever(p)),
  );
  const answer = (p: Seat | undefined) =>
    p ? { kind: p.kind, id: p.id, ...(p.guest ? { guest: true as const } : {}) } : null;
  const never = (p: Seat) => cameNever(p) && p.state !== "left" && p.state !== "in";
  if (others.every(never)) {
    const mine = !call.startedBy || callIdentity(call.startedBy.kind, call.startedBy.id) === `u:${meId}`;
    return mine ? answer(others.find((p) => !p.guest) ?? others[0]) : null;
  }
  // The server lists them by their last change: with someone gone after the guest's answer, that isn't what ended it.
  const last = others.at(-1);
  if (!last?.guest || last.state === "in" || last.state === "joining" || last.state === "left") return null;
  // The device may hear that it ended before the server's word on why: I was alone, then, as they still rang.
  const alone = !call.endReason && others.every((p) => p === last || GONE.has(p.state));
  return call.endReason === "empty" || alone ? answer(last) : null;
}
