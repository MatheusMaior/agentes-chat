import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentUser } from "../../runner/agent-users";
import { CALL_HOLD_MAX_MS, CallPriority } from "../../runner/call-priority";
import { tempDir, waitFor } from "./helpers";

const GIB = 2 ** 30;
const dirs: string[] = [];
let priority: CallPriority | undefined;
afterEach(() => {
  priority?.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The agents' cgroups as systemd leaves them: ada (900) with a browser, bob (901) without one. */
function cgroups() {
  const root = tempDir();
  dirs.push(root);
  const file = (name: string) => path.join(root, name);
  const set = (name: string, value: string) => {
    mkdirSync(path.dirname(file(name)), { recursive: true });
    writeFileSync(file(name), value);
  };
  const ada = "agents-900.slice";
  const bob = "agents-901.slice";
  for (const slice of [ada, `${ada}/agents-900-browser.slice`, bob]) set(`${slice}/cpu.weight`, "100");
  for (const slice of [".", ada, bob]) set(`${slice}/memory.low`, "0");
  const read = (name: string) => readFileSync(file(name), "utf8");
  const s = { now: 1_000 };
  const start = (more: AgentUser[] = []) => {
    priority = new CallPriority({
      users: () => [{ id: "ada", user: "ag-ada", uid: 900 }, { id: "bob", user: "ag-bob", uid: 901 }, ...more],
      root,
      totalBytes: 8 * GIB,
      now: () => s.now,
      everyMs: 5,
    });
    return priority;
  };
  /** Each agent's CPU weight, its browser's, its memory, and the memory of all of them. */
  const now = () => ({
    ada: [read(`${ada}/cpu.weight`), read(`${ada}/agents-900-browser.slice/cpu.weight`), read(`${ada}/memory.low`)],
    bob: [read(`${bob}/cpu.weight`), read(`${bob}/memory.low`)],
    all: read("memory.low"),
  });
  return { start, set, read, file, now, s, ada, bob };
}

const USUAL = { ada: ["100", "100", "0"], bob: ["100", "0"], all: "0" };
const FIRST = { ada: ["1000", "1000", String(GIB)], bob: ["100", "0"], all: String(GIB) };

test("an agent at work for a call goes first, until its last turn for it ends", () => {
  const { start, now } = cgroups();
  const p = start();
  const one = p.hold("ada");
  const two = p.hold("ada");
  expect(now()).toEqual(FIRST);
  one();
  one();
  expect(now()).toEqual(FIRST);
  two();
  expect(now()).toEqual(USUAL);
});

test("many agents at work for calls split a quarter of the memory: the others keep room to work in", () => {
  const { start, now } = cgroups();
  const p = start(["cy", "dee"].map((id, i) => ({ id, user: `ag-${id}`, uid: 902 + i })));
  const ends = ["ada", "bob", "cy", "dee"].map((id) => p.hold(id));
  expect(now()).toEqual({
    ada: ["1000", "1000", String(GIB / 2)],
    bob: ["1000", String(GIB / 2)],
    all: String(GIB),
  });
  for (const end of ends.slice(1)) end();
  expect(now()).toEqual(FIRST);
});

test("what systemd puts back is written again, and a browser that opens mid-turn is covered; nothing is made", async () => {
  const { start, set, read, file, now, ada, bob } = cgroups();
  const p = start();
  p.hold("ada");
  p.hold("bob");
  p.hold("someone with no user here");
  expect(existsSync(file(`${bob}/agents-901-browser.slice`))).toBe(false);
  set(`${ada}/cpu.weight`, "100");
  set(`${bob}/agents-901-browser.slice/cpu.weight`, "100");
  await waitFor(() => read(`${bob}/agents-901-browser.slice/cpu.weight`) === "1000");
  await waitFor(() => read(`${ada}/cpu.weight`) === "1000");
  p.close();
  expect(now()).toEqual(USUAL);
});

test("a turn that goes on past the limit gives its place back", async () => {
  const { start, now, s } = cgroups();
  const release = start().hold("ada");
  s.now += CALL_HOLD_MAX_MS;
  await waitFor(() => now().all === "0");
  expect(now()).toEqual(USUAL);
  release();
  expect(now()).toEqual(USUAL);
});

test("what a killed runner left goes back as the next one starts", () => {
  const { start, now } = cgroups();
  start().hold("ada");
  expect(now()).toEqual(FIRST);
  // The first runner's timer still ticks here, as nothing ends it: close it only after the second's start is read.
  const killed = priority;
  start();
  expect(now()).toEqual(USUAL);
  killed?.close();
});
