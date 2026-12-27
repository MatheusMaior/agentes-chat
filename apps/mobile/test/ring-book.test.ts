import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * What an Android phone decides about each push of a call, in the app's own native code (`RingBook`), compiled and run
 * here: CI's machines have a JDK. Without one there is nothing to run it with.
 */
const javac = Bun.which("javac");
const java = Bun.which("java");
const rings = test.skipIf(!process.env.CI && !(javac && java));

const MODULE = join(import.meta.dir, "../modules/push-faces/android/src");
const PACKAGE = "java/chat/agentes/pushfaces";
let out = "";
beforeAll(() => {
  if (!javac) return;
  out = mkdtempSync(join(tmpdir(), "ring-book-"));
  const files = [`main/${PACKAGE}/RingBook.java`, `test/${PACKAGE}/RingBookCheck.java`];
  const made = Bun.spawnSync([javac, "-d", out, ...files.map((f) => join(MODULE, f))]);
  if (!made.success) throw new Error(made.stderr.toString());
});
const story = (...steps: string[]) => {
  const ran = Bun.spawnSync([java ?? "java", "-cp", out, "chat.agentes.pushfaces.RingBookCheck", ...steps]);
  if (!ran.success) throw new Error(ran.stderr.toString());
  return ran.stdout.toString().trimEnd().split("\n");
};

const NOW = Date.UTC(2030, 0, 1, 12);
const at = (ms: number) => NOW + ms;
const iso = (ms: number) => new Date(at(ms)).toISOString();
const ring = (id: string, where: "front" | "back", ms = 0, endsAt = iso(45_000)) =>
  `push call_incoming ${id} ${endsAt} - - ${where} ${at(ms)}`;
const over = (id: string, ms: number) => `push call_ring_over - - - ${id} back ${at(ms)}`;
const missed = (line: string, ms: number) => `push call_missed m1 - ${line} - back ${at(ms)}`;

rings("a ring's push rings once; the same one again adds nothing, and the open app hears it itself", () => {
  expect(story(ring("r1", "back"), ring("r1", "back", 5000), ring("r2", "front"), ring("r2", "back", 100))).toEqual([
    "RING",
    "NOTHING",
    "APP",
    "NOTHING",
  ]);
});

rings("a ring that doesn't say when it ends, and any other push, are shown as today", () => {
  expect(story(ring("r1", "back", 0, "-"), `push dm n1 - - - back ${at(0)}`)).toEqual(["AS_TODAY", "AS_TODAY"]);
});

rings("it stops at its end by this phone's clock, kept within one ring's length when the clock is off", () => {
  expect(story(ring("r1", "back", 30_000), `left r1 ${at(30_000)}`, `left r1 ${at(45_000)}`)).toEqual([
    "RING",
    "15000",
    "0",
  ]);
  for (const wrong of [iso(-600_000), iso(600_000), "soon"])
    expect(story(ring("r1", "back", 0, wrong), `left r1 ${at(0)}`)).toEqual(["RING", "45000"]);
});

rings("its end takes down that ring alone, may come twice, and before the ring keeps it from starting", () => {
  expect(
    story(
      ring("r1", "back"),
      ring("r2", "back"),
      over("r1", 1000),
      over("r1", 1100),
      `left r1 ${at(1200)}`,
      `left r2 ${at(1200)}`,
      over("r3", 1300),
      ring("r3", "back", 1400),
    ),
  ).toEqual(["RING", "RING", "NOTHING", "NOTHING", "0", "43800", "NOTHING", "NOTHING"]);
});

rings("a missed call ends the ring whose place it takes, and is shown as any notification", () => {
  expect(story(ring("r1", "back"), missed("r1", 45_000), `left r1 ${at(44_000)}`, missed("r2", 0))).toEqual([
    "RING",
    "AS_TODAY",
    "0",
    "AS_TODAY",
  ]);
  expect(story(missed("r1", 0), ring("r1", "back", 500))).toEqual(["AS_TODAY", "NOTHING"]);
});

rings("ended here, only the first press counts, also after the app's process went away", () => {
  expect(story(ring("r1", "back"), "restart", `end r1 ${at(1000)}`, `end r1 ${at(1001)}`, "restart")).toEqual([
    "RING",
    "true",
    "false",
  ]);
  expect(story(ring("r1", "back"), `end r1 ${at(1)}`, "restart", ring("r1", "back", 2))).toEqual([
    "RING",
    "true",
    "NOTHING",
  ]);
});

rings("between the app and the system a ring goes on in one place, and in none once it is over", () => {
  const steps = [
    ring("r1", "front"),
    // The app leaves the screen: the notification takes over, once.
    `goOn ${at(1000)}`,
    "shown r1 on",
    `goOn ${at(2000)}`,
    `showing ${at(2000)}`,
    // Back in the app, whose ring screen sounds, and away again.
    "shown r1 off",
    `showing ${at(3000)}`,
    `goOn ${at(4000)}`,
    `end r1 ${at(5000)}`,
    `goOn ${at(6000)}`,
    // Posted a moment too late.
    "shown r1 on",
    `showing ${at(6000)}`,
  ];
  expect(story(...steps)).toEqual(["APP", "[r1]", "[]", "[r1]", "[]", "[r1]", "true", "[]", "[]"]);
  expect(story(ring("r1", "front"), `goOn ${at(45_000)}`)).toEqual(["APP", "[]"]);
});

rings("Android's call style only where it doesn't throw", () => {
  expect(story("callStyle 36 asked", "callStyle 31 asked", "callStyle 36 not", "callStyle 30 asked")).toEqual([
    "true",
    "true",
    "false",
    "false",
  ]);
});
