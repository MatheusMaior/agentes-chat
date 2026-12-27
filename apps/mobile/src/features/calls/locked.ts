import { holdMySeat, seatAsked } from "@agenteschat/client";
import { seatHeld } from "@agenteschat/client/lib/call-room";
import { answerWithin } from "@agenteschat/client/lib/errors";
import { placeAccounts, placeOfPush } from "@/lib/server";
import { callsAt } from "./api";
import { type readRing, seatsAsked, sleep, whileItRings } from "./decline";
import { JOIN_LIMIT_MS } from "./logic";
import { isCapturing, liveRecordingOf } from "./recording";
import { endRing } from "./rings";
import { callLeft, callNow, forgetCall, joinCall, leaveCall } from "./session";

/**
 * Joins the call of a ring answered over the lock screen, by its id, on the server and as the account its push names,
 * whichever the app itself is on. No answer from the server is tried again while the ring lasts, until `left`: the person
 * left its screen, and `declineRing` tells the server. Throws what they are told.
 */
export async function answerLocked(
  push: ReturnType<typeof readRing>,
  left: () => boolean,
  wait = sleep,
): Promise<void> {
  const { orgId, callId } = push;
  const place = placeOfPush(push);
  if (!orgId || !callId || !place) throw new Error("no call of this phone's to join");
  endRing({ ringId: push.notificationId, callId, orgId });
  const here = callNow();
  if (here?.callId === callId && here.status !== "ended") return;
  const calls = callsAt(place);
  await callLeft();
  const meId = placeAccounts()[place]?.id ?? push.user ?? "";
  // Kept as the person leaves meanwhile, for `declineRing` to let go once it gave the seat back.
  let seat: ((failed?: unknown) => void) | undefined;
  const found = await whileItRings(
    push.endsAt,
    async () => {
      if (left()) return null;
      const call = await answerWithin(calls.get(orgId, callId), JOIN_LIMIT_MS);
      if (left()) return null;
      if (!seat && !seatHeld(call, `u:${meId}`)) {
        const asked = { orgId, channelId: call.channelId, meId };
        const release = holdMySeat(asked);
        seat = (failed) => seatAsked(release, asked, calls, failed);
      }
      const join = calls.token(orgId, callId);
      seatsAsked.set(callId, join);
      return { call, join: await answerWithin(join, JOIN_LIMIT_MS) };
    },
    wait,
  ).catch((error) => {
    seat?.(error);
    throw error;
  });
  if (!found || left()) return;
  // The call this phone is in goes first: Leave may be pressed while the server is told, and the seat is given back.
  if (callNow()?.callId !== callId) void leaveCall("left");
  await callLeft();
  if (left()) return;
  forgetCall();
  seatsAsked.delete(callId);
  const { call, join } = found;
  const { channelId, guest } = call;
  await joinCall({ place, calls, orgId, callId, channelId, meId, join, guest, from: "ring", micAllowed: true });
}

/** How often the call is asked whether it records: the app's own connection, which is told, is away under the lock. */
export const RECORDING_ASKED_MS = 10_000;

/** Tells since when this call records, or null, at once and as it goes on, until the returned stop. */
export function watchRecording(push: ReturnType<typeof readRing>, hear: (since: string | null) => void): () => void {
  const { orgId, callId } = push;
  const place = placeOfPush(push);
  if (!orgId || !callId || !place) return () => undefined;
  const calls = callsAt(place);
  let stopped = false;
  let asking = false;
  const ask = async () => {
    if (asking) return;
    asking = true;
    const call = await answerWithin(calls.get(orgId, callId), JOIN_LIMIT_MS).catch(() => null);
    asking = false;
    if (!call || stopped) return;
    const live = liveRecordingOf(call);
    hear(isCapturing(live) ? live.startedAt : null);
  };
  void ask();
  const every = setInterval(() => void ask(), RECORDING_ASKED_MS);
  return () => {
    stopped = true;
    clearInterval(every);
  };
}
