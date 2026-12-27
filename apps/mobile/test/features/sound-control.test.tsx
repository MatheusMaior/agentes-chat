import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act } from "react";
import type { Sound, SoundKind } from "../../src/lib/call-audio";
import { controls, press, pressable, show, until, words } from "../render";

let phone: Sound = { outputs: [], now: "speaker" };
let hear: (sound: Sound) => void = () => undefined;
mock.module("../../src/lib/call-audio", () => ({
  phoneSound: () => phone,
  watchPhoneSound: (to: typeof hear) => {
    hear = to;
    return () => undefined;
  },
  watchOtherCall: () => () => undefined,
  setNearEar: () => undefined,
  playInCall: () => false,
  pickSystemOutput: () => undefined,
}));
const asked: string[] = [];
const session = {
  configureAudio: async () => undefined,
  setAppleAudioConfiguration: async () => undefined,
  startAudioSession: async () => undefined,
  stopAudioSession: async () => undefined,
  selectAudioOutput: async (to: string) => void asked.push(to),
};
mock.module(require.resolve("@livekit/react-native"), () => ({
  AndroidAudioTypePresets: { communication: {} },
  setupIOSAudioManagement: () => undefined,
  AudioSession: session,
}));
const { Platform } = await import("react-native");
const os = Platform.OS;
const { startCallAudioSession, stopCallAudioSession } = await import("../../src/features/calls/audio-route");
const { SoundControl } = await import("../../src/features/calls/SoundControl");
const { RoundControl } = await import("../../src/features/calls/parts");

const at = (now: SoundKind, ...outputs: Sound["outputs"]): Sound => ({ now, outputs });
const EAR = { kind: "earpiece" } as const;
const LOUD = { kind: "speaker" } as const;
const BUDS = { kind: "bluetooth", name: "Ada's earbuds" } as const;

beforeEach(() => {
  Platform.OS = "android";
  asked.length = 0;
});
afterEach(async () => {
  await stopCallAudioSession();
  Platform.OS = os;
});
const inCall = async (sound: Sound) => {
  phone = sound;
  await startCallAudioSession({ speaker: false });
  await show(<SoundControl />);
};
const isOn = (name: string) => pressable(name)?.getAttribute("aria-checked");

test("while the call connects it is off, wherever the phone last said the sound was", async () => {
  await inCall(at("speaker", EAR, LOUD));
  await show(<SoundControl disabled />);
  expect(document.querySelector("[role=switch]")?.getAttribute("aria-checked")).toBe("false");
});

test("with nothing connected it is the loudspeaker's switch, on once the sound is there", async () => {
  await inCall(at("earpiece", EAR, LOUD));
  expect(isOn("Speaker")).toBe("false");
  await press("Speaker");
  expect(asked).toEqual(["speaker"]);
  expect(isOn("Speaker")).toBe("false");
  act(() => hear(at("speaker", EAR, LOUD)));
  expect(isOn("Speaker")).toBe("true");
  await press("Speaker");
  expect(asked).toEqual(["speaker", "earpiece"]);
});

test("with earbuds connected it says so by their name, and lists where else the sound can go", async () => {
  // Android names them in no order.
  await inCall(at("bluetooth", BUDS, LOUD, EAR));
  expect(controls()).toEqual(["Ada's earbuds"]);
  await press("Ada's earbuds");
  await until(() => expect(words()).toContain("Output device"));
  expect(controls()).toEqual(["Phone", "Speaker", "Ada's earbuds"]);
  await press("Phone");
  expect(asked).toEqual(["earpiece"]);
});

test("a tablet, where the loudspeaker is all there is, has nothing to press", async () => {
  await inCall(at("speaker", LOUD));
  expect(controls()).toEqual([]);
});

test("a control that is on or off is a switch under one name, and one that only does something a button", async () => {
  await show(
    <>
      <RoundControl icon="micOff" label="Microphone" checked={false} on onPress={() => undefined} />
      <RoundControl icon="callEnd" label="Leave" danger onPress={() => undefined} />
    </>,
  );
  const microphone = pressable("Microphone");
  expect([microphone?.getAttribute("role"), microphone?.getAttribute("aria-checked")]).toEqual(["switch", "false"]);
  expect(pressable("Leave")?.getAttribute("role")).toBe("button");
});
