import { describe, expect, test } from "bun:test";
import type { DesktopStatus, PhoneDevice } from "@agenteschat/client";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import {
  changesSummary,
  commandsSummary,
  computerSummary,
  filesSummary,
  phoneSummary,
  screenAlt,
  terminalSummary,
} from "@/components/code/summaries";

const i18n = i18next.createInstance();
void i18n.init({ lng: "en", fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
const t = i18n.t.bind(i18n);

const ja = i18next.createInstance();
void ja.init({ lng: "ja", fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });

const ready = { state: "ready" as const, error: null, errorCode: null };
const stat = (files: number, added = 0, removed = 0, at: string | null = "2026-12-01T10:00:00Z") => ({
  files,
  added,
  removed,
  at,
});

const status = (over: Partial<DesktopStatus> = {}): DesktopStatus => ({
  available: true,
  reason: null,
  detail: null,
  running: true,
  startedAt: null,
  controllerUserId: null,
  handoff: null,
  viewers: 0,
  canControl: true,
  held: false,
  ...over,
});
const computer = (s: DesktopStatus | null, over: { working?: boolean; controller?: string | null } = {}) => ({
  status: s,
  working: over.working ?? false,
  agentName: "Ada",
  controller: over.controller ?? null,
  elsewhere: false,
});

const phone = (statusOf: PhoneDevice["status"]): PhoneDevice => ({
  id: "p1",
  platform: "android",
  phoneKind: "emulator",
  description: "",
  name: "Test phone",
  model: "Pixel",
  osVersion: "15",
  hostMachineId: "m1",
  ownerUserId: null,
  audience: null,
  status: statusOf,
  transport: "local",
  lastSeenAt: null,
  mayUse: true,
  mayManage: true,
});

describe("Changes", () => {
  test("the worktree being made, or that failed, says so (the failure in the list's red)", () => {
    expect(
      changesSummary(t, { worktree: { ...ready, state: "preparing" }, stat: stat(0, 0, 0, null), pr: null }),
    ).toEqual({ text: "preparing the worktree", parts: [{ text: "preparing the worktree" }] });
    expect(
      changesSummary(t, { worktree: { ...ready, state: "failed" }, stat: stat(0, 0, 0, null), pr: null })?.parts,
    ).toEqual([{ text: "couldn't prepare", tone: "bad" }]);
  });

  test("never read: nothing; read with no files: says nothing changed yet", () => {
    expect(changesSummary(t, { worktree: ready, stat: stat(3, 1, 1, null), pr: null })).toBeNull();
    expect(changesSummary(t, { worktree: ready, stat: stat(0), pr: null })?.text).toBe("Nothing changed yet");
  });

  test("the change's size, then its pull request; with little room only the lines added and removed", () => {
    expect(changesSummary(t, { worktree: ready, stat: stat(1, 2, 0), pr: null })?.text).toBe("+2 −0 in 1 file");
    const pr = { number: 42, url: "https://example.test/pr/42" };
    expect(changesSummary(t, { worktree: ready, stat: stat(4, 12, 3), pr })?.text).toBe("+12 −3 in 4 files · PR #42");
    expect(changesSummary(t, { worktree: ready, stat: stat(4, 12, 3), pr }, { tight: true })?.text).toBe("+12 −3");
  });
});

describe("the computer", () => {
  test("no status yet: nothing; on another computer: says so, faint", () => {
    expect(computerSummary(t, computer(null))).toBeNull();
    expect(computerSummary(t, { ...computer(status()), elsewhere: true })?.parts).toEqual([
      { text: "the session is on another computer", tone: "faint" },
    ]);
  });

  test("on (well), offline or without a computer (faint), paused when held (faint)", () => {
    expect(computerSummary(t, computer(status()))?.parts).toEqual([{ text: "on", tone: "ok" }]);
    expect(computerSummary(t, computer(status({ available: false, reason: "offline" })))?.parts).toEqual([
      { text: "offline", tone: "faint" },
    ]);
    expect(computerSummary(t, computer(status({ available: false, reason: "no_computer" })))?.parts).toEqual([
      { text: "offline", tone: "faint" },
    ]);
    expect(computerSummary(t, computer(status({ held: true, available: false, reason: "offline" })))?.parts).toEqual([
      { text: "paused", tone: "faint" },
    ]);
    // Any other reason it can't be shown still reads as on: the screen's own panel says what is missing.
    expect(computerSummary(t, computer(status({ available: false, reason: "no_desktop" })))?.parts[0]).toEqual({
      text: "on",
      tone: "ok",
    });
  });

  test("who uses it: a person in control before the agent at work; then how many watch", () => {
    expect(computerSummary(t, computer(status(), { working: true }))?.text).toBe("on · Ada is using it");
    expect(
      computerSummary(
        t,
        computer(status({ controllerUserId: "u-1", viewers: 2 }), { working: true, controller: "Bia" }),
      )?.text,
    ).toBe("on · Bia in control · 2 people watching");
    expect(computerSummary(t, computer(status({ viewers: 1 })))?.text).toBe("on · 1 person watching");
    // The agent isn't said to use a computer that is offline.
    expect(computerSummary(t, computer(status({ available: false, reason: "offline" }), { working: true }))?.text).toBe(
      "offline",
    );
  });

  test("with little room only the state word", () => {
    const tight = computerSummary(t, computer(status({ viewers: 3 }), { working: true }), { tight: true });
    expect(tight).toEqual({ text: "on", parts: [{ text: "on", tone: "ok" }] });
  });
});

describe("a phone", () => {
  test("the computer it is on and its state in the devices' words, the state word in its own tone", () => {
    const s = phoneSummary(t, phone({ kind: "ready" }), "Studio");
    expect(s?.parts).toEqual([{ text: "on Studio · " }, { text: t("devices.status.ready"), tone: "ok" }]);
    expect(s?.text).toBe(`on Studio · ${t("devices.status.ready")}`);
    expect(phoneSummary(t, phone({ kind: "needs_you", reason: "x" }), "Studio")?.parts[1]?.tone).toBe("warn");
    expect(phoneSummary(t, phone({ kind: "offline" } as PhoneDevice["status"]), "Studio")?.parts[1]?.tone).toBe(
      "faint",
    );
    expect(phoneSummary(t, phone({ kind: "busy", running: 1, max: 1 }), "Studio")?.parts[1]?.tone).toBeUndefined();
  });

  test("with little room only the state word", () => {
    expect(phoneSummary(t, phone({ kind: "paused", until: null }), "Studio", { tight: true })?.parts).toEqual([
      { text: t("devices.status.paused"), tone: "faint" },
    ]);
  });
});

describe("Files and Terminal", () => {
  test("Files: nothing until its list was read, then how many in the page's language", () => {
    expect(filesSummary(t, null, "en")).toBeNull();
    expect(filesSummary(t, undefined, "en")).toBeNull();
    expect(filesSummary(t, 1, "en")?.text).toBe("1 file");
    expect(filesSummary(t, 1234, "en")?.text).toBe("1,234 files");
  });

  test("Terminal: what opening it does until opened (nothing when tight), then its name and that it is open", () => {
    expect(terminalSummary(t, { open: false, name: null })?.text).toBe("Opens a shell in the session's folder");
    expect(terminalSummary(t, { open: false, name: null }, { tight: true })).toBeNull();
    expect(terminalSummary(t, { open: true, name: "Terminal 2" })?.text).toBe("Terminal 2 · open");
    expect(terminalSummary(t, { open: true, name: null })?.text).toBe("open");
    expect(terminalSummary(t, { open: true, name: "Terminal 2" }, { tight: true })?.text).toBe("open");
  });

  test("Commands: the one running now, its state word in color; else how many ran; nothing before the first", () => {
    const running = commandsSummary(t, { running: "bun test", count: 4 });
    expect(running?.text).toBe("running · bun test");
    expect(running?.parts[0]).toEqual({ text: "running", tone: "ok" });
    expect(commandsSummary(t, { running: "bun test", count: 4 }, { tight: true })?.text).toBe("running");
    expect(commandsSummary(t, { running: null, count: 4 })?.text).toBe("4 commands");
    expect(commandsSummary(t, { running: null, count: 1 })?.text).toBe("1 command");
    expect(commandsSummary(t, { running: null, count: 4 }, { tight: true })).toBeNull();
    expect(commandsSummary(t, { running: null, count: 0 })).toBeNull();
  });
});

describe("a screen's text alternative", () => {
  test("whose screen and its state, then the agent's last step when there is one", () => {
    expect(screenAlt(t, "Ada", "on")).toBe("Ada's screen, live: on.");
    expect(screenAlt(t, "Ada", "on", "Opened the settings")).toBe(
      "Ada's screen, live: on. Last step: Opened the settings.",
    );
    expect(screenAlt(t, "Ada", "on", null)).toBe("Ada's screen, live: on.");
  });

  test("two sentences joined as the language joins them", () => {
    const tj = ja.t.bind(ja);
    const line = tj("codeSessions.screen.alt", { name: "Ada", state: "on" });
    const step = tj("codeSessions.screen.altStep", { step: "x" });
    expect(screenAlt(tj, "Ada", "on", "x")).toBe(tj("common.joinSentences", { a: line, b: step }));
  });
});
