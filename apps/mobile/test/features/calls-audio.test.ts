import { beforeEach, expect, mock, test } from "bun:test";
import type { Sound, SoundKind } from "../../src/lib/call-audio";

const platform = { OS: "ios", Version: 35 };
mock.module("react-native", () => ({ Platform: platform }));
const calls: unknown[][] = [];
/** The phone, as modules/call-audio says it. */
let phone: Sound;
let heard: ((sound: Sound) => void) | null = null;
const sensor: boolean[] = [];
mock.module("../../src/lib/call-audio", () => ({
  phoneSound: () => phone,
  watchPhoneSound: (hear: typeof heard) => {
    heard = hear;
    return () => {
      heard = null;
    };
  },
  setNearEar: (on: boolean) => void sensor.push(on),
  playInCall: () => false,
  pickSystemOutput: () => void calls.push(["list"]),
}));
mock.module("../../src/lib/sounds", () => ({ playSoundsInCall: () => void calls.push(["sounds"]) }));
mock.module("../../src/lib/voice-session", () => ({
  allowFeedbackWhileRecording: () => void calls.push(["taps"]),
  playSystemSound: () => false,
  systemSounds: false,
}));
const configured: { preferredOutputList: SoundKind[]; audioTypeOptions: unknown }[] = [];
// Required as the call starts, not imported: that is another file of the package.
mock.module(require.resolve("@livekit/react-native"), () => ({
  AndroidAudioTypePresets: { communication: { audioMode: "inCommunication", audioFocusMode: "gain" } },
  setupIOSAudioManagement: (_speaker: boolean, policy: unknown) => void calls.push(["engine", policy]),
  AudioSession: {
    configureAudio: async (c: { android: (typeof configured)[number] }) => void configured.push(c.android),
    setAppleAudioConfiguration: async (c: unknown) => void calls.push(["session", c]),
    startAudioSession: async () => void calls.push(["start"]),
    stopAudioSession: async () => void calls.push(["stop"]),
    selectAudioOutput: async (to: string) => void calls.push(["output", to]),
  },
}));
const {
  chooseInSystemList,
  chooseSound,
  leaveEar,
  noteAtCall,
  routeToSpeaker,
  soundNow,
  startCallAudioSession,
  stopCallAudioSession,
} = await import("../../src/features/calls/audio-route");

const session = (audioCategoryOptions: string[]) => ({
  audioCategory: "playAndRecord",
  audioCategoryOptions,
  audioMode: "voiceChat",
});
const EAR = session(["allowBluetooth"]);
const LOUD = session(["allowBluetooth", "defaultToSpeaker"]);
const at = (now: SoundKind, ...kinds: SoundKind[]): Sound => ({ now, outputs: kinds.map((kind) => ({ kind })) });
/** The phone says so, and whatever that sets off has run. */
const says = async (sound: Sound) => {
  phone = sound;
  heard?.(sound);
  await Bun.sleep(0);
};
const outputs = () => calls.filter(([what]) => what === "output").map(([, to]) => to);
const inCall = { running: true, camera: false, fullScreen: false };

beforeEach(async () => {
  await stopCallAudioSession();
  noteAtCall({ ...inCall, running: false });
  for (const list of [calls, configured, sensor]) list.length = 0;
  platform.OS = "ios";
  phone = at("speaker", "earpiece", "speaker");
});

test("on an iPhone a call can record before its session starts, and the audio engine keeps it so", async () => {
  await startCallAudioSession();
  expect(calls).toEqual([
    ["sounds"],
    ["engine", { recording: LOUD, playout: LOUD }],
    ["session", LOUD],
    ["start"],
    // Taps felt while the microphone is open: asked for once the session runs, again with each one.
    ["taps"],
  ]);
});

test("off the loudspeaker, the engine starting again doesn't bring it back", async () => {
  await routeToSpeaker(false);
  expect(calls).toEqual([
    ["engine", { recording: EAR, playout: EAR }],
    ["session", EAR],
    // An override left from earbuds that went away would hold the loudspeaker.
    ["output", "default"],
  ]);
});

test("an iPhone's loudspeaker chosen over earbuds goes off once they are gone too", async () => {
  phone = at("bluetooth", "earpiece", "speaker", "bluetooth");
  await startCallAudioSession();
  await chooseSound("speaker");
  await says(at("speaker", "earpiece", "speaker", "bluetooth"));
  await says(at("speaker", "earpiece", "speaker"));
  calls.length = 0;
  await routeToSpeaker(false);
  expect(calls.slice(1)).toEqual([
    ["session", EAR],
    ["output", "default"],
  ]);
});

