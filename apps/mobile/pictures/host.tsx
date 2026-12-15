/**
 * Stands in for `src/lib/pictures.ts` in picture builds. Loaded first (app/_layout.tsx's first import): it holds the
 * app still for its pictures, and `PicturesHost` says in the log when the screen a shot's link opened has settled.
 */
import { randomUUID } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import * as Linking from "expo-linking";
import { usePathname, useSegments } from "expo-router";
import { useEffect, useRef } from "react";
import { Keyboard, Platform, Settings } from "react-native";
import { island } from "@/features/island/island";
import { useLaunched } from "@/features/launch/launched";
import { STORED, writeValueSync } from "@/lib/storage";
import { NOW, ORG_ID } from "../../web/test/fake-api";
import { openForms } from "./forms";
import { timingReport } from "./timing";
import { busy, current, shotOf, showing } from "./world";
import { NOT_FOUND_PATH } from "./worlds";

const loadedAt = performance.now();

// The fake workspace's now, as the web's pictures have it: "2 min ago" reads the same on every run.
const fixed = NOW.getTime();
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args: unknown[]) {
    // @ts-expect-error: Date's overloads, forwarded as given.
    super(...(args.length ? args : [fixed]));
  }
  static override now() {
    return fixed;
  }
}
// The Simulator's timing walk uses the same team. Its scroll and transition timers need a running clock.
if (process.env.EXPO_PUBLIC_PERF_LOG !== "1") globalThis.Date = FixedDate as DateConstructor;

// Only the automated iOS picture build asks for a report. Keep the device log as a fallback and for
// the native slide samples. A manual launch never saves a trace, even in a build made to measure.
if (process.env.EXPO_PUBLIC_PERF_LOG === "1" && Platform.OS === "ios") {
  const log = console.log.bind(console);
  const record = timingReport(Settings.get("perfReport"), (report) => {
    console.log = log;
    try {
      new File(Paths.cache, "chat-timing.log").writeSync(report);
    } catch {
      console.warn("Could not save Simulator timings. Using the device log.");
    }
  });
  if (record)
    console.log = (...args: unknown[]) => {
      log(...args);
      record(args[0]);
    };
}

const world = current();
if (world.world.forms) openForms();

