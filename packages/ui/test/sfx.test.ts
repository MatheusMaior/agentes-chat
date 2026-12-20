import { describe, expect, test } from "bun:test";
import { renderSound, SAMPLE_RATE, SOUND_STYLES, SOUNDS, wavBytes, withLeadIn } from "../src/sfx/synth";

describe("synthesized sounds", () => {
  for (const style of SOUND_STYLES)
    test(`${style}: every sound is short, finite, below full scale, and silent at both ends`, () => {
      for (const name of SOUNDS) {
        const x = renderSound(style, name);
        const seconds = x.length / SAMPLE_RATE;
        expect(seconds).toBeGreaterThan(0.03);
        expect(seconds).toBeLessThan(1.6);
        let peak = 0;
        for (const v of x) {
          expect(Number.isFinite(v)).toBe(true);
          peak = Math.max(peak, Math.abs(v));
        }
        expect(peak).toBeGreaterThan(0.3);
        expect(peak).toBeLessThan(0.9);
        expect(Math.abs(x[0] as number)).toBeLessThan(1e-3);
        expect(Math.abs(x[x.length - 1] as number)).toBeLessThan(1e-3);
      }
    });

  test("the same sound renders the same samples every time (every device hears the same)", () => {
    expect(renderSound("tactile", "attention")).toEqual(renderSound("tactile", "attention"));
  });

  test("the styles sound different", () => {
    const a = renderSound("tactile", "reply");
    const b = renderSound("sky", "reply");
    expect(a.length === b.length && a.every((v, i) => v === b[i])).toBe(false);
  });

  test("an agent coming or going never sounds like a person doing it", () => {
    for (const style of SOUND_STYLES) {
      expect(renderSound(style, "agentJoin")).not.toEqual(renderSound(style, "personJoin"));
      expect(renderSound(style, "agentLeave")).not.toEqual(renderSound(style, "personLeave"));
    }
  });

  test("a recording starting never sounds like the call starting, and stopping is its own sound", () => {
    for (const style of SOUND_STYLES) {
      expect(renderSound(style, "recordingStart")).not.toEqual(renderSound(style, "callStart"));
      expect(renderSound(style, "recordingStart")).not.toEqual(renderSound(style, "recordingStop"));
    }
  });

  test("a dropped call never sounds like one ending, and coming back never like one starting", () => {
    for (const style of SOUND_STYLES) {
      expect(renderSound(style, "callDown")).not.toEqual(renderSound(style, "callEnd"));
      expect(renderSound(style, "reconnected")).not.toEqual(renderSound(style, "callStart"));
      expect(renderSound(style, "reconnecting")).not.toEqual(renderSound(style, "ringBack"));
    }
  });

  test("a raised hand has its own sound, unlike anyone coming, a mention or a call starting", () => {
    for (const style of SOUND_STYLES)
      for (const other of ["personJoin", "agentJoin", "mention", "callStart", "reconnected"] as const)
        expect(renderSound(style, "handRaise")).not.toEqual(renderSound(style, other));
  });

  test("a WAV: 16-bit mono PCM at the sample rate, the samples after a 44-byte header", () => {
    const samples = new Float32Array([0, 0.5, -1, 1]);
    const bytes = wavBytes(samples);
    const view = new DataView(bytes.buffer);
    const ascii = (at: number) => String.fromCharCode(...bytes.slice(at, at + 4));
    expect([ascii(0), ascii(8), ascii(12), ascii(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(SAMPLE_RATE);
    expect(view.getUint32(40, true)).toBe(8);
    expect(bytes.length).toBe(52);
    expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 16384, -32767, 32767]);
  });

  test("a lead-in: silence first, then the sound whole", () => {
    const sound = renderSound("tactile", "approved");
    const led = withLeadIn(sound, 0.04);
    const lead = Math.round(0.04 * SAMPLE_RATE);
    expect(led.length).toBe(lead + sound.length);
    expect(led.subarray(0, lead).every((v) => v === 0)).toBe(true);
    expect(led.subarray(lead)).toEqual(sound);
  });
});
