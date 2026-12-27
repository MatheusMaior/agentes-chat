import type { CallKind, CallRing, CallRinging } from "../calls/types";
import { RING_GIVE_UP_MS } from "./call-sounds";

/** How long a ring lasts (the server's `RING_MS`). */
export const RING_MS = 45_000;
/** How long a ring that ended here is remembered: longer than any ring, so nothing late starts it again. */
export const RING_OVER_KEPT_MS = 60_000;

/** A call ringing this device: known by `ringId`, or by its call where the server names none (one from before). */
export interface HeardRing {
  ringId: string | null;
  callId: string;
  orgId: string;
  /** Its workspace and caller by name, for a workspace not on screen; empty where the server doesn't say them. */
  orgName: string;
  from: CallRing["from"];
  /** Why, when an agent calls (`CallRing.reason`); a ring's `reason` here is how it ended. */
  why?: string;
  /** Null until known: a guest's ring doesn't say it. */
  channelId: string | null;
  kind: CallKind | null;
  /** When this device first heard it, and when it stops by itself, on this device's clock (ms). */
  since: number;
  endsAt: number;
}

/** A ring that ended here: answered, declined, silenced, or over. */
export interface EndedRing {
  ringId: string | null;
  callId: string;
  until: number;
}

export interface Rings {
  on: readonly HeardRing[];
  over: readonly EndedRing[];
}

type RingName = Pick<HeardRing, "ringId" | "callId">;
const sameRing = (a: RingName, b: RingName) => (a.ringId && b.ringId ? a.ringId === b.ringId : a.callId === b.callId);

/** `call.ring`, or one the read lists. A clock too far off to say when it stops gives it a whole ring's time, no more. */
export function ringOf(ring: CallRing, now: number): HeardRing {
  const { ringId, callId, orgId, orgName, from, kind } = ring;
  const at = Date.parse(ring.endsAt);
  const endsAt = at > now && at <= now + RING_MS ? at : now + RING_MS;
  return {
    ringId,
    callId,
    orgId,
    orgName,
    from,
    ...(ring.reason ? { why: ring.reason } : {}),
    kind,
    channelId: ring.channelId ?? null,
    since: now,
    endsAt,
  };
}

/** `call.ringing`: the call's own workspace says it (`orgId`), without a ring's id. */
export function ringWithoutId(ring: CallRinging, orgId: string, now: number): HeardRing {
  const { callId, channelId } = ring;
  const from = { ...ring.from, name: "", image: null };
  const endsAt = now + RING_GIVE_UP_MS;
  return { ringId: null, callId, orgId, orgName: "", from, kind: ring.kind ?? null, channelId, since: now, endsAt };
}

/** A ring arrived, whichever way: the first starts it, a later one only fills in what it didn't say. */
export function hearRing(rings: Rings, ring: HeardRing, now: number): Rings {
  const known = rings.on.find((r) => sameRing(r, ring));
  if (known) {
    const named = known.ringId ? known : ring;
    const channelId = known.channelId ?? ring.channelId;
    if (named.ringId === known.ringId && channelId === known.channelId) return rings;
    const filled = { ...named, channelId, since: known.since };
    return { ...rings, on: rings.on.map((r) => (r === known ? filled : r)) };
  }
  // One with no id is the other word for a ring that ended by its id. Two with none are two rings: a server that
  // names none says each once.
  if (rings.over.some((o) => o.until > now && (ring.ringId || o.ringId) && sameRing(o, ring))) return rings;
  // Rung again in the same call: the ring before is over.
  return { ...rings, on: [...rings.on.filter((r) => r.callId !== ring.callId), ring] };
}

/**
 * A ring ended here or was said to be over. With no id (`call.ring_ended`) it ends only a ring that has none: one with
 * an id has its own end coming, and may be the call's next ring. `until`: another tab's, taken as it is.
 */
export function endRing(rings: Rings, ring: RingName & { until?: number }, now: number): Rings {
  const { ringId, callId, until = now + RING_OVER_KEPT_MS } = ring;
  const on = rings.on.filter((r) => (ringId || !r.ringId ? !sameRing(r, ring) : true));
  const nothing = on.length === rings.on.length;
  if (nothing && (ringId ? rings.over.some((o) => o.ringId === ringId) : ring.until === undefined)) return rings;
  return { on, over: [...rings.over.filter((o) => o.until > now), { ringId, callId, until }] };
}

/** The rings that ended, as a browser keeps them for its other tabs and for a reload; anything else reads as none. */
export function endedRingsOf(raw: string | null, now: number): EndedRing[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.filter(
      (o): o is EndedRing =>
        typeof o?.callId === "string" &&
        (o.ringId === null || typeof o.ringId === "string") &&
        typeof o.until === "number" &&
        o.until > now &&
        o.until <= now + RING_OVER_KEPT_MS,
    );
  } catch {
    return [];
  }
}
