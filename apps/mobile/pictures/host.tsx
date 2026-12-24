/**
 * Stands in for `src/lib/pictures.ts` in builds on the made-up workspace. Loaded first (app/_layout.tsx's first import):
 * it keeps the app off the network and hands the timing walk's measurements over.
 */
import { randomUUID } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { Platform, Settings } from "react-native";
import { STORED, writeValueSync } from "@/lib/storage";
import { timingReport } from "./timing";
import { current } from "./world";

// Only the timing walk asks for a report. Keep the device log as a fallback and for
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

// Built before any module of the app asks for its part: the sign-in stand-in reads who is signed in as it loads.
current();

/** mulberry32 with a fixed seed: the same faces and skies on every run. */
let seed = 1;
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
// computers' outages, read outside the api, are none.
g.fetch = async (input) => {
  const url = typeof input === "string" ? input : String((input as Request).url ?? input);
  if (/\/machines\/outages$/.test(url.split("?")[0] ?? ""))
    return new Response(JSON.stringify({ outages: [], targets: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  console.log(`[pictures] fetch-blocked ${url}`);
  return new Response(null, { status: 404 });
};

// What a first launch offers or teaches once would cover the screen being timed.
for (const key of [
  STORED.pushOff,
  STORED.pushAsked,
  STORED.doubleTapTaught,
  STORED.trackpadTaught,
  STORED.stopSendTaught,
])
  writeValueSync(key, "1");

/** The comparison with an ancestor (`ios_baseline`) bundles its `app/` with this folder, and an older layout draws this. */
export const PicturesHost = () => null;
