import type { CallRing } from "@agenteschat/client";
import { RING_GIVE_UP_MS } from "@agenteschat/client/lib/call-sounds";
import { useSyncExternalStore } from "react";

/**
 * The calls that ring this phone, or did a moment ago (ADR 0298). A ring reaches it several ways (`call.ring`, the older
 * `call.ringing`, the read of what rings now, its push, the call itself): the first starts it, the others change
 * nothing, it stops when its time is up whatever else happens, and one that ended here never starts again. Kept outside
 * React, and light: the pushes' handler reads it too.
 */

/** A ring as it reaches the phone. Without `ringId` and `endsAt` from a server older than them. */
export type RingHeard = Omit<CallRing, "ringId" | "endsAt" | "from"> & {
  ringId?: string | undefined;
  endsAt?: string | undefined;
  /** Null: the call doesn't say who calls. */
  from: CallRing["from"] | null;
};

export interface Ring extends RingHeard {
  /** When this phone heard of it, and when it stops by itself (ms since the epoch). */
  at: number;
  stopAt: number;
  over: boolean;
}

/** One ring among others: by its own id, or by its call where a server gives it none. */
type RingName = { ringId?: string | undefined; callId: string; endsAt?: string | undefined };

/** How long the server rings someone. */
const RING_MS = 45_000;

/** A ring over stays known this long past its time, for what arrives late. */
const KEPT_MS = 60_000;

let rings: readonly Ring[] = [];
const listeners = new Set<() => void>();
const set = (next: readonly Ring[]) => {
  rings = next;
  for (const l of listeners) l();
};

/**
 * Whether `ring` is the one named. A call rings someone once at a time, so while it goes on, any word of it without an
 * id is of the same ring. Over, one that never got its id is still the one named now if that started before it was
 * heard here; and two words without an id are two rings, as an older server says each once.
 */
function isRing(ring: Ring, { ringId, callId, endsAt }: RingName, now: number): boolean {
  if (ring.callId !== callId) return false;
  if (ring.ringId && ringId) return ring.ringId === ringId;
  if (now >= ring.stopAt) return false;
  if (!ring.over || ring.ringId) return true;
  return Boolean(ringId) && !(endsAt && Date.parse(endsAt) - RING_MS > ring.at);
}
const known = (name: RingName) => rings.find((r) => isRing(r, name, Date.now()));

/** This phone's clock may be off: a time it reads as past, or as too far, is the longest a ring lasts from now. */
function stopOf(endsAt: string | undefined, now: number): number {
  const left = endsAt ? Date.parse(endsAt) - now : Number.NaN;
  return now + (left > 0 && left < RING_GIVE_UP_MS ? left : RING_GIVE_UP_MS);
}

/** Stops the rings whose time is up. */
function expire() {
  const now = Date.now();
  if (rings.some((r) => !r.over && r.stopAt <= now))
    set(rings.map((r) => (!r.over && r.stopAt <= now ? { ...r, over: true } : r)));
}

/** A word of a ring: true when it starts one, false when this phone knows it already (or ended it). */
export function startRing(heard: RingHeard): boolean {
  const now = Date.now();
  const was = known(heard);
  if (was && (was.ringId || !heard.ringId)) return false;
  const stopAt = stopOf(heard.endsAt, now);
  // Named by its id now, it is still the ring that goes on, or ended.
  if (was) set(rings.map((r) => (r === was ? { ...heard, at: was.at, stopAt, over: was.over } : r)));
  else set([...rings.filter((r) => now < r.stopAt + KEPT_MS), { ...heard, at: now, stopAt, over: false }]);
  setTimeout(expire, stopAt - now);
  return !was;
}

/** That ring is over here: answered, declined, put away, or said to be by the server. Heard before the ring too. */
export function endRing(name: RingName & Pick<CallRing, "orgId">) {
  const was = known(name);
  if (was?.over && (was.ringId || !name.ringId)) return;
  // Named as it ends, if it wasn't: the call's next ring, another id, is then never taken for it.
  if (was) return set(rings.map((r) => (r === was ? { ...r, ringId: was.ringId ?? name.ringId, over: true } : r)));
  const now = Date.now();
  const over = { ...name, orgName: "", kind: "dm" as const, from: null };
  set([...rings, { ...over, at: now, stopAt: now + RING_GIVE_UP_MS, over: true }]);
}

/** An older server's word that a call stopped ringing: it names no ring, so one with an id waits for its own end. */
export function endUnnamedRing(callId: string) {
  const was = rings.find((r) => r.callId === callId && !r.ringId && !r.over);
  if (was) endRing(was);
}

/** The rings going on now. */
export const ringsUp = () => rings.filter((r) => !r.over);
export const isRinging = (name: RingName) => known(name)?.over === false;

/** The workspace on screen while this phone is in a call, where no ring opens its screen; null out of one. */
let inCallOn: string | null = null;
export const setInCallOn = (orgId: string | null) => {
  inCallOn = orgId;
};

/**
 * How the system shows the push of a ring nothing here draws: as with the app closed, or without a sound while this
 * phone is in a call. Null: a ring this app was told of, or one the island tells of during a call.
 */
export function pushRings(d: {
  kind?: string;
  orgId?: string;
  callId?: string;
  notificationId?: string;
}): "loudly" | "quietly" | null {
  if (d.kind !== "call_incoming" || !d.callId) return null;
  if (known({ ringId: d.notificationId, callId: d.callId }) || d.orgId === inCallOn) return null;
  return inCallOn ? "quietly" : "loudly";
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The ring of this call that goes on, else the last one this phone heard of: an older one's end may come after it. */
export function useRing(callId: string): Ring | undefined {
  const read = () =>
    rings.findLast((r) => r.callId === callId && !r.over) ?? rings.findLast((r) => r.callId === callId);
  return useSyncExternalStore(subscribe, read, read);
}

/** The calls whose screen is up, one entry for each screen. */
const screens = new Set<{ callId: string }>();

/** This call's screen is up, and shows its rings. The function returned takes it back. */
export function holdCallScreen(callId: string): () => void {
  const screen = { callId };
  screens.add(screen);
  return () => void screens.delete(screen);
}
export const isCallOnScreen = (callId: string) => [...screens].some((s) => s.callId === callId);

/** The rings drawn now, one entry for each screen; `moves`: it closes to open again in the call's workspace. */
const drawn = new Set<{ callId: string; moves: boolean }>();

/** A ring is drawn. The function returned, as its screen goes, ends it: the person put it away, or answered. */
export function holdRing(ring: () => RingHeard): () => void {
  const here = { callId: ring().callId, moves: false };
  drawn.add(here);
  return () => {
    drawn.delete(here);
    if (!here.moves) endRing(ring());
  };
}

/** The app goes to this call's workspace, and the call's screen with it: a ring drawn here goes on there. */
export function takeRingAlong(callId: string) {
  for (const ring of drawn) if (ring.callId === callId) ring.moves = true;
}

/** Tests only. */
export const forgetRings = () => set([]);
