import { describe, expect, test } from "bun:test";
import { createCookieCache } from "../src/lib/cookie-cache";
import { cacheStep } from "../src/providers/session-cache";

describe("the session cookie in memory", () => {
  test("read from storage once, however many requests ask for it at once", async () => {
    let reads = 0;
    const cookies = createCookieCache(async () => {
      reads++;
      return "session=1";
    });
    expect(cookies.now("p")).toBeUndefined();
    const answers = await Promise.all([cookies.get("p"), cookies.get("p"), cookies.get("p")]);
    expect(answers).toEqual(["session=1", "session=1", "session=1"]);
    expect(await cookies.get("p")).toBe("session=1");
    expect(cookies.now("p")).toBe("session=1");
    expect(reads).toBe(1);
  });

  test("a refresh reads the stored cookie again; an older read that lands later keeps nothing", async () => {
    const stored = { value: "old" };
    const gates: (() => void)[] = [];
    const cookies = createCookieCache(
      (place) =>
        new Promise<string>((done) => {
          const value = `${place}:${stored.value}`;
          gates.push(() => done(value));
        }),
    );
    const first = cookies.get("p");
    stored.value = "new";
    const second = cookies.refresh("p");
    await Promise.resolve();
    await Promise.resolve();
    // The newer read answers first, then the older one lands.
    gates[1]?.();
    expect(await second).toBe("p:new");
    gates[0]?.();
    expect(await first).toBe("p:new");
    expect(cookies.now("p")).toBe("p:new");
  });

  test("a sign-out empties it at once, and a read on its way keeps nothing", async () => {
    let release: (() => void) | null = null;
    const cookies = createCookieCache(
      () =>
        new Promise<string>((done) => {
          release = () => done("session=1");
        }),
    );
    const reading = cookies.get("p");
    cookies.forget("p");
    expect(cookies.now("p")).toBe("");
    await Promise.resolve();
    (release as (() => void) | null)?.();
    expect(await reading).toBe("");
    expect(await cookies.get("p")).toBe("");
  });

  test("what draws with the cookie hears when it arrives and when it changes, never for the same value", async () => {
    let stored = "a=1";
    const cookies = createCookieCache(async () => stored);
    let told = 0;
    const stop = cookies.subscribe(() => told++);
    expect(cookies.now("p")).toBeUndefined();
    await cookies.get("p");
    expect(told).toBe(1);
    await cookies.refresh("p");
    expect(told).toBe(1);
    stored = "a=2";
    await cookies.refresh("p");
    expect(told).toBe(2);
    cookies.forget("p");
    expect(told).toBe(3);
    stop();
    stored = "a=3";
    await cookies.refresh("p");
    expect(told).toBe(3);
  });

  test("a storage that fails reads as no cookie", async () => {
    const cookies = createCookieCache(async () => {
      throw new Error("keychain");
    });
    expect(await cookies.get("p")).toBe("");
  });
});

describe("the cache as the session becomes known", () => {
  test("a launch that finds the person who saved the snapshot keeps it: no clearing, nothing read again", () => {
    expect(cacheStep(undefined, "u1", "u1")).toBe("keep");
    expect(cacheStep(undefined, "u1", undefined)).toBe("keep");
    expect(cacheStep("u1", "u1", "u1")).toBe("keep");
  });

  test("nobody signed in, or signing out: nothing of anyone stays", () => {
    expect(cacheStep(undefined, null, "u1")).toBe("clear");
    expect(cacheStep("u1", null, "u1")).toBe("clear");
    expect(cacheStep(null, null, null)).toBe("keep");
  });

  test("signing in reads everything again; someone else also drops the previous person's data first", () => {
    expect(cacheStep(null, "u1", null)).toBe("reload");
    expect(cacheStep(undefined, "u1", null)).toBe("reload");
    expect(cacheStep("u1", "u2", "u1")).toBe("clear-reload");
    expect(cacheStep(undefined, "u2", "u1")).toBe("clear-reload");
  });
});
