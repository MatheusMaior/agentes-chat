import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VOICE_MAX_MS } from "@agenteschat/client/lib/voice";
import { hidesBody } from "../../src/features/chat/logic";
import {
  handleMiddle,
  handleRoom,
  hasWords,
  levelOf,
  localVoiceMessage,
  mustPrepare,
  nextSpeed,
  peaksOf,
  playedColumns,
  retryDelayMs,
  secondsLeft,
  slideIntent,
  spokenWords,
  uploadVerdict,
  voiceFields,
  WAVE_CELL,
  WAVE_HANDLE,
  WAVE_PITCH,
  waveAt,
} from "../../src/features/voice/logic";
import { joinM4a } from "../../src/features/voice/m4a";
import { m4a } from "../m4a";

const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);

describe("voice gestures and wave", () => {
  test("sliding far enough deletes or locks, and deleting wins", () => {
    expect(slideIntent(-40, -20)).toBeNull();
    expect(slideIntent(-110, 0)).toBe("cancel");
    expect(slideIntent(0, -70)).toBe("lock");
    expect(slideIntent(-120, -90)).toBe("cancel");
  });
  test("levels stay in range, and silence still draws a bar", () => {
    expect(levelOf(0)).toBe(1);
    expect(levelOf(-160)).toBe(0.04);
    expect(levelOf(undefined)).toBe(0.04);
  });
  test("peaks keep the loudest of each stretch", () => {
    const peaks = peaksOf([0.1, 0.9, 0.1, 0.1, 0.2, 0.1], 2);
    expect(peaks).toEqual([0.9, 0.2]);
    expect(peaksOf([], 4)).toEqual([]);
  });
  test("the countdown shows only near the limit", () => {
    expect(secondsLeft(0)).toBeNull();
    expect(secondsLeft(VOICE_MAX_MS - 13_000)).toBe(13);
    expect(secondsLeft(VOICE_MAX_MS + 1000)).toBe(0);
  });
  test("speed goes round", () => {
    expect([nextSpeed(1), nextSpeed(1.5), nextSpeed(2)]).toEqual([1.5, 2, 1]);
  });
  test("a played wave's handle rides on the columns: its middle on the first column's at 0:00, halfway between at 0.5, on the last's at the end", () => {
    // Every room the columns leave over (0 to 5), a width between whole points, and the phones' own.
    for (const width of [180, 181, 182, 183, 184, 185, 233.5, 300]) {
      const { count, start } = playedColumns(width);
      const first = start + WAVE_CELL / 2;
      const last = start + (count - 1) * WAVE_PITCH + WAVE_CELL / 2;
      expect([handleMiddle(0, width), handleMiddle(0.5, width), handleMiddle(1, width)]).toEqual([
        first,
        (first + last) / 2,
        last,
      ]);
      // Whole at both ends, the columns on whole points with no more than a column's room left over.
      expect(first - WAVE_HANDLE / 2).toBeGreaterThanOrEqual(0);
      expect(last + WAVE_HANDLE / 2).toBeLessThanOrEqual(width);
      expect(first - WAVE_HANDLE / 2).toBeLessThan(WAVE_PITCH);
      expect(Number.isInteger(start)).toBe(true);
      // A finger on the handle's middle keeps it there; past the ends it holds there.
      expect(waveAt(first, width)).toBe(0);
      expect(waveAt(handleMiddle(0.5, width), width)).toBeCloseTo(0.5, 9);
      expect([waveAt(0, width), waveAt(width, width), waveAt(last, width)]).toEqual([0, 0.999, 0.999]);
    }
    // The drawing goes through the same numbers: the columns where `playedColumns` puts them, the handle and the
    // played tones at `handleMiddle`.
    const bars = readFileSync(join(import.meta.dir, "../../src/features/voice/VoiceBars.tsx"), "utf8");
    expect(bars).toContain("const spread = tail ? null : playedColumns(width);");
    expect(bars).toContain("handleMiddle(progress.value, width)");
    expect(bars).toContain("const handleX = useDerivedValue(() => at.value - HANDLE / 2);");
  });

  test("the handle stands in place of the whole columns under it, never half of one", () => {
    // Columns 4 wide every 6 from 10 (10, 16, 22, 28, 34…); the handle 8 wide.
    // Centred on a column, as at either end: that column alone.
    expect(handleRoom(8, 10)).toEqual({ left: 10, width: 4 });
    expect(handleRoom(14, 10)).toEqual({ left: 16, width: 4 });
    // Half over two columns: both go. One that ends where it starts, or starts where it ends, stays.
    expect(handleRoom(19, 10)).toEqual({ left: 16, width: 10 });
    expect(handleRoom(20, 10)).toEqual({ left: 22, width: 4 });
  });
});

describe("the recorder on Android", () => {
  test("a recorder a press left prepared is not prepared again (Android refuses it); iOS prepares every take", () => {
    expect(mustPrepare("android", { canRecord: true })).toBe(false);
    expect(mustPrepare("android", { canRecord: false })).toBe(true);
    expect(mustPrepare("ios", { canRecord: true })).toBe(true);
  });
});

