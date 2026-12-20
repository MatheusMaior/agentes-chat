import { describe, expect, test } from "bun:test";
import { ApiError } from "../src/api/http";
import {
  CALL_DOWN_GRACE_MS,
  dropShown,
  RECONNECT_LIMIT_MS,
  RECONNECTING_EVERY_MS,
  RECONNECTING_FIRST_MS,
  rejoinDelay,
  rejoinIsOver,
  startReconnectSounds,
  startRejoin,
  type Timers,
} from "../src/lib/call-reconnect";
import { callSoundsBetween } from "../src/lib/call-sounds";
import { soundGroupOf } from "../src/lib/sounds";

/** A clock and timers the test moves by hand. */
function fakeTime() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; run: () => void }>();
  const timers: Timers = {
    set: (run, ms) => {
      const id = next++;
      due.set(id, { at: now + ms, run });
      return id;
    },
    clear: (id) => {
      due.delete(id as number);
    },
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const first = [...due.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!first) break;
      due.delete(first[0]);
      now = first[1].at;
      first[1].run();
      // Lets an attempt's promise settle before the clock moves on.
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    now = end;
  };
  return { timers, advance, now: () => now, pending: () => due.size };
}

const ended = new ApiError(409, "call.ended", "This call has ended");

describe("startRejoin", () => {
  test("tries with a growing wait and comes back on the first join that works", async () => {
    const time = fakeTime();
    const tries: number[] = [];
    const out: string[] = [];
    let fail = 3;
    startRejoin({
      since: 0,
      now: time.now,
      timers: time.timers,
      attempt: async () => {
        tries.push(time.now());
        if (fail-- > 0) throw new TypeError("network");
      },
      onBack: () => out.push("back"),
      onOver: () => out.push("over"),
      onGiveUp: () => out.push("gaveUp"),
    });
    await time.advance(60_000);
    expect(tries).toEqual([1_000, 3_000, 7_000, 15_000]);
    expect(out).toEqual(["back"]);
    expect(time.pending()).toBe(0);
  });

  test("gives up at the limit, its last try on the limit itself, never after", async () => {
    const time = fakeTime();
    const tries: number[] = [];
    const out: string[] = [];
    startRejoin({
      since: 0,
      now: time.now,
      timers: time.timers,
      attempt: async () => {
        tries.push(time.now());
        throw new ApiError(503, "call.service_down", "busy");
      },
      onBack: () => out.push("back"),
      onOver: () => out.push("over"),
      onGiveUp: () => out.push("gaveUp"),
    });
    await time.advance(RECONNECT_LIMIT_MS + 30_000);
    expect(tries.at(-1)).toBe(RECONNECT_LIMIT_MS);
    expect(tries.every((at) => at <= RECONNECT_LIMIT_MS)).toBe(true);
    expect(out).toEqual(["gaveUp"]);
  });

  test("the time the media library already spent counts toward the limit", async () => {
    const time = fakeTime();
    const out: string[] = [];
    await time.advance(RECONNECT_LIMIT_MS - 500);
    startRejoin({
      since: 0,
      now: time.now,
      timers: time.timers,
      attempt: async () => {
        throw new TypeError("network");
      },
      onBack: () => out.push("back"),
      onOver: () => out.push("over"),
      onGiveUp: () => out.push("gaveUp"),
    });
    await time.advance(5_000);
    expect(out).toEqual(["gaveUp"]);
  });

  test("stops at once when core says the call ended", async () => {
    const time = fakeTime();
    let tries = 0;
    const out: string[] = [];
    startRejoin({
      since: 0,
      now: time.now,
      timers: time.timers,
      attempt: async () => {
        tries++;
        throw ended;
      },
      onBack: () => out.push("back"),
      onOver: () => out.push("over"),
      onGiveUp: () => out.push("gaveUp"),
    });
    await time.advance(60_000);
    expect(tries).toBe(1);
    expect(out).toEqual(["over"]);
  });

  test("now() tries at once (back online); stop() ends it with no outcome", async () => {
    const time = fakeTime();
    const tries: number[] = [];
    const out: string[] = [];
    const r = startRejoin({
      since: 0,
      now: time.now,
      timers: time.timers,
      attempt: async () => {
        tries.push(time.now());
        throw new TypeError("network");
      },
      onBack: () => out.push("back"),
      onOver: () => out.push("over"),
      onGiveUp: () => out.push("gaveUp"),
    });
    await time.advance(500);
    r.now();
    await time.advance(0);
    expect(tries).toEqual([500]);
    r.stop();
    await time.advance(RECONNECT_LIMIT_MS);
    expect(tries).toEqual([500]);
    expect(out).toEqual([]);
  });
});

