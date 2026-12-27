import { releaseMySeat } from "@agenteschat/client";
import { seatHeld } from "@agenteschat/client/lib/call-room";
import { answerWithin, sendRetries, sendWaits } from "@agenteschat/client/lib/errors";
import { type PushData, readPushData } from "@/lib/push-payload";
import { placeAccounts, placeOfPush } from "@/lib/server";
import { callsAt } from "./api";
import { JOIN_LIMIT_MS } from "./logic";
import { endRing, ringStopsAt } from "./rings";

/** Between tries of a Decline or an Answer that didn't reach the server. */
const AGAIN_MS = 2_000;
export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * What `attempt` (told how many went before) gives, tried again while the ring lasts when no answer came. Throws what
 * the server refuses with, or what the last try did.
 */
export async function whileItRings<T>(
  endsAt: string | undefined,
  attempt: (tries: number) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<T> {
  const until = ringStopsAt(endsAt, Date.now());
  for (let tries = 0; ; tries++) {
    try {
      return await attempt(tries);
    } catch (error) {
      if (!sendWaits(error) && !sendRetries(error)) throw error;
      await wait(AGAIN_MS);
      if (Date.now() >= until) throw error;
    }
  }
}

/** A ring's push from its data as it came, with when it ends. */
export function readRing(push: string | undefined): PushData & { endsAt?: string } {
  try {
    const raw = JSON.parse(push ?? "") as { endsAt?: unknown };
    return { ...readPushData(raw), ...(typeof raw.endsAt === "string" ? { endsAt: raw.endsAt } : {}) };
  } catch {
    return {};
  }
}

/**
 * The seats an Answer over the lock screen asked for, by call, until its call begins here: the server takes the ring as
 * answered as it gives one.
 */
export const seatsAsked = new Map<string, Promise<unknown>>();

/**
 * Declines a ring with the app closed or behind, or gives up an Answer whose call hadn't begun: told to the server the
 * push came from, as the account it was for, tried again while the ring lasts there. A server that refuses is not
 * asked again.
 */
export async function declineRing(push: string, wait = sleep) {
  const { orgId, callId, notificationId: ringId, endsAt, ...whose } = readRing(push);
  const place = placeOfPush(whose);
  if (!orgId || !callId) return;
  endRing({ ringId, callId, orgId });
  if (!place) return;
  const calls = callsAt(place);
  const seat = seatsAsked.get(callId);
  seatsAsked.delete(callId);
  const giveBack = async () => {
    // A leave that overtook it would leave nothing, and the seat be taken after it.
    const refused = await answerWithin(Promise.resolve(seat), JOIN_LIMIT_MS).then(
      () => false,
      (error) => !sendWaits(error) && !sendRetries(error),
    );
    if (refused) return;
    // My other device may be in it: a leave would take the call from that one.
    const me = `u:${placeAccounts()[place]?.id ?? whose.user}`;
    const call = await answerWithin(calls.get(orgId, callId), JOIN_LIMIT_MS).catch(() => null);
    if (!call || !seatHeld(call, me)) await answerWithin(calls.leave(orgId, callId), JOIN_LIMIT_MS);
    if (call) releaseMySeat(call.channelId);
  };
  const decline = async (tries: number) => {
    // Its time is up, or the try before was taken and only its answer lost: the call may be ringing anew by now, and a
    // Decline names the call alone.
    const late = tries > 0 || (endsAt !== undefined && Date.parse(endsAt) <= Date.now());
    if (late && (await answerWithin(calls.ringing(ringId), JOIN_LIMIT_MS)).over) return;
    await answerWithin(calls.decline(orgId, callId), JOIN_LIMIT_MS);
  };
  await whileItRings(endsAt, seat ? giveBack : decline, wait).catch(() => undefined);
}