test("an iPhone's headphones with no microphone leave the list with the sound: the loudspeaker picked over them stays", async () => {
  phone = at("headset", "earpiece", "speaker", "headset");
  await startCallAudioSession({ speaker: false });
  chooseInSystemList();
  calls.length = 0;
  await says(at("speaker", "earpiece", "speaker"));
  expect(calls).toEqual([]);
});

test("an iPhone with something connected starts there: the loudspeaker is never asked for over it", async () => {
  phone = at("bluetooth", "earpiece", "speaker", "bluetooth");
  await startCallAudioSession();
  expect(calls).toContainEqual(["session", EAR]);
  calls.length = 0;
  // Chosen all the same, it goes over the headset; off again, back to it.
  await chooseSound("speaker");
  expect(calls).toEqual([["output", "force_speaker"]]);
  await routeToSpeaker(false);
  expect(outputs()).toEqual(["force_speaker", "default"]);
});

test("Android routes the sound by its output and keeps the iPhone's session out of it", async () => {
  platform.OS = "android";
  await startCallAudioSession();
  await routeToSpeaker(false);
  expect(calls).toEqual([["sounds"], ["start"], ["taps"], ["output", "earpiece"]]);
  expect(configured).toEqual([
    {
      preferredOutputList: ["bluetooth", "headset", "speaker", "earpiece"],
      // For the call alone: the person's music comes back after it.
      audioTypeOptions: { audioMode: "inCommunication", audioFocusMode: "gainTransient" },
    },
  ]);
});

test("a call that starts at the ear prefers it to the loudspeaker, and what is connected to both", async () => {
  platform.OS = "android";
  await startCallAudioSession({ speaker: false });
  expect(configured[0]?.preferredOutputList).toEqual(["bluetooth", "headset", "earpiece", "speaker"]);
});

test("a call sounds where it starts from its first moment, though Android says the ear while there is no call", async () => {
  platform.OS = "android";
  noteAtCall(inCall);
  phone = at("earpiece", "earpiece", "speaker");
  await startCallAudioSession();
  expect(soundNow().now).toBe("speaker");
  expect(sensor).toEqual([]);
  await stopCallAudioSession();
  // On something connected, as the phone says.
  phone = at("bluetooth", "earpiece", "speaker", "bluetooth");
  await startCallAudioSession();
  expect(soundNow().now).toBe("bluetooth");
});

test("with headphones in, the loudspeaker off goes to them: Android has no earpiece to give then", async () => {
  platform.OS = "android";
  phone = at("speaker", "speaker", "headset");
  await startCallAudioSession();
  await routeToSpeaker(false);
  expect(outputs()).toEqual(["headset"]);
});

test("the loudspeaker on and off again goes back to a device Android can't name as an output (hearing aids)", async () => {
  platform.OS = "android";
  phone = at("headset", "earpiece", "speaker");
  await startCallAudioSession({ speaker: false });
  await routeToSpeaker(true);
  await says(at("speaker", "earpiece", "speaker"));
  await routeToSpeaker(false);
  await says(at("headset", "earpiece", "speaker"));
  // Asked for the ear, the call library only turns the loudspeaker off, and Android plays from the device again.
  expect(outputs()).toEqual(["speaker", "earpiece"]);
});

test("where the sound is comes from the phone, never from the press", async () => {
  platform.OS = "android";
  phone = at("earpiece", "earpiece", "speaker");
  await startCallAudioSession({ speaker: false });
  await routeToSpeaker(true);
  expect(soundNow().now).toBe("earpiece");
  await says(at("speaker", "earpiece", "speaker"));
  expect(soundNow().now).toBe("speaker");
});

test("headphones in, earbuds late, headphones out: the sound goes with them and comes back to the ear", async () => {
  platform.OS = "android";
  phone = at("earpiece", "earpiece", "speaker");
  await startCallAudioSession({ speaker: false });
  await says(at("speaker", "speaker", "headset"));
  await says(at("headset", "speaker", "headset"));
  await says(at("speaker", "earpiece", "speaker"));
  await says(at("earpiece", "earpiece", "speaker"));
  await says(at("earpiece", "earpiece", "speaker", "bluetooth"));
  expect(outputs()).toEqual(["headset", "earpiece", "bluetooth"]);
});