describe("rejoinIsOver and rejoinDelay", () => {
  test("only answers that can never change stop the tries", () => {
    expect(rejoinIsOver(ended)).toBe(true);
    expect(rejoinIsOver(new ApiError(404, "not_found", "gone"))).toBe(true);
    expect(rejoinIsOver(new ApiError(403, "forbidden", "no"))).toBe(true);
    expect(rejoinIsOver(new ApiError(409, "call.unavailable", "off"))).toBe(true);
    expect(rejoinIsOver(new ApiError(503, "call.service_down", "busy"))).toBe(false);
    expect(rejoinIsOver(new ApiError(429, "rate_limited", "slow"))).toBe(false);
    expect(rejoinIsOver(new TypeError("network"))).toBe(false);
  });

  test("the wait grows, then holds", () => {
    expect([0, 1, 2, 3, 4, 5, 20].map(rejoinDelay)).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000]);
  });
});

describe("startReconnectSounds", () => {
  test("a blip that heals within the grace is silent", async () => {
    const time = fakeTime();
    const played: string[] = [];
    const stop = startReconnectSounds((s) => played.push(s), { timers: time.timers });
    await time.advance(CALL_DOWN_GRACE_MS - 1);
    stop(true);
    await time.advance(60_000);
    expect(played).toEqual([]);
  });

  test("a real drop: call-down, then the reconnecting sound every few seconds, then the chirp when back", async () => {
    const time = fakeTime();
    const played: string[] = [];
    const stop = startReconnectSounds((s) => played.push(s), { timers: time.timers });
    await time.advance(RECONNECTING_FIRST_MS + RECONNECTING_EVERY_MS);
    expect(played).toEqual(["callDown", "reconnecting", "reconnecting"]);
    stop(true);
    await time.advance(60_000);
    expect(played).toEqual(["callDown", "reconnecting", "reconnecting", "reconnected"]);
  });

  test("giving up stops the sounds with no chirp; trying again skips the call-down", async () => {
    const time = fakeTime();
    const played: string[] = [];
    startReconnectSounds((s) => played.push(s), { timers: time.timers })(false);
    expect(played).toEqual([]);
    startReconnectSounds((s) => played.push(s), { heard: true, timers: time.timers });
    await time.advance(CALL_DOWN_GRACE_MS);
    expect(played).toEqual(["reconnecting"]);
  });

  test("the new sounds follow the person's calls setting", () => {
    expect(soundGroupOf("callDown")).toBe("calls");
    expect(soundGroupOf("reconnecting")).toBe("calls");
    expect(soundGroupOf("reconnected")).toBe("calls");
  });
});

describe("callSoundsBetween around a drop", () => {
  const room = (status: string, ...ids: string[]) => ({ status, members: ids.map((identity) => ({ identity })) });
  const ME = "u:me";

  test("a drop, its return, giving up and trying again are no start, end, join or leave", () => {
    expect(callSoundsBetween(room("connected", ME, "a:ada"), room("reconnecting", ME, "a:ada"), ME)).toEqual([]);
    expect(callSoundsBetween(room("reconnecting", ME, "a:ada"), room("reconnecting", ME), ME)).toEqual([]);
    expect(callSoundsBetween(room("reconnecting", ME), room("connected", ME, "a:ada"), ME)).toEqual([]);
    expect(callSoundsBetween(room("reconnecting", ME), room("lost", ME), ME)).toEqual([]);
    expect(callSoundsBetween(room("lost", ME), room("reconnecting", ME), ME)).toEqual([]);
  });

  test("leaving after giving up still plays the end", () => {
    expect(callSoundsBetween(room("lost", ME), room("idle"), ME)).toEqual(["callEnd"]);
  });
});

describe("a drop shown from the network and the media", () => {
  const up = { offline: false, mediaDown: false };
  test("offline, or the media down, shows Reconnecting on a connected call", () => {
    expect(dropShown("connected", { ...up, offline: true })).toBe("reconnecting");
    expect(dropShown("connected", { ...up, mediaDown: true })).toBe("reconnecting");
    expect(dropShown("connected", up)).toBeNull();
  });

  test("back only once neither holds", () => {
    expect(dropShown("reconnecting", { offline: false, mediaDown: true })).toBeNull();
    expect(dropShown("reconnecting", { offline: true, mediaDown: false })).toBeNull();
    expect(dropShown("reconnecting", up)).toBe("connected");
  });

  test("a call still connecting, given up or over is not this to move", () => {
    for (const status of ["connecting", "lost", "ended", "idle"]) {
      expect(dropShown(status, up)).toBeNull();
      expect(dropShown(status, { offline: true, mediaDown: true })).toBeNull();
    }
  });
});
