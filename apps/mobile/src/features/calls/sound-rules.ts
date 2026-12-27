import type { Sound, SoundKind } from "@/lib/call-audio";

/** Where a call's sound goes, and when the screen goes dark at the ear: decided here, done by `audio-route.ts`. */

/** Something connected: headphones, earbuds, a car. */
export const isConnected = (kind: SoundKind) => kind === "headset" || kind === "bluetooth";

/** What is connected, whichever is in use: Bluetooth first, as the call library takes them. */
const connectedOf = (sound: Sound): SoundKind | undefined =>
  (["bluetooth", "headset"] as const).find((kind) => sound.outputs.some((o) => o.kind === kind));

/** How a call was joined: its ring answered, a person or an agent called, or from its conversation. */
export type CallFrom = "ring" | "direct" | "channel";

/**
 * Whether a call starts on the loudspeaker rather than at the ear, with nothing connected: what is connected comes
 * before both. A ring answered or a person called is held to the ear, as any phone call. A channel's call is joined
 * from its page, the phone in the hand, and a tablet is held to no ear.
 */
export const startsOnSpeaker = (call: { from: CallFrom; tablet: boolean }) => call.tablet || call.from === "channel";

/** What the loudspeaker turned off goes to. */
export const offSpeaker = (sound: Sound): SoundKind => connectedOf(sound) ?? "earpiece";

/** My camera on, or a screen opened full size: the phone leaves the ear, unless the person chose where it sounds. */
export const leavesEar = (sound: Sound, chosen: boolean) => sound.now === "earpiece" && !chosen;

/**
 * Where the sound goes now that something was connected or went, or null to leave it: to what was just connected, and,
 * once what it was on is gone, back to where the call began.
 */
export function followConnected(was: Sound, is: Sound, loud: boolean): SoundKind | null {
  const has = (sound: Sound, kind: SoundKind) => sound.outputs.some((o) => o.kind === kind);
  const came = is.outputs.find(({ kind }) => isConnected(kind) && !has(was, kind));
  if (came) return came.kind;
  if (!isConnected(was.now) || !has(was, was.now) || has(is, was.now)) return null;
  const back = connectedOf(is) ?? (loud ? "speaker" : "earpiece");
  return has(is, back) ? back : null;
}

/** Whether the screen goes dark at the ear: only where the phone is held to it, with nothing to look at. */
export const nearEar = (call: { running: boolean; camera: boolean; fullScreen: boolean }, now: SoundKind) =>
  call.running && now === "earpiece" && !call.camera && !call.fullScreen;