describe("voice upload", () => {
  test("a server that took it, can't now, or never will", () => {
    expect(uploadVerdict(202)).toBe("done");
    expect(uploadVerdict(503)).toBe("retry");
    expect(uploadVerdict(422)).toBe("refused");
  });
  test("waits grow and stop growing", () => {
    expect(retryDelayMs(0)).toBeLessThan(retryDelayMs(2));
    expect(retryDelayMs(99)).toBe(30_000);
  });
});

describe("voice messages hold no text", () => {
  const voice = { clipId: "c", durationMs: 1200, peaks: [] };
  test("the normal body is hidden", () => {
    expect(hidesBody({ body: "palavras", meta: { voice } } as never)).toBe(true);
  });
  test("words open only when there are any", () => {
    expect(hasWords({ body: "palavras", meta: { voice } })).toBe(true);
    expect(hasWords({ body: "(sem palavras)", meta: { voice: { ...voice, noWords: true } } })).toBe(false);
    expect(hasWords({ body: "", meta: { voice }, local: "pending" })).toBe(false);
  });
});

describe("a voice note with typed text and files", () => {
  const voice = { clipId: "c", durationMs: 1200, peaks: [] };
  const typed = "Veja a captura, por favor.";
  const sent = { body: `${typed}\n\nOlá Atlas, revise o painel.`, meta: { voice: { ...voice, text: typed } } };

  test("the typed part is the row's text; the player opens only the words said", () => {
    expect(hidesBody(sent as never)).toBe(false);
    expect(spokenWords(sent)).toBe("Olá Atlas, revise o painel.");
    expect(spokenWords({ body: typed, meta: sent.meta })).toBeNull();
    expect(hasWords({ body: typed, meta: sent.meta })).toBe(false);
    // From before typed text could go with a take: all of it is words.
    expect(spokenWords({ body: "palavras", meta: { voice } })).toBe("palavras");
  });

  const item = {
    clientId: "k1",
    orgId: "o",
    channelId: "ch",
    threadId: null,
    replyTo: null,
    authorId: "u1",
    file: "k1.m4a",
    durationMs: 1200,
    peaks: [0.5],
    language: "pt",
    createdAt: "2026-11-15T10:00:00.000Z",
  };
  const files = [
    { id: "a1", version: 1, title: "captura.png" },
    { id: "a2", version: 1, title: "relatorio.pdf" },
  ];

  test("the upload carries the text and the files' ids, and nothing new when there are none", () => {
    const fields = Object.fromEntries(voiceFields({ ...item, text: typed, artifacts: files }));
    expect(fields.text).toBe(typed);
    expect(JSON.parse(fields.attachments ?? "")).toEqual(["a1", "a2"]);
    const plain = Object.fromEntries(voiceFields({ ...item, text: "  " }));
    expect(plain).toEqual({ durationMs: "1200", peaks: "[0.5]", clientId: "k1", language: "pt" });
  });

  test("in a live file's conversation the upload and the bubble carry what was selected in the file", () => {
    const liveRef = {
      artifactId: "f1",
      kind: "spreadsheet" as const,
      title: "Plano",
      selection: { label: "C3 em Custos" },
    };
    const fields = Object.fromEntries(voiceFields({ ...item, liveRef }));
    // Only what the server checks: it writes the file's kind and title itself.
    expect(JSON.parse(fields.liveRef ?? "")).toEqual({ artifactId: "f1", selection: { label: "C3 em Custos" } });
    expect(localVoiceMessage({ ...item, liveRef }).meta?.liveRef).toEqual(liveRef);
  });

  test("the bubble until the server answers shows the typed text, the take and the files", () => {
    const local = localVoiceMessage({ ...item, text: typed, artifacts: files });
    expect(local.body).toBe(typed);
    expect(local.meta?.voice).toMatchObject({ clipId: "local:k1", text: typed });
    expect(local.meta?.artifacts).toEqual(files);
    expect(hidesBody(local)).toBe(false);
    expect(localVoiceMessage(item).body).toBe("");
    expect(localVoiceMessage(item).meta?.artifacts).toBeUndefined();
  });

  test("a refused take shows as failed, with why", () => {
    expect(localVoiceMessage({ ...item, refused: true }).local).toBe("failed");
    const failure = { status: 429, code: "voice_limit", message: "Too many voice messages" };
    expect(localVoiceMessage({ ...item, failure }).sendFailure).toEqual(failure);
  });
});

describe("joinM4a", () => {
  test("keeps every sample, in order, and adds the durations", () => {
    const out = joinM4a(m4a([3, 4], 0xaa), m4a([5], 0xbb));
    const s = text(out);
    expect(s).not.toContain("edts");
    const mdat = s.indexOf("mdat") + 4;
    expect([...out.subarray(mdat)]).toEqual([...new Array(7).fill(0xaa), ...new Array(5).fill(0xbb)]);
    const d = new DataView(out.buffer);
    const stsz = s.indexOf("stsz") + 4;
    expect(d.getUint32(stsz + 8)).toBe(3);
    const stco = s.indexOf("stco") + 4;
    expect(d.getUint32(stco + 8)).toBe(mdat);
    const mdhd = s.indexOf("mdhd") + 4;
    expect(d.getUint32(mdhd + 16)).toBe(3072);
  });
  test("refuses what it can't read", () => {
    expect(() => joinM4a(new Uint8Array(12), m4a([1], 1))).toThrow();
  });
});
