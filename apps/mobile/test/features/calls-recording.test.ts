import { describe, expect, test } from "bun:test";
import {
  callRecordingOf,
  callRecordingUpdateOf,
  isCapturing,
  liveOfView,
  liveRecordingOf,
  type RecordingEvent,
  recordingEventOf,
  recordingNotice,
} from "../../src/features/calls/recording";

const view = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  callId: "c1",
  state: "recording",
  startedBy: "u-ana",
  startedAt: "2026-12-16T10:00:00.000Z",
  stoppedAt: null,
  ...over,
});

const event = (over: Record<string, unknown> = {}) => ({
  type: "call.recording",
  callId: "c1",
  channelId: "ch1",
  change: "started",
  by: { kind: "person", id: "u-ana" },
  reason: null,
  recording: view(),
  ...over,
});

describe("liveRecordingOf", () => {
  test("reads a running recording off the call, and none from a server without recording", () => {
    expect(liveRecordingOf({ recording: { id: "r1", startedAt: null, state: "starting" } })).toEqual({
      id: "r1",
      startedAt: null,
      state: "starting",
    });
    expect(liveRecordingOf({ recording: null })).toBeNull();
    expect(liveRecordingOf({})).toBeNull();
    expect(liveRecordingOf(undefined)).toBeNull();
    expect(liveRecordingOf({ recording: { id: "r1", state: "ready" } })).toBeNull();
  });

  test("the mark shows only once capture began", () => {
    expect(isCapturing({ id: "r1", startedAt: null, state: "starting" })).toBe(false);
    expect(isCapturing({ id: "r1", startedAt: null, state: "recording" })).toBe(false);
    expect(isCapturing({ id: "r1", startedAt: "2026-12-16T10:00:00Z", state: "recording" })).toBe(true);
    expect(isCapturing(null)).toBe(false);
  });

  test("a stopped recording leaves the call", () => {
    const parsed = recordingEventOf(event({ change: "stopped", recording: view({ state: "processing" }) }));
    expect(parsed && liveOfView(parsed.recording)).toBeNull();
  });
});

describe("recordingEventOf", () => {
  test("reads the event and ignores anything else", () => {
    expect(recordingEventOf(event())?.by).toEqual({ kind: "person", id: "u-ana" });
    expect(recordingEventOf(event({ by: null, reason: "call_ended" }))?.reason).toBe("call_ended");
    expect(recordingEventOf({ type: "call.ringing", callId: "c1" })).toBeNull();
    expect(recordingEventOf(event({ recording: { id: "r1" } }))).toBeNull();
    expect(recordingEventOf(event({ change: "paused" }))).toBeNull();
    expect(recordingEventOf(null)).toBeNull();
  });
});

