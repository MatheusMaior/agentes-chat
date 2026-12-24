import { beforeEach, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import type { ToCutout } from "../src/calls/cutout.worker";

/** The cut-out's worker, answering when the test says. */
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  sent: ToCutout[] = [];
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(message: ToCutout) {
    this.sent.push(message);
    if (message.type === "start") queueMicrotask(() => this.answer(started));
    if (message.type === "background") queueMicrotask(() => this.answer({ type: "shown" }));
  }
  answer(data: unknown) {
    this.onmessage?.({ data });
  }
  terminate() {
    this.terminated = true;
  }
}
let workers: FakeWorker[] = [];
let started: unknown = { type: "ready" };
mock.module("../src/calls/cutout.worker?worker", () => ({ default: FakeWorker }));

const { BackgroundError, processorFor } = await import("../src/calls/backgrounds");

const blur = { kind: "blur", id: "blur-light", radius: 8 } as Extract<CallBackground, { kind: "blur" }>;
const frame = (id: string) => {
  const f = {
    id,
    closed: false,
    close: () => {
      f.closed = true;
    },
  };
  return f;
};
type Frame = ReturnType<typeof frame>;
const cutout = () => processorFor(blur).transformer;
const asFrame = (f: Frame) => f as unknown as VideoFrame;

beforeEach(() => {
  workers = [];
  started = { type: "ready" };
});

test("each frame goes to the worker and comes back drawn, one at a time; the ones that come meanwhile are let go", async () => {
  const t = cutout();
  await t.init();
  const worker = workers[0] as FakeWorker;
  const out: unknown[] = [];
  const controller = {
    enqueue: (f: unknown) => out.push(f),
  } as unknown as TransformStreamDefaultController<VideoFrame>;
  const [first, second, third] = [frame("1"), frame("2"), frame("3")];
  const drawing = t.transform(asFrame(first), controller);
  await t.transform(asFrame(second), controller);
  expect(second.closed).toBe(true);
  worker.answer({ type: "frame", frame: "drawn 1" });
  await drawing;
  // One the worker couldn't draw is skipped: the camera's own picture never goes out in its place.
  const failing = t.transform(asFrame(third), controller);
  worker.answer({ type: "frame", frame: null });
  await failing;
  expect(out).toEqual(["drawn 1"]);
  expect(worker.sent.map((m) => m.type)).toEqual(["start", "frame", "frame"]);
});

test("a new background reaches the running worker, a restart keeps it, and stopping ends it", async () => {
  const t = cutout();
  await t.init();
  const night = { kind: "art", id: "night" } as Extract<CallBackground, { kind: "art" }>;
  await t.update({ background: night });
  await t.destroy({ willProcessorRestart: true });
  await t.init();
  expect(workers).toHaveLength(1);
  expect(workers[0]?.sent.at(-1)).toEqual({ type: "background", background: night });
  await t.destroy();
  expect(workers[0]?.terminated).toBe(true);
});

test("a worker that can't start is a background error, and none is left running", async () => {
  // What the processor makes around the worker, in a browser that streams a track's frames.
  const g = globalThis as Record<string, unknown>;
  const names = ["MediaStreamTrackProcessor", "MediaStreamTrackGenerator", "OffscreenCanvas"];
  const real = names.map((name) => g[name]);
  for (const name of names) g[name] = class {};
  started = { type: "failed", reason: "no WebGL" };
  const track = { getSettings: () => ({ width: 1280, height: 720 }) } as MediaStreamTrack;
  const failure = await processorFor(blur)
    .init({ kind: "video" as never, track, element: document.createElement("video") })
    .then(
      () => null,
      (error) => error,
    );
  names.forEach((name, i) => {
    g[name] = real[i];
  });
  expect(failure).toBeInstanceOf(BackgroundError);
  expect(String(failure.cause)).toContain("no WebGL");
  expect(workers.map((w) => w.terminated)).toEqual([true]);
});
