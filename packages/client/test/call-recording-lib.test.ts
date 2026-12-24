import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { applyCallRecording, callRecordingEventOf, callRecordingUpdateOf } from "../src/calls/events";
import { callKeys } from "../src/calls/queries";
import {
  createMeetingClient,
  createRecorderClient,
  RECORDER_STOP,
  RecorderRefused,
  VIEW_REFUSED,
} from "../src/calls/recorder";
import type { CallView } from "../src/calls/types";
import {
  callRecapOf,
  callRecordingOf,
  recordingDurationOf,
  recordingFileName,
  recordingLength,
  recordingStateOf,
} from "../src/lib/call-card";

const card = {
  v: 1,
  recordingId: "r1",
  callId: "c1",
  title: "Standup",
  by: { kind: "person", id: "u1", name: "Ana Example" },
  startedAt: "2026-12-15T10:00:00.000Z",
  endedAt: "2026-12-15T10:32:00.000Z",
  durationMs: 1_920_000,
  state: "ready",
  artifactId: "f1",
  size: 300_000_000,
  width: 1920,
  height: 1080,
  reason: null,
};

const call: CallView = {
  id: "c1",
  channelId: "ch1",
  kind: "channel",
  state: "live",
  startedAt: "2026-12-15T10:00:00.000Z",
  endedAt: null,
  endReason: null,
  participants: [],
};

const event = (change: string, state: string, id = "r1") => ({
  type: "call.recording",
  callId: "c1",
  channelId: "ch1",
  change,
  by: { kind: "person", id: "u1" },
  reason: "person",
  recording: { id, callId: "c1", state, startedBy: "u1", startedAt: "2026-12-15T10:00:01.000Z", stoppedAt: null },
});

