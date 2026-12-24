import { describe, expect, test } from "bun:test";
import { mediaViews } from "../src/lib/call-views";

/** A connection that logs what it shows and stops showing. */
const connection = (name: string, log: string[]) => ({ name, log });
type Conn = ReturnType<typeof connection>;

describe("a call's views across media connections", () => {
  test("a view added before the media connected shows once it does, and again on the next connection", () => {
    const log: string[] = [];
    const views = mediaViews<Conn, { who: string }>((c, v) => {
      c.log.push(`${c.name} show ${v.who}`);
      return () => c.log.push(`${c.name} hide ${v.who}`);
    });
    const off = views.add({ who: "u:ana" });
    expect(log).toEqual([]);
    views.set(connection("first", log));
    views.set(null); // the connection dropped
    views.set(connection("second", log)); // a rejoin
    off();
    views.set(connection("third", log));
    expect(log).toEqual(["first show u:ana", "first hide u:ana", "second show u:ana", "second hide u:ana"]);
  });

  test("a view that can't show on a new connection leaves the others shown", async () => {
    const shown: string[] = [];
    const views = mediaViews<string, { who: string }>((_c, v) => {
      if (v.who === "bad") throw new Error("a tile that fails to draw");
      shown.push(v.who);
      return () => {};
    });
    views.add({ who: "bad" });
    views.add({ who: "good" });
    const thrown = new Promise<unknown>((resolve) => {
      const was = globalThis.queueMicrotask;
      globalThis.queueMicrotask = (cb) => {
        globalThis.queueMicrotask = was;
        try {
          cb();
        } catch (error) {
          resolve(error);
        }
      };
    });
    views.set("room");
    expect(shown).toEqual(["good"]);
    expect(String(await thrown)).toContain("fails to draw");
  });
});
