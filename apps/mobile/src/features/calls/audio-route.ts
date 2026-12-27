import type { AppleAudioConfiguration } from "@livekit/react-native";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import {
  phoneSound,
  pickSystemOutput,
  type Sound,
  type SoundKind,
  setNearEar,
  watchPhoneSound,
} from "@/lib/call-audio";
import { playSoundsInCall } from "@/lib/sounds";
import { allowFeedbackWhileRecording } from "@/lib/voice-session";
import { followConnected, isConnected, leavesEar, nearEar, offSpeaker } from "./sound-rules";

/** Loaded with the call: the button that reads where the sound is comes with screens the app opens without one. */
const library = () => require("@livekit/react-native") as typeof import("@livekit/react-native");

/** As the phone last said, in a call or since the last one. */
let sound: Sound = { outputs: [{ kind: "earpiece" }, { kind: "speaker" }], now: "speaker" };
/**
 * Once what was connected goes, back to the loudspeaker or the ear: where this call began, or the ear from when the
 * person moved it off the loudspeaker.
 */
let loud = true;
/** The person chose where it sounds: nothing else moves it from the ear. */
let chosen = false;
let atCall = { running: false, camera: false, fullScreen: false };
let sensorOn = false;
let unwatch: (() => void) | null = null;
/** The call's audio session is on: with none there is no ear to be at, and nothing to stop. */
let up = false;
const listeners = new Set<() => void>();
export const watchSound = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const soundNow = () => sound;
/** Where the call's sound can go and where it is: what the phone says, never what was pressed. */
export const useSound = () => useSyncExternalStore(watchSound, soundNow, soundNow);
/** A tablet has nothing to hold to the ear. With headphones on a wire in, Android has no earpiece to name either. */
export const phoneHasEar = () =>
  (phoneSound() ?? sound).outputs.some(({ kind }) => kind === "earpiece" || kind === "headset");

function setSound(next: Sound) {
  sound = next;
  for (const l of listeners) l();
  turnSensor();
}

function turnSensor() {
  const on = up && nearEar(atCall, sound.now);
  if (on === sensorOn) return;
  sensorOn = on;
  setNearEar(on);
}

/** The call as it is now, for the screen that goes dark at the ear. Not `running`: the sensor is off. */
export function noteAtCall(call: typeof atCall) {
  atCall = call;
  turnSensor();
}

function hear(next: Sound) {
  const to = followConnected(sound, next, loud);
  // The ear picked in the iPhone's own list: with something connected, the sound is there for no other reason.
  if (!to && chosen && next.now === "earpiece" && offSpeaker(next) !== "earpiece") loud = false;
  setSound(next);
  if (to && !staysPut(to, next.now)) void route(to).catch(() => undefined);
}

/**
 * Whether nothing has to be asked for the sound to be there. Android, already there: asked, the call library would
 * forget the ear the person chose, and play from the loudspeaker for a moment once the headphones go. An iPhone is set
 * to the ear since something was connected, and on the loudspeaker the person put it: headphones with no microphone are
 * listed only while they play, so there it only looks as if they went.
 */
const staysPut = (to: SoundKind, now: SoundKind) =>
  Platform.OS === "android" ? to === now : to === "earpiece" || (to === "speaker" && now === "speaker");

/** Android says nothing of a new route before version 10: it is read again this long after one is asked for. */
const SETTLE_MS = 500;

async function route(to: SoundKind) {
  const { AudioSession } = library();
  if (Platform.OS === "android") {
    await AudioSession.selectAudioOutput(to);
    if (Number(Platform.Version) < 29) setTimeout(() => unwatch && hear(phoneSound() ?? sound), SETTLE_MS);
    return;
  }
  // The session's option for the loudspeaker gives way to what is connected: over it, it takes the system's override,
  // which can outlast what it was over.
  if (to === "speaker" && sound.outputs.some((o) => isConnected(o.kind)))
    return AudioSession.selectAudioOutput("force_speaker");
  await appleCallAudio(to === "speaker");
  if (to !== "speaker") await AudioSession.selectAudioOutput("default");
}

/** The person picked where it sounds. */
export function chooseSound(to: SoundKind) {
  chosen = true;
  if (to !== "speaker") loud = false;
  return route(to);
}

export const routeToSpeaker = (on: boolean) => chooseSound(on ? "speaker" : offSpeaker(sound));

/** The iPhone's own list of what the sound can go to. */
export function chooseInSystemList() {
  chosen = true;
  pickSystemOutput();
}

/** My camera came on or a screen opened full size: from the ear to the loudspeaker, unless the person chose. */
export async function leaveEar() {
  if (leavesEar(sound, chosen)) await route("speaker");
}

/**
 * The iPhone's session for a call. WebRTC's audio engine never sets one by itself: left in the app's own category
 * (`appAudio`, which can't record), the microphone never opens and nobody hears this person. So it is set now, and kept
 * by the engine each time it starts or changes.
 */
function appleCallAudio(speaker: boolean) {
  const session: AppleAudioConfiguration = {
    audioCategory: "playAndRecord",
    audioCategoryOptions: speaker ? ["allowBluetooth", "defaultToSpeaker"] : ["allowBluetooth"],
    audioMode: "voiceChat",
  };
  const { AudioSession, setupIOSAudioManagement } = library();
  setupIOSAudioManagement(speaker, { recording: session, playout: session });
  return AudioSession.setAppleAudioConfiguration(session);
}

/**
 * The call's audio session: a voice call's mode, what is connected first, then the loudspeaker or the ear. `again`, the
 * same call coming back: where it was, whatever `speaker` says.
 */
export async function startCallAudioSession({
  speaker = true,
  again = false,
}: {
  speaker?: boolean | undefined;
  again?: boolean | undefined;
} = {}) {
  const { AndroidAudioTypePresets, AudioSession } = library();
  const kept = again ? sound.now : null;
  if (!again) {
    loud = speaker;
    chosen = false;
    // Not as it comes back: silent for a while, Android answers for a phone with no call. As it starts, so it does for
    // the phone's own two outputs: the sound is where it is about to be.
    const is = phoneSound() ?? sound;
    const connected = [is.now, ...is.outputs.map((o) => o.kind)].some(isConnected);
    setSound(connected ? is : { ...is, now: speaker ? "speaker" : "earpiece" });
  }
  unwatch ??= watchPhoneSound(hear);
  playSoundsInCall();
  const order: SoundKind[] = [
    "bluetooth",
    "headset",
    ...(loud ? (["speaker", "earpiece"] as const) : (["earpiece", "speaker"] as const)),
  ];
  await AudioSession.configureAudio({
    android: {
      preferredOutputList: kept ? [kept, ...order.filter((kind) => kind !== kept)] : order,
      // The person's music pauses for the call and comes back after it.
      audioTypeOptions: { ...AndroidAudioTypePresets.communication, audioFocusMode: "gainTransient" },
    },
  });
  if (Platform.OS === "ios")
    await appleCallAudio((kept ? kept === "speaker" : loud) && !sound.outputs.some((o) => isConnected(o.kind)));
  // Once a call: an iPhone counts the starts, and would keep the session until as many stops.
  if (!up) await AudioSession.startAudioSession();
  up = true;
  turnSensor();
  allowFeedbackWhileRecording();
}

/** Any end of the call's audio: the screen that goes dark at the ear is let go with it. Nothing to stop: nothing. */
export async function stopCallAudioSession() {
  unwatch?.();
  unwatch = null;
  if (!up) return;
  up = false;
  turnSensor();
  await library().AudioSession.stopAudioSession();
}