describe("call recordings on the client", () => {
  test("a card reads field by field; ready with no file reads as failed", () => {
    expect(callRecordingOf({ callRecording: card })?.state).toBe("ready");
    expect(callRecordingOf({ callRecording: { ...card, artifactId: null } })?.state).toBe("failed");
    expect(callRecordingOf({ callRecording: { ...card, state: "later" } })?.state).toBe("processing");
    expect(callRecordingOf({ callRecording: { ...card, callId: 4 } })).toBeNull();
    expect(callRecordingOf({})).toBeNull();
    // An agent that started it for someone is who the card and the toast name.
    const agent = { kind: "agent" as const, id: "a1", name: "Ada" };
    expect(callRecordingOf({ callRecording: { ...card, by: agent } })?.by).toEqual(agent);
    const byAgent: unknown = { ...event("started", "recording"), by: { kind: "agent", id: "a1" } };
    expect(callRecordingEventOf(byAgent as Parameters<typeof callRecordingEventOf>[0])?.by).toEqual({
      kind: "agent",
      id: "a1",
    });
  });

  test("a card saving for hours reads as failed, and its length falls back to start to stop", () => {
    const saving = callRecordingOf({ callRecording: { ...card, state: "processing", durationMs: null } });
    if (!saving) throw new Error("no card");
    expect(recordingStateOf(saving, Date.parse(card.endedAt) + 60_000)).toBe("processing");
    expect(recordingStateOf(saving, Date.parse(card.endedAt) + 3 * 3600_000)).toBe("failed");
    expect(recordingDurationOf(saving)).toBe(32 * 60_000);
  });

  test("a recording's length: seconds under a minute, else whole minutes", () => {
    expect(recordingLength(0)).toEqual({ unit: "seconds", count: 1 });
    expect(recordingLength(16_200)).toEqual({ unit: "seconds", count: 16 });
    expect(recordingLength(59_400)).toEqual({ unit: "seconds", count: 59 });
    expect(recordingLength(59_600)).toEqual({ unit: "minutes", count: 1 });
    expect(recordingLength(32 * 60_000)).toEqual({ unit: "minutes", count: 32 });
  });

  test("the recap lists its recordings, and a recap from before has none", () => {
    const recap = {
      callId: "c1",
      startedAt: card.startedAt,
      endedAt: card.endedAt,
      recordings: [{ recordingId: "r1", messageId: "m9", artifactId: "f1", durationMs: 1000 }, { bad: true }],
    };
    expect(callRecapOf({ callRecap: recap })?.recordings).toEqual([
      { recordingId: "r1", messageId: "m9", artifactId: "f1", durationMs: 1000 },
    ]);
    expect(callRecapOf({ callRecap: { ...recap, recordings: undefined } })?.recordings).toEqual([]);
  });

  test("call.recording sets the mark on the call's rows, and a late stop never clears a newer recording", () => {
    const qc = new QueryClient();
    qc.setQueryData(callKeys.live("o1"), [call]);
    qc.setQueryData(callKeys.one("o1", "c1"), call);
    const started = callRecordingEventOf(event("started", "recording"));
    if (!started) throw new Error("no event");
    applyCallRecording(qc, "o1", started);
    expect(qc.getQueryData<CallView[]>(callKeys.live("o1"))?.[0]?.recording).toEqual({
      id: "r1",
      startedAt: "2026-12-15T10:00:01.000Z",
      state: "recording",
    });
    const old = callRecordingEventOf(event("stopped", "processing", "r0"));
    if (!old) throw new Error("no event");
    applyCallRecording(qc, "o1", old);
    expect(qc.getQueryData<CallView>(callKeys.one("o1", "c1"))?.recording?.id).toBe("r1");
    const stopped = callRecordingEventOf(event("stopped", "processing"));
    if (!stopped) throw new Error("no event");
    applyCallRecording(qc, "o1", stopped);
    expect(qc.getQueryData<CallView>(callKeys.one("o1", "c1"))?.recording).toBeNull();
  });

  test("the file is named by when it began, in UTC", () => {
    expect(recordingFileName("2026-12-15T09:04:00.000Z")).toBe("recording-2026-12-15-0904.mp4");
    expect(recordingFileName("nope")).toBe("recording.mp4");
  });

  test("broken events are none", () => {
    const paused = { ...event("started", "recording"), change: "paused" };
    expect(callRecordingEventOf(paused)).toBeNull();
    expect(callRecordingEventOf({ ...event("started", "nope") })).toBeNull();
    expect(callRecordingEventOf({ type: "call.updated" })).toBeNull();
    const updated = { type: "call_recording.updated", channelId: "ch1", messageId: "m1", recording: card };
    expect(callRecordingUpdateOf(updated)?.recording.state).toBe("ready");
  });
});

