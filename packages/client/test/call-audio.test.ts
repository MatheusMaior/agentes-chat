import { expect, test } from "bun:test";
import {
  CALL_AUDIO_DEFAULT,
  callAudioOf,
  callQualityOf,
  heardVolume,
  micLive,
  rttOfStats,
  withDeafenPressed,
  withMicPressed,
} from "../src/lib/call-audio";

test("a kept choice reads back, anything unreadable is the defaults", () => {
  const kept = { mic: false, deafened: true, input: "mic-2", output: "spk-1" };
  expect(callAudioOf(JSON.stringify(kept))).toEqual(kept);
  expect(callAudioOf(null)).toEqual(CALL_AUDIO_DEFAULT);
  expect(callAudioOf("{not json")).toEqual(CALL_AUDIO_DEFAULT);
  expect(callAudioOf(JSON.stringify({ input: "", output: 3 }))).toEqual(CALL_AUDIO_DEFAULT);
});

test("deafening turns the microphone off and back as it was; the microphone pressed while deafened brings the sound back", () => {
  const on = CALL_AUDIO_DEFAULT;
  const deaf = withDeafenPressed(on);
  expect(micLive(deaf)).toBe(false);
  expect(micLive(withDeafenPressed(deaf))).toBe(true);
  const mutedThenDeaf = withDeafenPressed(withMicPressed(on));
  expect(micLive(withDeafenPressed(mutedThenDeaf))).toBe(false);
  const talking = withMicPressed(mutedThenDeaf);
  expect(talking.deafened).toBe(false);
  expect(micLive(talking)).toBe(true);
});

test("deafened, every voice is silent; otherwise only those turned down here", () => {
  expect(heardVolume("a:ada", { deafened: true, silenced: [] })).toBe(0);
  expect(heardVolume("a:ada", { deafened: false, silenced: ["a:ada"] })).toBe(0);
  expect(heardVolume("u:maya", { deafened: false, silenced: ["a:ada"] })).toBe(1);
});

test("the connection reads good, slow or poor from its round trip, nothing before one is measured", () => {
  expect(callQualityOf(null)).toBeNull();
  expect(callQualityOf(40)).toBe("good");
  expect(callQualityOf(200)).toBe("fair");
  expect(callQualityOf(450)).toBe("poor");
});

test("the round trip comes from the selected pair, else a working one", () => {
  const pair = (id: string, rtt: number, extra = {}) => ({
    type: "candidate-pair",
    id,
    currentRoundTripTime: rtt,
    ...extra,
  });
  expect(rttOfStats([{ type: "transport", selectedCandidatePairId: "b" }, pair("a", 0.5), pair("b", 0.042)])).toBe(42);
  expect(rttOfStats([pair("a", 0.08, { state: "succeeded", nominated: true })])).toBe(80);
  expect(rttOfStats([pair("a", 0.08, { state: "in-progress" })])).toBeNull();
});