/** mulberry32, seeded with the world's name: the same faces and skies on every run. */
let seed = [...world.name].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761), 1);
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const g = globalThis as {
  structuredClone?: <T>(value: T) => T;
  crypto?: { randomUUID?: () => string };
  fetch: typeof fetch;
};
g.structuredClone ??= <T,>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
g.crypto ??= {};
g.crypto.randomUUID ??= randomUUID;
// No request leaves the phone: one that bypasses the api answers 404 at once, and the log says what it was. The
// computers' outages, read outside the api, are the world's.
g.fetch = async (input) => {
  const url = typeof input === "string" ? input : String((input as Request).url ?? input);
  if (/\/machines\/outages$/.test(url.split("?")[0] ?? ""))
    return new Response(JSON.stringify(world.world.outages ?? { outages: [], targets: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  console.log(`[pictures] fetch-blocked ${url}`);
  return new Response(null, { status: 404 });
};

// What a first launch offers or teaches once would cover the screen in every picture.
for (const key of [
  STORED.pushOff,
  STORED.pushAsked,
  STORED.doubleTapTaught,
  STORED.trackpadTaught,
  STORED.stopSendTaught,
])
  writeValueSync(key, "1");
// A world's last visit to the workspace, kept where the app keeps it: on a new day the first channel opened greets.
if (world.world.lastVisit !== undefined)
  writeValueSync(STORED.channelVisits, JSON.stringify({ [ORG_ID]: world.world.lastVisit }));

let errors = 0;
let firstError: string | null = null;
const note = (text: string) => {
  errors++;
  firstError ??= text.split("\n")[0]?.slice(0, 300) ?? text;
};
const consoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  note(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  consoleError(...args);
};
const errorUtils = (
  globalThis as {
    ErrorUtils?: {
      getGlobalHandler(): (e: unknown, f?: boolean) => void;
      setGlobalHandler(h: (e: unknown, f?: boolean) => void): void;
    };
  }
).ErrorUtils;
if (errorUtils) {
  const next = errorUtils.getGlobalHandler();
  errorUtils.setGlobalHandler((error, fatal) => {
    note(error instanceof Error ? error.message : String(error));
    next(error, fatal);
  });
}

/** Faces wake 1.5 s after the launch (src/agent/live.tsx); the splash leaves quickly with reduced motion. */
const FIRST_SHOT_MS = 1750;
const QUIET_MS = 300;
/**
 * The longest a still screen waits for reads that are in no api call: one refused waits 1 s to be tried again
 * (providers/query.ts), and a read that never ends must not hold the picture.
 */
const READS_MS = 5000;
const reading = () => busy.queries?.isFetching() ?? 0;
const frame = () => new Promise<void>((ok) => requestAnimationFrame(() => ok()));

type Seen = { pathname: string; segments: string[]; launched: boolean };

/** Waits until the link's screen is on and still, then logs it; the capture script is the clock. */
async function settle(url: string, seen: { current: Seen }, first: boolean) {
  const shot = shotOf(url);
  if (!shot) return;
  const key = `${shot.world}/${shot.id}`;
  showing.key = key;
  if (shot.world !== world.name) {
    console.log(`[pictures] stuck ${key} world ${world.name} is running`);
    return;
  }
  errors = 0;
  firstError = null;
  const path = `/${url.replace(/^agenteschat:\/\/\/?/i, "").split(/[?#]/)[0] ?? ""}`.replace(/\/+$/, "") || "/";
  const until = performance.now() + (first ? 60_000 : 20_000);
  let why = "";
  let readingSince = 0;
  while (performance.now() < until) {
    const { pathname, segments } = seen.current;
    const now = performance.now();
    if (pathname !== path) why = `path ${pathname}`;
    else if (segments.at(-1) === "+not-found" && path !== NOT_FOUND_PATH) why = "not found";
    else if (busy.calls > 0 || now - busy.last < QUIET_MS) why = `${busy.calls} calls in flight`;
    else if (reading() > 0 && now - (readingSince || now) < READS_MS) {
      readingSince ||= now;
      why = `${reading()} reads waiting`;
    } else if (first && now - loadedAt < FIRST_SHOT_MS) why = "waking";
    // The first launch after an install can keep the splash up past the wait above.
    else if (!seen.current.launched) why = "splash";
    else {
      await frame();
      await frame();
      Keyboard.dismiss();
      await frame();
      if (firstError) console.log(`[pictures] error ${key} ${firstError}`);
      if (reading() > 0) console.log(`[pictures] still-reading ${key} ${reading()}`);
      console.log(`[pictures] settled ${key} errors=${errors}`);
      return;
    }
    await frame();
  }
  if (firstError) console.log(`[pictures] error ${key} ${firstError}`);
  console.log(`[pictures] stuck ${key} ${why}`);
}

/** Says in the log when each shot's screen has settled (`[pictures] settled <world>/<id> errors=<n>`). */
export function PicturesHost() {
  const pathname = usePathname();
  const segments = useSegments() as string[];
  const launched = useLaunched();
  useEffect(() => {
    const { notice } = world.world;
    if (!launched || !notice) return;
    // Keep the notice in view until the picture is taken, even on a slow cold start.
    island.pause("picture", true);
    island.arrive(notice);
    return () => {
      island.pause("picture", false);
      island.settle(notice.id);
    };
  }, [launched]);
  const seen = useRef<Seen>({ pathname, segments, launched });
  seen.current = { pathname, segments, launched };
  useEffect(() => {
    let first = true;
    const start = (url: string | null) => {
      if (!url) return;
      void settle(url, seen, first);
      first = false;
    };
    start(Linking.getLinkingURL());
    const sub = Linking.addEventListener("url", ({ url }) => start(url));
    return () => sub.remove();
  }, []);
  return null;
}