test("once turned off, the loudspeaker never comes back by itself: headphones out, the sound is at the ear", async () => {
  for (const [os, kind] of [
    ["android", "headset"],
    ["android", "bluetooth"],
    ["ios", "headset"],
  ] as const) {
    platform.OS = os;
    phone = at("speaker", "earpiece", "speaker");
    await startCallAudioSession();
    await routeToSpeaker(false);
    await says(at("earpiece", "earpiece", "speaker"));
    await says(at("earpiece", "earpiece", "speaker", kind));
    await says(at(kind, "earpiece", "speaker", kind));
    calls.length = 0;
    await says(at(os === "ios" ? "earpiece" : "speaker", "earpiece", "speaker"));
    expect(calls).toEqual(os === "ios" ? [] : [["output", "earpiece"]]);
    await stopCallAudioSession();
  }
});

test("the ear picked in the iPhone's own list is remembered as much", async () => {
  phone = at("bluetooth", "earpiece", "speaker", "bluetooth");
  await startCallAudioSession();
  chooseInSystemList();
  await says(at("earpiece", "earpiece", "speaker", "bluetooth"));
  await says(at("bluetooth", "earpiece", "speaker", "bluetooth"));
  calls.length = 0;
  await says(at("earpiece", "earpiece", "speaker"));
  expect(calls).toEqual([]);
});

test("Android already on the headphones is not asked for them: its own choice of the ear holds as they go", async () => {
  platform.OS = "android";
  await startCallAudioSession();
  await routeToSpeaker(false);
  await says(at("earpiece", "earpiece", "speaker"));
  await says(at("headset", "speaker", "headset"));
  await says(at("earpiece", "earpiece", "speaker"));
  expect(outputs()).toEqual(["earpiece"]);
});

test("a call that comes back stays where it was: at the ear, no loudspeaker in between", async () => {
  platform.OS = "android";
  phone = at("speaker", "earpiece", "speaker");
  await startCallAudioSession({ speaker: true });
  await chooseSound("earpiece");
  await says(at("earpiece", "earpiece", "speaker"));
  calls.length = 0;
  // Silent while it reconnects, Android answers for a phone with no call.
  phone = at("speaker", "earpiece", "speaker");
  await startCallAudioSession({ speaker: true, again: true });
  expect(soundNow().now).toBe("earpiece");
  expect(configured.at(-1)?.preferredOutputList).toEqual(["earpiece", "bluetooth", "headset", "speaker"]);
  expect(outputs()).toEqual([]);
  // The session never stopped: started again, an iPhone would count two and keep it after the call.
  expect(calls).not.toContainEqual(["start"]);
  // Still the person's choice.
  await leaveEar();
  expect(outputs()).toEqual([]);
});

test("the camera on takes a call from the ear, unless the person chose where it sounds", async () => {
  platform.OS = "android";
  phone = at("earpiece", "earpiece", "speaker");
  await startCallAudioSession({ speaker: false });
  await leaveEar();
  expect(outputs()).toEqual(["speaker"]);
  await startCallAudioSession({ speaker: false });
  chooseInSystemList();
  await leaveEar();
  expect(outputs()).toEqual(["speaker"]);
});

test("the proximity sensor is on only at the ear, and off with any end of the call", async () => {
  platform.OS = "android";
  phone = at("earpiece", "earpiece", "speaker");
  await startCallAudioSession({ speaker: false });
  noteAtCall(inCall);
  noteAtCall({ ...inCall });
  expect(sensor).toEqual([true]);
  await says(at("speaker", "earpiece", "speaker"));
  await says(at("earpiece", "earpiece", "speaker"));
  noteAtCall({ ...inCall, camera: true });
  noteAtCall(inCall);
  noteAtCall({ ...inCall, running: false });
  expect(sensor).toEqual([true, false, true, false, true, false]);
  noteAtCall(inCall);
  await stopCallAudioSession();
  expect(sensor.at(-1)).toBe(false);
  // The call goes on without its sound (it couldn't reconnect): nothing to hold to the ear until it is back.
  sensor.length = 0;
  noteAtCall(inCall);
  expect(sensor).toEqual([]);
  await startCallAudioSession({ again: true });
  expect(sensor).toEqual([true]);
});