describe("the recording view's client", () => {
  test("only the recorder's routes, with its token and no cookie; anything else is refused before the network", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const client = createRecorderClient("rec.secret", async (url, init) => {
      sent.push({ url, init });
      return new Response(JSON.stringify({ recordingId: "r1" }), { status: 200 });
    });
    expect((await client.session()).recordingId).toBe("r1");
    expect(sent[0]?.url).toBe("/api/recorder/v1/session");
    expect(new Headers(sent[0]?.init.headers).get("authorization")).toBe("Bearer rec.secret");
    expect(sent[0]?.init.credentials).toBe("omit");
    await expect(client.fetch("/api/app/me", {})).rejects.toBeInstanceOf(RecorderRefused);
    await expect(client.fetch("/api/recorder/v1/../app/me", {})).rejects.toBeInstanceOf(RecorderRefused);
    expect(sent).toHaveLength(1);
  });

  test("an agent's screen the call shows: its state from the recorder's route, its socket with the token", async () => {
    const sent: string[] = [];
    const client = createRecorderClient("rec.secret", async (url) => {
      sent.push(url);
      return new Response("{}", { status: 200 });
    });
    await client.fetch("/api/app/organizations/o1/agents/a1/desktop?peek=1", {});
    expect(sent).toEqual(["/api/recorder/v1/desktop/a1"]);
    await expect(client.fetch("/api/app/organizations/o1/agents/a1/desktop/picture", {})).rejects.toBeInstanceOf(
      RecorderRefused,
    );
    const opened: { url: string; protocols: unknown }[] = [];
    const real = globalThis.WebSocket;
    globalThis.WebSocket = class {
      constructor(url: string, protocols: unknown) {
        opened.push({ url, protocols });
      }
    } as unknown as typeof WebSocket;
    try {
      client.socket("wss://app.example.com/api/desktop?orgId=o1&agentId=a1&preview=1&mode=watch");
      client.socket("wss://app.example.com/api/live?orgId=o1&fileId=f1");
      expect(() => client.socket("wss://app.example.com/api/terminal?orgId=o1&agentId=a1")).toThrow(RecorderRefused);
    } finally {
      globalThis.WebSocket = real;
    }
    expect(opened).toEqual([
      {
        url: "wss://app.example.com/api/desktop?orgId=o1&agentId=a1&preview=1&mode=watch",
        protocols: ["agentes.recorder", "rec.secret"],
      },
      { url: "wss://app.example.com/api/live?orgId=o1&fileId=f1", protocols: ["agentes.recorder", "rec.secret"] },
    ]);
  });

  test("the live file the call shows: its three reads and its pictures from the recorder's routes, nothing else of it", async () => {
    const sent: string[] = [];
    const client = createRecorderClient("rec.secret", async (url, init) => {
      sent.push(`${url} ${init.credentials}`);
      return new Response("{}", { status: 200 });
    });
    const file = "/api/app/organizations/o1/artifacts/f1";
    for (const path of ["", "/live", "/fonts"]) await client.fetch(`${file}${path}`, {});
    // Its answers set the cookie that opens the pictures, so they may bring one.
    expect(sent).toEqual(["", "/live", "/fonts"].map((path) => `/api/recorder/v1/files/f1${path} same-origin`));
    expect(client.assetUrl("o1", "f1", "p1")).toBe("/api/recorder/v1/files/f1/assets/p1");
    for (const path of ["/live/versions", "/live/rename", "/conversation", "/versions", "/sharing"]) {
      await expect(client.fetch(`${file}${path}`, {})).rejects.toBeInstanceOf(RecorderRefused);
    }
  });

  test("the events: each data line's event, in order, and a stop", async () => {
    const body = 'data: {"type":"call.updated","call":{"id":"c1"}}\n\n: ping\n\ndata: {"type":"recorder.stop"}\n\n';
    const stop = new AbortController();
    const seen: string[] = [];
    const client = createRecorderClient("t", async () => new Response(body, { status: 200 }));
    await client.events((e) => {
      seen.push(e.type);
      if (e.type === RECORDER_STOP) stop.abort();
    }, stop.signal);
    expect(seen).toEqual(["call.updated", "recorder.stop"]);
  });

  test("a token refused: said once, and never asked again", async () => {
    let asked = 0;
    const client = createRecorderClient("t", async () => {
      asked++;
      return Response.json({ error: { code: "recording.token" } }, { status: 401 });
    });
    const seen: string[] = [];
    await client.events((e) => seen.push(e.type), new AbortController().signal);
    expect(seen).toEqual([VIEW_REFUSED]);
    expect(asked).toBe(1);
    // The refusal's code reaches the media session, which stops on a call that ended instead of trying forever.
    await expect(client.media({})).rejects.toMatchObject({ status: 401, code: "recording.token" });
  });
});

test("an outside meeting's page reaches its own routes alone, with its token", async () => {
  const sent: string[] = [];
  const client = createMeetingClient("m.secret", async (url, init) => {
    sent.push(`${url} ${new Headers(init.headers).get("authorization")}`);
    return Response.json({ id: "a1", name: "Nora" });
  });
  expect(await client.agent("a1")).toEqual({ id: "a1", name: "Nora" });
  await client.fetch("/api/app/organizations/o1/artifacts/f1/live", {});
  expect(sent).toEqual(["agents/a1", "files/f1/live"].map((path) => `/api/meeting/v1/${path} Bearer m.secret`));
  for (const path of ["/api/app/me", "/api/recorder/v1/session"]) {
    await expect(client.fetch(path, {})).rejects.toBeInstanceOf(RecorderRefused);
  }
});
