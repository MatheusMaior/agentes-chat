import { expect, test } from "bun:test";
import {
  followConnected,
  isConnected,
  leavesEar,
  nearEar,
  offSpeaker,
  startsOnSpeaker,
} from "../../src/features/calls/sound-rules";
import type { Sound, SoundKind } from "../../src/lib/call-audio";

const at = (now: SoundKind, ...kinds: SoundKind[]): Sound => ({ now, outputs: kinds.map((kind) => ({ kind })) });
const OWN = ["earpiece", "speaker"] as const;

test("where a call starts, with nothing connected", () => {
  const starts = (from: "ring" | "direct" | "channel", tablet = false) => startsOnSpeaker({ from, tablet });
  expect([starts("ring"), starts("direct"), starts("channel")]).toEqual([false, false, true]);
  expect([starts("ring", true), starts("direct", true)]).toEqual([true, true]);
});

test("the loudspeaker off goes to what is connected, and only without it to the ear", () => {
  expect(offSpeaker(at("speaker", ...OWN))).toBe("earpiece");
  expect(offSpeaker(at("speaker", "speaker", "headset"))).toBe("headset");
  expect(offSpeaker(at("speaker", ...OWN, "bluetooth"))).toBe("bluetooth");
});

test("my camera or a full-size screen takes the sound from the ear alone, and never over the person's own choice", () => {
  expect(leavesEar(at("earpiece", ...OWN), false)).toBe(true);
  expect(leavesEar(at("earpiece", ...OWN), true)).toBe(false);
  expect(leavesEar(at("bluetooth", ...OWN, "bluetooth"), false)).toBe(false);
});

test("the sound follows what is connected, and goes back to where the call began", () => {
  const earbuds = at("bluetooth", ...OWN, "bluetooth");
  const wire = at("headset", "speaker", "headset");
  // Connected late, over the loudspeaker chosen before it too.
  expect(followConnected(at("earpiece", ...OWN), at("earpiece", ...OWN, "bluetooth"), false)).toBe("bluetooth");
  expect(followConnected(at("speaker", ...OWN), at("speaker", "speaker", "headset"), false)).toBe("headset");
  // Gone: the ear for a call that began there, never the loudspeaker.
  expect(followConnected(wire, at("speaker", ...OWN), false)).toBe("earpiece");
  expect(followConnected(wire, at("earpiece", ...OWN), true)).toBe("speaker");
  expect(followConnected(earbuds, at("speaker", "speaker"), false)).toBeNull();
  // One of two gone: the other.
  expect(
    followConnected(at("headset", "speaker", "headset", "bluetooth"), at("speaker", ...OWN, "bluetooth"), true),
  ).toBe("bluetooth");
  // Connected and not in use, it takes nothing with it.
  expect(followConnected(at("speaker", ...OWN, "bluetooth"), at("speaker", ...OWN), false)).toBeNull();
  // Moved by the person, nothing connected or gone.
  expect(followConnected(earbuds, at("earpiece", ...OWN, "bluetooth"), true)).toBeNull();
  // On something the phone lists nowhere (a USB sound card): left there.
  expect(followConnected(at("headset", ...OWN), at("headset", ...OWN), true)).toBeNull();
});

test("the screen goes dark only at the ear, in a call with nothing to look at", () => {
  const call = { running: true, camera: false, fullScreen: false };
  expect(nearEar(call, "earpiece")).toBe(true);
  for (const now of ["speaker", "headset", "bluetooth"] as const) expect(nearEar(call, now)).toBe(false);
  expect(nearEar({ ...call, camera: true }, "earpiece")).toBe(false);
  expect(nearEar({ ...call, fullScreen: true }, "earpiece")).toBe(false);
  expect(nearEar({ ...call, running: false }, "earpiece")).toBe(false);
});

test("what is connected is not the phone's own", () => {
  expect((["earpiece", "speaker", "headset", "bluetooth"] as const).filter(isConnected)).toEqual([
    "headset",
    "bluetooth",
  ]);
});
