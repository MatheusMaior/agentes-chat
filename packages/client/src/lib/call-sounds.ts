import type { SoundName } from "./sounds";

/**
 * The sounds of a call on this device (ADR 0070 addendum of 2026-12-14), from how its state changed. Web and phone feed
 * it their own call state; the mic's sounds play from the person's own press, not from here.
 */
export interface CallSoundState {
  status: string;
  /** Room identities: `u:<userId>`, `a:<agentId>`, and each one's raised hand (the web's `hand`, the phone's marks). */
  members: readonly { identity: string; hand?: number | null; marks?: { hand: number | null } }[];
}

const handOf = (m: CallSoundState["members"][number]) => m.hand ?? m.marks?.hand ?? null;

/** Still in the call while it reconnects, and after it gave up until the person leaves or tries again. */
const inCall = (s: CallSoundState) => s.status === "connected" || s.status === "reconnecting" || s.status === "lost";

/**
 * In the call, out of it, who came or went since (never me), and a hand going up (mine too, everyone hears it; going
 * down is silent). Those already in the room when I join make no sound
 * each: the call's own start says it. A drop and its return have their own sounds (`startReconnectSounds`), and who
 * the room shows meanwhile makes none: a rejoin's room is the same call, not people coming and going.
 */
export function callSoundsBetween(prev: CallSoundState, next: CallSoundState, me: string): SoundName[] {
  const was = inCall(prev);
  const is = inCall(next);
  if (!was && is) return ["callStart"];
  if (was && !is) return ["callEnd"];
  if (prev.status !== "connected" || next.status !== "connected") return [];
  if (prev.members.length === 0 || prev.members === next.members) return [];
  const before = new Set(prev.members.map((m) => m.identity));
  const after = new Set(next.members.map((m) => m.identity));
  const out = new Set<SoundName>();
  for (const id of after) if (id !== me && !before.has(id)) out.add(id.startsWith("a:") ? "agentJoin" : "personJoin");
  for (const id of before) if (id !== me && !after.has(id)) out.add(id.startsWith("a:") ? "agentLeave" : "personLeave");
  const hands = new Map(prev.members.map((m) => [m.identity, handOf(m)]));
  for (const m of next.members) {
    const was = hands.get(m.identity);
    const up = handOf(m);
    if (was !== undefined && up !== null && (was === null || up > was)) out.add("handRaise");
  }
  return [...out];
}

/** I called someone in a DM and they haven't come yet: the caller's ring plays. */
export const ringsBack = (kind: string | null | undefined, s: CallSoundState, me: string) =>
  kind === "dm" && s.status === "connected" && s.members.every((m) => m.identity === me);

/** How often a ring (mine, or the caller's) plays again. */
export const RING_EVERY_MS = 3000;
/** The caller's first ring waits for the call's start sound to end. */
export const RING_BACK_FIRST_MS = 700;
/** The server stops a ring at 45 s; a ring that heard nothing stops by itself after this. */
export const RING_GIVE_UP_MS = 60_000;
