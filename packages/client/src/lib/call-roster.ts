import type { CallMediaState } from "../calls/types";
import type { CallMember } from "./call-store";

/** A mark before the voice slot, in the order they show. */
export type RosterMark = "hand" | "screen" | "camera" | "silenced";
/**
 * What the voice slot at a roster row's end says: a person's microphone off, an agent whose AI can't answer, stopped or
 * out of voice time.
 */
export type RosterVoiceMark = "micOff" | "ai" | "quiet" | "capped";

/**
 * Someone in a call as a roster row reads them: the room's member while this device is in the call, else what the
 * server says (each device's own microphone, camera and screen, an agent's voice). `hand` and `quiet` come from the room
 * when it carries them.
 */
export type RosterSubject = Pick<CallMember, "kind" | "voice" | "ai"> &
  Partial<CallMediaState> & { hand?: number | null; quiet?: boolean };

/**
 * The small marks on a call roster's row (the sidebar under a voice channel), like Discord's: a raised hand, sharing
 * the screen, the camera on, muted for me, then the voice slot. The voice slot is its own field so a row can keep its
 * room while it is empty: a microphone going on and off never moves the row's words.
 */
export function rosterMarks(
  who: RosterSubject,
  silenced = false,
): { marks: RosterMark[]; voice: RosterVoiceMark | null } {
  const marks: RosterMark[] = [];
  if (who.hand != null) marks.push("hand");
  if (who.screenOn) marks.push("screen");
  if (who.cameraOn) marks.push("camera");
  if (silenced) marks.push("silenced");
  const voice =
    who.kind === "agent"
      ? who.ai
        ? "ai"
        : who.voice === "capped"
          ? "capped"
          : who.quiet
            ? "quiet"
            : null
      : who.micOn === false
        ? "micOff"
        : null;
  return { marks, voice };
}

/**
 * Tells the server this device's microphone, camera and screen in the call, so sidebars outside the call show them:
 * one request at a time, the newest state next, nothing when it didn't change. `reset` when the device leaves (the
 * server forgets it then), so a rejoin says it again.
 */
export function callMediaReporter(send: (callId: string, media: CallMediaState) => Promise<unknown>) {
  let said: string | null = null;
  let next: { callId: string; media: CallMediaState } | null = null;
  let busy = false;
  const flush = async () => {
    busy = true;
    while (next) {
      const { callId, media } = next;
      next = null;
      const key = `${callId}:${media.micOn}:${media.cameraOn}:${media.screenOn}`;
      if (key === said) continue;
      said = key;
      try {
        await send(callId, media);
      } catch {
        if (said === key) said = null;
      }
    }
    busy = false;
  };
  return {
    report(callId: string, media: CallMediaState) {
      next = { callId, media };
      if (!busy) void flush();
    },
    reset() {
      said = null;
      next = null;
    },
  };
}