describe("recordingNotice", () => {
  const of = (over: Record<string, unknown>) => recordingEventOf(event(over)) as RecordingEvent;

  test("the starter reads 'You', everyone else the name, all with the start sound", () => {
    expect(recordingNotice(of({}), "u-ana")).toEqual({
      key: "youStarted",
      named: false,
      sound: "recordingStart",
      failed: false,
    });
    expect(recordingNotice(of({}), "u-bo")).toMatchObject({ key: "started", named: true, sound: "recordingStart" });
  });

  test("a stop says who, or why when nobody pressed it", () => {
    expect(recordingNotice(of({ change: "stopped", reason: "person" }), "u-ana").key).toBe("youStopped");
    expect(recordingNotice(of({ change: "stopped", reason: "person" }), "u-bo").key).toBe("stopped");
    // An agent a person asked aloud started or stopped it: named, even to the person who asked.
    const agent = { by: { kind: "agent", id: "u-ana" } };
    expect(recordingNotice(of(agent), "u-ana")).toMatchObject({ key: "started", named: true });
    expect(recordingNotice(of({ ...agent, change: "stopped", reason: "person" }), "u-ana").key).toBe("stopped");
    expect(recordingNotice(of({ change: "stopped", by: null, reason: "call_ended" }), "u-bo").key).toBe("callEnded");
    expect(recordingNotice(of({ change: "stopped", by: null, reason: "max_length" }), "u-bo").key).toBe("limit");
    expect(recordingNotice(of({ change: "stopped", by: null, reason: "recorder" }), "u-bo")).toMatchObject({
      key: "recorder",
      failed: false,
    });
    expect(recordingNotice(of({ change: "stopped", by: null, reason: null }), "u-bo")).toMatchObject({
      key: "stoppedOther",
      sound: "recordingStop",
    });
  });

  test("a start that never captured fails silently for its starter; a failure mid-way plays the stop", () => {
    const never = of({ change: "failed", reason: "no_start", recording: view({ state: "failed", startedAt: null }) });
    expect(recordingNotice(never, "u-ana")).toEqual({ key: "noStart", named: false, sound: null, failed: true });
    const disk = of({ change: "failed", by: null, reason: "disk", recording: view({ state: "failed" }) });
    expect(recordingNotice(disk, "u-bo")).toEqual({ key: "disk", named: false, sound: "recordingStop", failed: true });
    const broke = of({ change: "failed", by: null, reason: "recorder", recording: view({ state: "failed" }) });
    expect(recordingNotice(broke, "u-bo").key).toBe("recorder");
  });
});

const card = (over: Record<string, unknown> = {}) => ({
  v: 1,
  recordingId: "r1",
  callId: "c1",
  title: "Standup",
  by: { kind: "person", id: "u-ana", name: "Ana" },
  startedAt: "2026-12-16T10:00:00.000Z",
  endedAt: "2026-12-16T10:32:00.000Z",
  durationMs: 32 * 60_000,
  state: "ready",
  artifactId: "a1",
  size: 1000,
  width: 1920,
  height: 1080,
  reason: null,
  ...over,
});

describe("callRecordingOf", () => {
  test("reads the card, and a broken one as none", () => {
    expect(callRecordingOf({ callRecording: card() })).toMatchObject({
      state: "ready",
      artifactId: "a1",
      by: { id: "u-ana", name: "Ana" },
    });
    expect(callRecordingOf({ callRecording: card({ by: { kind: "agent", id: "a-ada", name: "Ada" } }) })?.by).toEqual({
      kind: "agent",
      id: "a-ada",
      name: "Ada",
    });
    expect(callRecordingOf({ callRecording: card({ recordingId: 3 }) })).toBeNull();
    expect(callRecordingOf({ callRecap: {} })).toBeNull();
    expect(callRecordingOf(null)).toBeNull();
  });

  test("ready with no file waits as saving; an unknown state too; a failure keeps its reason", () => {
    expect(callRecordingOf({ callRecording: card({ artifactId: null }) })?.state).toBe("processing");
    expect(callRecordingOf({ callRecording: card({ state: "new" }) })?.state).toBe("processing");
    expect(callRecordingOf({ callRecording: card({ state: "failed", reason: "upload" }) })).toMatchObject({
      state: "failed",
      reason: "upload",
    });
    expect(callRecordingOf({ callRecording: card({ state: "failed", reason: "weird" }) })?.reason).toBeNull();
  });

  test("an update keeps the server's shape, so the card reads it again whole", () => {
    const raw = card({ state: "processing", artifactId: null });
    const update = callRecordingUpdateOf({
      type: "call_recording.updated",
      channelId: "ch1",
      messageId: "m1",
      recording: raw,
    });
    expect(update?.recording).toBe(raw);
    expect(callRecordingOf({ callRecording: update?.recording })?.by?.name).toBe("Ana");
    expect(callRecordingUpdateOf({ type: "call_recording.updated", channelId: "ch1", recording: raw })).toBeNull();
    expect(callRecordingUpdateOf({ type: "call_recap.updated", channelId: "ch1", messageId: "m1" })).toBeNull();
  });
});
