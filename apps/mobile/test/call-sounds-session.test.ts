import { expect, mock, test } from "bun:test";

const kept = new Map<string, string>();
mock.module("expo-secure-store", () => ({
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  getItemAsync: async (key: string) => kept.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void kept.set(key, value),
  deleteItemAsync: async (key: string) => void kept.delete(key),
}));
mock.module("expo-constants", () => ({ default: {} }));
mock.module("../src/lib/voice-session", () => ({
  allowFeedbackWhileRecording: () => undefined,
  playSystemSound: () => false,
  systemSounds: false,
}));
// Every export the app takes from it: bun's module mocks are shared by the test files a worker runs.
mock.module("expo-file-system", () => {
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = parts.map(String).join("/");
    }
    exists = true;
    create() {}
  }
  class File {
    uri: string;
    exists = true;
    constructor(...parts: unknown[]) {
      this.uri = parts.map(String).join("/");
    }
    write() {}
  }
  return { Directory, File, Paths: { cache: "cache", document: "docs" } };
});
// Each player the app makes, with whether it keeps the audio session once its sound ends.
const made: { uri: string; keeps: boolean }[] = [];
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  getRecordingPermissionsAsync: async () => ({ granted: true }),
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: (source: { uri: string }, options?: { keepAudioSessionActive?: boolean }) => {
    made.push({ uri: source.uri, keeps: options?.keepAudioSessionActive === true });
    return { volume: 1, currentTime: 0, play: () => undefined, seekTo: async () => undefined };
  },
}));

/** What went out as the call's own, on Android. */
const asCall: { uri: string; volume: number }[] = [];
let android = false;
mock.module("../src/lib/call-audio", () => ({
  phoneSound: () => null,
  watchPhoneSound: () => () => undefined,
  setNearEar: () => undefined,
  playInCall: (uri: string, volume: number) => {
    if (android) asCall.push({ uri, volume });
    return android;
  },
  pickSystemOutput: () => undefined,
}));

const { playSoundsInCall, setSoundVolume } = await import("../src/lib/sounds");
const { callAudio, endCallAudio } = await import("../src/lib/audio-mode");
const { playSound } = await import("@agenteschat/client/lib/sounds");

test("in a call the app's sounds keep the audio session: a sound ending never stops the call's audio", async () => {
  setSoundVolume("normal");
  await Bun.sleep(10);
  expect(made.map((m) => m.keeps)).toEqual([false]);
  callAudio(() => undefined);
  await Bun.sleep(200);
  setSoundVolume("normal");
  expect(made.map((m) => m.keeps)).toEqual([false, true]);
  await endCallAudio();
  await Bun.sleep(200);
  setSoundVolume("normal");
  // After the call the app's own player again, not a new one.
  expect(made.map((m) => m.keeps)).toEqual([false, true]);
});

test("on Android a call's sounds are part of the call, with none of the app's screens up, and no other's", async () => {
  android = true;
  const before = made.length;
  // Answered over the lock screen: nothing of the app set its player up.
  playSound("mute");
  expect(asCall).toEqual([]);
  callAudio(() => undefined);
  playSoundsInCall();
  playSound("mute");
  await Bun.sleep(10);
  expect(asCall.map((s) => s.uri)).toEqual([expect.stringContaining("-mute.wav")]);
  expect(asCall[0]?.volume).toBeGreaterThan(0);
  expect(made.length).toBe(before);
  await endCallAudio();
  playSound("unmute");
  expect(asCall).toHaveLength(1);
  android = false;
});
