import { describe, expect, test } from "bun:test";
import { callMediaReporter, rosterMarks } from "../src/lib/call-roster";

const person = { kind: "person" as const, voice: null, micOn: true, cameraOn: false, screenOn: false };
const agent = { kind: "agent" as const, voice: "on" as const, micOn: false, cameraOn: false, screenOn: false };

describe("call roster marks", () => {
  test("nothing to mark: no marks, an empty voice slot", () => {
    expect(rosterMarks(person)).toEqual({ marks: [], voice: null });
    expect(rosterMarks(agent)).toEqual({ marks: [], voice: null });
  });

  test("a person's microphone off fills the voice slot; an agent's never does (agents speak when they answer)", () => {
    expect(rosterMarks({ ...person, micOn: false }).voice).toBe("micOff");
    expect(rosterMarks({ ...agent, micOn: false }).voice).toBeNull();
  });

  test("an agent out of voice time, or stopped from speaking", () => {
    expect(rosterMarks({ ...agent, voice: "capped" }).voice).toBe("capped");
    expect(rosterMarks({ ...agent, quiet: true }).voice).toBe("quiet");
    expect(rosterMarks({ ...agent, voice: "capped", quiet: true }).voice).toBe("capped");
  });

  test("an agent whose AI can't answer: its own mark, over the voice time's and being stopped", () => {
    expect(rosterMarks({ ...agent, ai: { code: "no_ai" } }).voice).toBe("ai");
    expect(rosterMarks({ ...agent, ai: { code: "limit" }, voice: "capped", quiet: true }).voice).toBe("ai");
    expect(rosterMarks({ ...agent, ai: null }).voice).toBeNull();
    // Outside the call, from the server's row alone.
    expect(rosterMarks({ kind: "agent", voice: "on", ai: { code: "failing" } }).voice).toBe("ai");
  });

  test("hand, screen, camera and muted for me, in that order", () => {
    const all = rosterMarks({ ...person, hand: 1, screenOn: true, cameraOn: true, micOn: false }, true);
    expect(all).toEqual({ marks: ["hand", "screen", "camera", "silenced"], voice: "micOff" });
    expect(rosterMarks({ ...person, hand: null }).marks).toEqual([]);
  });

  test("outside the call, from the server: what each device said, and an agent's voice time", () => {
    expect(rosterMarks({ kind: "agent", voice: "capped" })).toEqual({ marks: [], voice: "capped" });
    expect(rosterMarks({ kind: "person", voice: null })).toEqual({ marks: [], voice: null });
    const said = { kind: "person" as const, voice: null, micOn: false, cameraOn: true, screenOn: true };
    expect(rosterMarks(said)).toEqual({ marks: ["screen", "camera"], voice: "micOff" });
    expect(rosterMarks({ ...said, micOn: null, cameraOn: null, screenOn: null })).toEqual({ marks: [], voice: null });
  });
});

describe("telling the server my media", () => {
  const on = { micOn: true, cameraOn: false, screenOn: false };
  const off = { ...on, micOn: false };

  test("one request at a time, the newest state next, nothing when unchanged", async () => {
    const sent: unknown[] = [];
    let release = () => {};
    const reporter = callMediaReporter((callId, media) => {
      sent.push([callId, media.micOn]);
      return new Promise<void>((r) => {
        release = r;
      });
    });
    reporter.report("c1", on);
    reporter.report("c1", off);
    reporter.report("c1", on);
    expect(sent).toEqual([["c1", true]]);
    release();
    await Bun.sleep(0);
    // The last one is what was sent already: nothing more.
    expect(sent).toEqual([["c1", true]]);
    reporter.report("c1", off);
    expect(sent).toEqual([
      ["c1", true],
      ["c1", false],
    ]);
    release();
  });

  test("after a reset (left the call) or a failed request, the same state is sent again", async () => {
    const sent: unknown[] = [];
    let fail = true;
    const reporter = callMediaReporter(async (callId) => {
      sent.push(callId);
      if (fail) throw new Error("offline");
    });
    reporter.report("c1", on);
    await Bun.sleep(0);
    fail = false;
    reporter.report("c1", on);
    await Bun.sleep(0);
    reporter.report("c1", on);
    await Bun.sleep(0);
    expect(sent).toEqual(["c1", "c1"]);
    reporter.reset();
    reporter.report("c1", on);
    await Bun.sleep(0);
    expect(sent).toEqual(["c1", "c1", "c1"]);
  });
});
