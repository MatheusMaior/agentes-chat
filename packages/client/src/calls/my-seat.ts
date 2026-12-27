import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { answerWithin, sendRetries, sendRetryDelay, sendWaits } from "../lib/errors";
import type { CallPresence, CallView } from "./types";

/**
 * My seat in a conversation's call while this device takes it or gives it up, and the server still has it the other way.
 * A list that seats me meanwhile means this device, which is not in the call: read as it comes, it would say I am in it
 * on another one. So every answer about calls passes here on its way into the cache.
 */
export interface SeatMove {
  orgId: string;
  channelId: string;
  meId: string;
  /** The call I leave: read by itself too, my seat is left. On the way in it isn't held: that seat is my own tile there. */
  callId?: string;
  /** It ended: a list that still has it is from before. */
  ended?: boolean;
}

/**
 * A leave or a join with no answer by then no longer hides anything: the server let go by itself of a seat nobody came to
 * (its `JOIN_GRACE_MS`, then its sweep of each minute), so its word stands.
 */
export const SEAT_HELD_MS = 120_000;

/** How long a leave may go unanswered before it is sent again. */
const LEAVE_LIMIT_MS = 10_000;

type Call = Pick<CallView, "channelId" | "participants" | "meetingId">;
type Held = SeatMove & { over: number | null; release: () => void };

/** The last move in each conversation, kept once over for the answers asked for before that. */
const moves = new Map<string, Held>();
const followers = new Set<(move: SeatMove, over: boolean) => void>();
let clock = 0;

/** Before asking the server about calls: what its answer is read with, as it may be older than a move that ends meanwhile. */
export const askedNow = () => ++clock;

const holds = (move: Held | undefined, asked: number): move is Held =>
  move !== undefined && (move.over === null || asked < move.over);

/** Holds my seat back from the lists until the returned release, which has them read again. */
export function holdMySeat(move: SeatMove): () => void {
  const release = () => {
    if (mine.over !== null) return;
    mine.over = ++clock;
    clearTimeout(late);
    for (const tell of followers) tell(move, true);
  };
  const mine: Held = { ...move, over: null, release };
  const late = setTimeout(release, SEAT_HELD_MS);
  moves.set(move.channelId, mine);
  for (const tell of followers) tell(move, false);
  return release;
}

/** Nothing holds my seat in that conversation's call any more: this device is in it now, or gave it back. */
export const releaseMySeat = (channelId: string) => moves.get(channelId)?.release();

/**
 * Gives a held seat back: `leave` tells the server, and only its answer, whichever it is, releases the seat. With none (no
 * network, the server failing) it is told again while the seat is held, `ago` after the first time: a device of mine that
 * took the seat since keeps it. Settles once the first try does.
 */
export async function giveUpMySeat(release: () => void, leave: (ago?: number) => Promise<unknown>): Promise<void> {
  const since = Date.now();
  const tell = async (tries: number): Promise<void> => {
    if (![...moves.values()].some((move) => move.release === release && move.over === null)) return;
    try {
      await answerWithin(leave(tries ? Date.now() - since : undefined), LEAVE_LIMIT_MS);
    } catch (error) {
      if (sendWaits(error) || sendRetries(error))
        return void setTimeout(() => void tell(tries + 1), sendRetryDelay(tries, error));
    }
    release();
  };
  await tell(0);
}

/**
 * The asking for a seat is over, as it `failed` or not. With no answer the server may have seated me for nobody: that seat
 * goes back too, held till then.
 */
export function seatAsked(
  release: () => void,
  { orgId, channelId, meId }: SeatMove,
  calls: {
    live(orgId: string): Promise<CallView[]>;
    leave(orgId: string, callId: string, ago?: number): Promise<unknown>;
  },
  failed?: unknown,
): void {
  const lost = sendWaits(failed) || sendRetries(failed);
  if (!lost) release();
  else
    void giveUpMySeat(release, async (ago) => {
      // Only on its way: one that is in is another device of mine.
      const call = (await calls.live(orgId)).find(
        (c) =>
          c.channelId === channelId &&
          c.participants.some((p) => p.kind === "person" && p.id === meId && p.state === "joining"),
      );
      if (call) await calls.leave(orgId, call.id, ago);
    });
}

const isIn = (p: CallView["participants"][number]) =>
  p.kind === "person" && (p.state === "in" || p.state === "joining");

const seatLeft = <C extends Call>(call: C, asked: number): C => {
  const move = moves.get(call.channelId);
  if (!holds(move, asked) || !call.participants.some((p) => isIn(p) && p.id === move.meId)) return call;
  return {
    ...call,
    participants: call.participants.map((p) => (isIn(p) && p.id === move.meId ? { ...p, state: "left" } : p)),
  };
};

/** The one call as the server says it, my seat left while I leave it. `asked`: when it was asked for; without one, it is news of now. */
export const withoutMySeat = <C extends Call & Pick<CallView, "id">>(call: C, asked = clock): C =>
  moves.get(call.channelId)?.callId === call.id ? seatLeft(call, asked) : call;

/** The live calls, my held seats left; without the call that ends with it, as an outside meeting alone doesn't. */
export const callsWithoutMySeat = <C extends Call>(calls: readonly C[], asked = clock): C[] =>
  calls.flatMap((call) => {
    const move = moves.get(call.channelId);
    if (holds(move, asked) && move.ended) return [];
    const seen = seatLeft(call, asked);
    return seen === call || call.meetingId || seen.participants.some(isIn) ? [seen] : [];
  });

/** Who is in a call now, without me where my seat is held. A direct call has no conversation there. */
export const presenceWithoutMySeat = (orgId: string, list: readonly CallPresence[], asked = clock): CallPresence[] => {
  const held = [...moves.values()].filter((move) => move.orgId === orgId && holds(move, asked));
  return list.filter(
    (p) =>
      p.kind !== "person" ||
      !held.some((move) => move.meId === p.id && (p.channelId === null || p.channelId === move.channelId)),
  );
};

/** Keeps a cache right as my seat moves: my seat out of it at once, and all of it read again when that is over. */
export function followMySeat(
  qc: QueryClient,
  keys: {
    live(orgId: string): QueryKey;
    presence(orgId: string): QueryKey;
    call?(orgId: string, callId: string): QueryKey;
  },
): () => void {
  const follow = ({ orgId, callId }: SeatMove, over: boolean) => {
    const one = callId && keys.call?.(orgId, callId);
    if (over) {
      // `presence` is under it.
      void qc.invalidateQueries({ queryKey: keys.live(orgId) });
      if (one) void qc.invalidateQueries({ queryKey: one });
      return;
    }
    qc.setQueryData<CallView[]>(keys.live(orgId), (list) => list && callsWithoutMySeat(list));
    qc.setQueryData<CallPresence[]>(keys.presence(orgId), (list) => list && presenceWithoutMySeat(orgId, list));
    if (one) qc.setQueryData<CallView>(one, (call) => call && withoutMySeat(call));
  };
  followers.add(follow);
  return () => void followers.delete(follow);
}
