import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CodeSession, CodeSessionDevice } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { useState } from "react";
import {
  type PhoneMediaRef,
  ScreenLine,
  ScreenPanelContext,
  type SessionPanel,
} from "@/components/browser/screen-panel";
import {
  type CodeLayout,
  DEFAULT_ARRANGEMENT,
  nextTerminalNumber,
  parseArrangement,
  parseTabs,
  phoneSectionKey,
  resolveSections,
  SECTION_DEFAULTS,
  type SectionKey,
  TALK_TAB,
  terminalTabKeep,
  useCodeLayout,
  useCodeListWidth,
  useSessionPanel,
} from "@/components/code/layout";
import { STORAGE_KEYS } from "@/lib/storage";
import { codeSession } from "./code-session-fixture";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderPage, screen } from "./render";

/**
 * The Code page's layout (ADR 0215 §4, §18): the person's arrangement of the overview and the widths, kept per person
 * and workspace and followed by other windows; each session's tabs, kept per person and session and never followed.
 */

afterEach(() => {
  cleanup();
  mock.restore();
  localStorage.clear();
});

const LAYOUT_KEY = `agentes.code.layout.u-walter.${ORG_ID}`;
const tabsKey = (sessionId: string) => `agentes.code.tabs.u-walter.${sessionId}`;
const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? "null");

const keysOf = (sections: { key: SectionKey }[]) => sections.map((s) => s.key);
const openOf = (sections: { key: SectionKey; expanded: boolean }[]) =>
  Object.fromEntries(sections.map((s) => [s.key, s.expanded]));

const device = (phoneId: string, over: Partial<CodeSessionDevice> = {}): CodeSessionDevice => ({
  phoneId,
  addedBy: { type: "person", id: "u-walter" },
  at: "2026-12-01T10:00:00Z",
  watch: true,
  ...over,
});

const capture = (id: string, kind: "video" | "screenshot" = "video"): PhoneMediaRef => ({
  id,
  version: 1,
  title: "checkout.mp4",
  contentType: kind === "video" ? "video/mp4" : "image/png",
  capture: { kind, phoneId: "p1", device: "Test phone", ...(kind === "video" ? { seconds: 42 } : {}) },
});

/** What the page's hooks give, read after each render. */
const probe = {
  layout: null as CodeLayout | null,
  panel: null as SessionPanel | null,
  list: null as ReturnType<typeof useCodeListWidth> | null,
  setSession: (_: CodeSession) => {},
};
const L = () => probe.layout as CodeLayout;

function Probe({ initial }: { initial: CodeSession }) {
  const [session, setSession] = useState(initial);
  probe.setSession = setSession;
  const layout = useCodeLayout(session);
  probe.layout = layout;
  probe.panel = useSessionPanel(layout);
  probe.list = useCodeListWidth();
  return null;
}

/** The page on `session`, with `seed` in this browser's storage first. */
async function mount(session = codeSession(), seed: Record<string, string> = {}) {
  for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v);
  const view = await renderPage(<Probe initial={session} />, { api: createFakeApi(seedState()), org: true });
  // The page's store lives as long as the page: what an earlier test left in memory is read again from storage, as
  // another window clearing it would make it.
  await act(async () => void window.dispatchEvent(new StorageEvent("storage")));
  return view;
}

const run = (fn: () => unknown) => act(async () => void fn());

describe("the arrangement, pure", () => {
  test("each kind's defaults: changes, the computer and its commands open, the rest folded; the commands the shortest", () => {
    expect(SECTION_DEFAULTS).toEqual({
      changes: { expanded: true, weight: 1, min: 184 },
      computer: { expanded: true, weight: 1.5, min: 160 },
      commands: { expanded: true, weight: 0.8, min: 96 },
      phone: { expanded: false, weight: 1.2, min: 180 },
      files: { expanded: false, weight: 1, min: 140 },
      terminal: { expanded: false, weight: 0.8, min: 120 },
    });
    const sections = resolveSections(DEFAULT_ARRANGEMENT, codeSession());
    expect(keysOf(sections)).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);
    expect(openOf(sections)).toEqual({
      changes: true,
      "screen:computer": true,
      commands: true,
      files: false,
      terminal: false,
    });
    expect(sections.map((s) => s.kind)).toEqual(["changes", "computer", "commands", "files", "terminal"]);
    // Opened by the person, the Terminal shows open only where it was opened in the session.
    const open = { ...DEFAULT_ARRANGEMENT, collapsed: { terminal: false } };
    expect(resolveSections(open, null).at(-1)?.expanded).toBe(false);
    expect(resolveSections(open, null, {}, { terminalOpen: true }).at(-1)?.expanded).toBe(true);
  });

  test("the stored order stays; a section it lacks goes after the one before it; new phones after the last screen", () => {
    const arrangement = { ...DEFAULT_ARRANGEMENT, order: ["files", "screen:computer", "changes"] as SectionKey[] };
    const session = { devices: [device("p1"), device("p2"), device("p1")] };
    const sections = resolveSections(arrangement, session);
    expect(keysOf(sections)).toEqual([
      "files",
      "terminal",
      "screen:computer",
      "screen:phone:p1",
      "screen:phone:p2",
      "commands",
      "changes",
    ]);
    // A phone's section carries its entry, and starts folded.
    expect(sections.find((s) => s.key === "screen:phone:p2")).toMatchObject({ kind: "phone", expanded: false });
    expect(sections.find((s) => s.key === "screen:phone:p1")?.device?.phoneId).toBe("p1");
    // A phone stored in its place keeps it; another session's phone isn't shown.
    const kept = {
      ...DEFAULT_ARRANGEMENT,
      order: ["screen:phone:p2", "changes", "screen:phone:other", "screen:computer"] as SectionKey[],
    };
    expect(keysOf(resolveSections(kept, session))).toEqual([
      "screen:phone:p2",
      "changes",
      "screen:computer",
      "screen:phone:p1",
      "commands",
      "files",
      "terminal",
    ]);
  });

  test("the page's reveals and folds come first, then the person's, then the defaults; drags and weights", () => {
    const arrangement = {
      ...DEFAULT_ARRANGEMENT,
      collapsed: { changes: true, files: false } as Record<SectionKey, boolean>,
      weights: { files: 3 } as Record<SectionKey, number>,
    };
    const session = { devices: [device("p1")] };
    let sections = resolveSections(arrangement, session);
    expect(openOf(sections)).toMatchObject({ changes: false, files: true, "screen:phone:p1": false });
    sections = resolveSections(arrangement, session, { changes: true, "screen:phone:p1": true });
    expect(openOf(sections)).toMatchObject({ changes: true, "screen:phone:p1": true });
    // A phone's reveal that hasn't arrived waits: no section for it.
    expect(keysOf(resolveSections(arrangement, session, { "screen:phone:p9": true }))).not.toContain("screen:phone:p9");
    // Where everything starts folded, only the page's own opens show open.
    sections = resolveSections(arrangement, session, { files: true }, { foldAll: true });
    expect(openOf(sections)).toEqual({
      changes: false,
      "screen:computer": false,
      "screen:phone:p1": false,
      commands: false,
      files: true,
      terminal: false,
    });
    sections = resolveSections(arrangement, session, {}, { weights: { changes: 0.4 } });
    expect(sections.find((s) => s.key === "changes")?.weight).toBe(0.4);
    expect(sections.find((s) => s.key === "files")?.weight).toBe(3);
    expect(sections.find((s) => s.key === "screen:computer")).toMatchObject({ weight: 1.5, min: 160 });
  });

  test("anything unexpected in a stored arrangement gives that part's default; corrupt JSON gives them all", () => {
    for (const raw of [null, "", "{", "[]", '{"v":2,"order":["files"]}', "null"])
      expect(parseArrangement(raw)).toEqual(DEFAULT_ARRANGEMENT);
    expect(
      parseArrangement(
        JSON.stringify({
          v: 1,
          order: ["files", "files", "nope", "screen:phone:p1", "screen:phone:bad id", 3],
          collapsed: { files: true, nope: true, changes: "yes" },
          weights: { files: 999, changes: 0, terminal: "big", "screen:computer": 2 },
          list: 300.4,
          talk: "wide",
        }),
      ),
    ).toEqual({
      v: 1,
      order: ["files", "screen:phone:p1"],
      collapsed: { files: true },
      weights: { files: 50, changes: 0.05, "screen:computer": 2 },
      list: 300,
      talk: null,
    });
  });
});

describe("a session's tabs, pure", () => {
  test("a terminal takes the lowest number no other has", () => {
    expect(nextTerminalNumber({})).toBe(1);
    expect(nextTerminalNumber({ a: "1", b: "2" })).toBe(3);
    expect(nextTerminalNumber({ a: "2", b: 3 })).toBe(1);
    expect(nextTerminalNumber({ a: "1", b: "3" })).toBe(2);
  });

  test("kept tabs: files, terminals with a name their pane takes, captures with their file; corrupt JSON, none", () => {
    for (const raw of [null, "{", '{"v":2}', "[]"])
      expect(parseTabs(raw)).toEqual({ open: [], active: TALK_TAB, names: {}, media: {}, terminalOpen: false });
    const keep = "k0000001";
    const media = capture("f1");
    const tabs = parseTabs(
      JSON.stringify({
        v: 1,
        open: ["src/a.ts", "src/a.ts", `:term:${keep}`, ":term:short", ":capture:f1", ":capture:f2", ":diff:x", ""],
        active: ":capture:f1",
        names: { [keep]: 2, gone: "1" },
        media: { f1: media, f2: { id: "f2", capture: { kind: "audio" } }, f3: capture("f3") },
        terminalOpen: true,
      }),
    );
    expect(tabs).toEqual({
      open: ["src/a.ts", `:term:${keep}`, ":capture:f1"],
      active: ":capture:f1",
      names: { [keep]: "2" },
      media: { f1: media },
      terminalOpen: true,
    });
    // A terminal kept with no number takes the lowest free; a diff or a gone tab on screen gives the conversation.
    const numbered = parseTabs(JSON.stringify({ v: 1, open: [":term:k0000001", ":term:k0000002"], active: ":all" }));
    expect(numbered.names).toEqual({ k0000001: "1", k0000002: "2" });
    expect(numbered.active).toBe(TALK_TAB);
    expect(parseTabs(JSON.stringify({ v: 1, open: [], active: ":talk:m2" })).active).toBe(":talk:m2");
  });
});

describe("the arrangement, as the page keeps it", () => {
  test("the keys: per person and workspace, and per person and session", async () => {
    expect(STORAGE_KEYS.codeLayout).toBe("agentes.code.layout");
    expect(STORAGE_KEYS.codeTabs).toBe("agentes.code.tabs");
    const s = codeSession();
    await mount(s);
    await run(() => L().toggle("files"));
    expect(Object.keys(localStorage).sort()).toEqual([LAYOUT_KEY, tabsKey(s.id)]);
  });

  test("a click opens or folds a section and is written; the page's own reveal opens one and writes nothing", async () => {
    await mount();
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
    await run(() => L().reveal("files"));
    expect(openOf(L().sections).files).toBe(true);
    expect(L().revealed).toEqual({ key: "files", n: 1 });
    await run(() => L().reveal("files"));
    expect(L().revealed).toEqual({ key: "files", n: 2 });
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
    await run(() => L().toggle("changes"));
    expect(openOf(L().sections).changes).toBe(false);
    expect(stored(LAYOUT_KEY)).toEqual({
      v: 1,
      order: ["changes", "screen:computer", "commands", "files", "terminal"],
      collapsed: { changes: true },
      weights: {},
      list: null,
      talk: null,
    });
    // The person folding a section the page revealed: their word wins, and is kept.
    await run(() => L().toggle("files"));
    expect(openOf(L().sections).files).toBe(false);
    expect(stored(LAYOUT_KEY).collapsed).toEqual({ changes: true, files: true });
  });

  test("move and moveBy reorder and are written, with where it landed; nothing moves past the ends", async () => {
    await mount();
    let at = null as ReturnType<CodeLayout["move"]>;
    await run(() => {
      at = L().move("terminal", "changes");
    });
    expect(at).toEqual({ n: 1, total: 5 });
    expect(keysOf(L().sections)).toEqual(["terminal", "changes", "screen:computer", "commands", "files"]);
    expect(stored(LAYOUT_KEY).order).toEqual(["terminal", "changes", "screen:computer", "commands", "files"]);
    await run(() => {
      at = L().moveBy("changes", 1);
    });
    expect(at).toEqual({ n: 3, total: 5 });
    expect(keysOf(L().sections)).toEqual(["terminal", "screen:computer", "changes", "commands", "files"]);
    await run(() => {
      at = L().move("terminal", null);
    });
    expect(keysOf(L().sections)).toEqual(["screen:computer", "changes", "commands", "files", "terminal"]);
    const before = localStorage.getItem(LAYOUT_KEY);
    await run(() => {
      at = L().moveBy("screen:computer", -1);
    });
    expect(at).toEqual({ n: 1, total: 5 });
    expect(localStorage.getItem(LAYOUT_KEY)).toBe(before);
  });

  test("resizePair shows a drag, writes it at its end, keeps the pair's sum, and resetPair puts both back", async () => {
    await mount();
    const weight = (k: SectionKey) => L().sections.find((s) => s.key === k)?.weight;
    await run(() => L().resizePair("changes", "screen:computer", 0.2));
    expect(weight("changes")).toBeCloseTo(0.5);
    expect(weight("screen:computer")).toBeCloseTo(2);
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
    await run(() => L().resizePair("changes", "screen:computer", 0.6, true));
    expect(stored(LAYOUT_KEY).weights).toEqual({ changes: 1.5, "screen:computer": 1 });
    expect((weight("changes") ?? 0) + (weight("screen:computer") ?? 0)).toBeCloseTo(2.5);
    // A share past either end leaves each its least part.
    await run(() => L().resizePair("changes", "screen:computer", 2, true));
    expect(weight("screen:computer")).toBeCloseTo(2.5 * 0.05);
    await run(() => L().resetPair("changes", "screen:computer"));
    expect(stored(LAYOUT_KEY).weights).toEqual({});
    expect(weight("changes")).toBe(1);
  });

  test("collapse all, expand all (the Terminal only where it was opened), and back to the default arrangement", async () => {
    await mount();
    await run(() => L().collapseAll());
    expect(Object.values(openOf(L().sections))).toEqual([false, false, false, false, false]);
    await run(() => L().expandAll());
    expect(openOf(L().sections)).toEqual({
      changes: true,
      "screen:computer": true,
      commands: true,
      files: true,
      terminal: false,
    });
    expect(L().tabs.terminalOpen).toBe(false);
    await run(() => L().move("files", "changes"));
    await run(() => L().talk.commit(700));
    await run(() => L().reset());
    expect(stored(LAYOUT_KEY)).toEqual({ ...DEFAULT_ARRANGEMENT, talk: 700 });
    expect(keysOf(L().sections)).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);
  });

  test("another session's phones keep their places in storage; this session's new phone goes after the last screen", async () => {
    const seed = {
      v: 1,
      order: ["changes", "screen:computer", "screen:phone:other", "files", "terminal"],
      collapsed: { "screen:phone:other": false },
      weights: { "screen:phone:other": 2 },
      list: null,
      talk: null,
    };
    await mount(codeSession(), { [LAYOUT_KEY]: JSON.stringify(seed) });
    expect(keysOf(L().sections)).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);
    await run(() => L().toggle("files"));
    // A section new since it was stored gets its place after the one before it; the other phone keeps its own.
    expect(stored(LAYOUT_KEY)).toMatchObject({
      order: ["changes", "screen:computer", "commands", "screen:phone:other", "files", "terminal"],
      collapsed: { "screen:phone:other": false, files: false },
      weights: { "screen:phone:other": 2 },
    });
    // A phone comes into this session (someone else added it): after the last screen, folded.
    await run(() =>
      probe.setSession(codeSession({ devices: [device("p1", { addedBy: { type: "agent", id: "a" } })] })),
    );
    expect(keysOf(L().sections)).toEqual([
      "changes",
      "screen:computer",
      "screen:phone:p1",
      "commands",
      "files",
      "terminal",
    ]);
    expect(openOf(L().sections)["screen:phone:p1"]).toBe(false);
  });

  test("a reveal for a phone not in the session yet waits for it, and opens it when it comes", async () => {
    await mount();
    await run(() => L().reveal(phoneSectionKey("p2")));
    expect(keysOf(L().sections)).not.toContain("screen:phone:p2");
    await run(() => probe.setSession(codeSession({ devices: [device("p2")] })));
    expect(openOf(L().sections)["screen:phone:p2"]).toBe(true);
    expect(L().revealed?.key).toBe("screen:phone:p2");
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });

  test("the widths: shown while dragged, kept in bounds when let go, back to the default on reset", async () => {
    await mount();
    expect(L().talk.size).toBe(620);
    expect(probe.list?.size).toBe(296);
    await run(() => L().talk.set(700));
    expect(L().talk.size).toBe(700);
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
    await run(() => L().talk.commit(5000));
    await run(() => probe.list?.commit(100));
    expect(L().talk.size).toBe(1100);
    expect(probe.list?.size).toBe(220);
    expect(stored(LAYOUT_KEY)).toMatchObject({ talk: 1100, list: 220 });
    await run(() => L().talk.reset());
    expect(L().talk.size).toBe(620);
    expect(stored(LAYOUT_KEY)).toMatchObject({ talk: null, list: 220 });
  });

  test("another window's arrangement moves this one's sections and widths, never its tabs", async () => {
    const s = codeSession();
    await mount(s);
    await run(() => L().tabs.openFile("src/a.ts"));
    localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify({
        v: 1,
        order: ["terminal", "files", "changes", "screen:computer"],
        collapsed: { files: false },
        weights: {},
        list: 400,
        talk: 800,
      }),
    );
    localStorage.setItem(tabsKey(s.id), JSON.stringify({ v: 1, open: ["src/b.ts"], active: "src/b.ts" }));
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: tabsKey(s.id) }));
      window.dispatchEvent(new StorageEvent("storage", { key: LAYOUT_KEY }));
    });
    expect(keysOf(L().sections)).toEqual(["terminal", "files", "changes", "screen:computer", "commands"]);
    expect(openOf(L().sections).files).toBe(true);
    expect(L().talk.size).toBe(800);
    expect(probe.list?.size).toBe(400);
    expect(L().tabs.open).toEqual(["src/a.ts"]);
    expect(L().tabs.active).toBe("src/a.ts");
    // Another key's change is no news to the page.
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...DEFAULT_ARRANGEMENT, talk: 400 }));
    await act(async () => void window.dispatchEvent(new StorageEvent("storage", { key: "agentes.theme" })));
    expect(L().talk.size).toBe(800);
  });

  test("the old keys are ignored, and corrupt JSON gives the defaults", async () => {
    const s = codeSession();
    await mount(s, {
      "code:talkWidth": "900",
      "code:listWidth": "400",
      [`code:tabs:${s.id}`]: JSON.stringify({ open: ["src/a.ts"], active: "src/a.ts" }),
      "code:terminal": "1",
      [LAYOUT_KEY]: "{",
      [tabsKey(s.id)]: "{oops",
    });
    expect(L().talk.size).toBe(620);
    expect(probe.list?.size).toBe(296);
    expect(keysOf(L().sections)).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);
    expect(L().tabs.open).toEqual([]);
    expect(L().tabs.active).toBe(TALK_TAB);
    expect(L().tabs.terminalOpen).toBe(false);
    // The old keys stay as they were: nothing reads or moves them.
    expect(localStorage.getItem("code:talkWidth")).toBe("900");
  });

  test("in a phone's narrow window every section starts folded, and nothing is written for it", async () => {
    spyOn(window, "matchMedia").mockImplementation(
      (q: string) =>
        ({
          matches: q === "(max-width: 640px)",
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }) as unknown as MediaQueryList,
    );
    await mount();
    expect(Object.values(openOf(L().sections))).toEqual([false, false, false, false, false]);
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
    // What the person opens there stays open; the rest stays folded.
    await run(() => L().setExpanded("files", true));
    expect(openOf(L().sections)).toEqual({
      changes: false,
      "screen:computer": false,
      commands: false,
      files: true,
      terminal: false,
    });
  });
});

describe("the session's tabs, as the page keeps them", () => {
  test("files, terminals and captures are kept for the session; diffs are not", async () => {
    const s = codeSession();
    await mount(s);
    await run(() => L().tabs.openFile("src/a.ts"));
    let first = "";
    await run(() => {
      first = L().tabs.openTerminal();
    });
    await run(() => L().tabs.openMedia(capture("f1")));
    await run(() => L().tabs.openDiff({ kind: "all" }));
    expect(L().tabs.open).toEqual(["src/a.ts", first, ":capture:f1", ":all"]);
    expect(L().tabs.active).toBe(":all");
    expect(stored(tabsKey(s.id))).toEqual({
      v: 1,
      open: ["src/a.ts", first, ":capture:f1"],
      active: TALK_TAB,
      names: { [terminalTabKeep(first)]: "1" },
      media: { f1: capture("f1") },
      terminalOpen: false,
    });
  });

  test("terminal numbers are the lowest free, and stay through a close and a reload", async () => {
    const s = codeSession();
    await mount(s);
    const opened: string[] = [];
    for (let i = 0; i < 3; i++)
      await run(() => {
        opened.push(L().tabs.openTerminal());
      });
    const [one, two, three] = opened as [string, string, string];
    const n = (key: string) => L().tabs.names[terminalTabKeep(key)];
    expect([n(one), n(two), n(three)]).toEqual(["1", "2", "3"]);
    await run(() => L().tabs.close(one));
    expect(n(two)).toBe("2");
    expect(n(three)).toBe("3");
    let four = "";
    await run(() => {
      four = L().tabs.openTerminal();
    });
    expect(n(four)).toBe("1");
    // Closing the tab on screen shows the one after it, else the one before.
    expect(L().tabs.active).toBe(four);
    await run(() => L().tabs.close(four));
    expect(L().tabs.active).toBe(three);
    cleanup();
    await renderPage(<Probe initial={s} />, { api: createFakeApi(seedState()), org: true });
    expect(L().tabs.open).toEqual([two, three]);
    expect([n(two), n(three)]).toEqual(["2", "3"]);
  });

  test("a tab with a file not saved asks before it closes; sure, it closes", async () => {
    await mount();
    await run(() => L().tabs.openFile("src/a.ts"));
    await run(() => L().tabs.openFile("src/b.ts"));
    await run(() => L().tabs.setDirty("src/a.ts", true));
    await run(() => L().tabs.close("src/a.ts"));
    expect(L().tabs.asking).toBe("src/a.ts");
    expect(L().tabs.active).toBe("src/a.ts");
    expect(L().tabs.open).toContain("src/a.ts");
    await run(() => L().tabs.stay());
    expect(L().tabs.asking).toBeNull();
    await run(() => L().tabs.close("src/a.ts", true));
    expect(L().tabs.open).toEqual(["src/b.ts"]);
    expect(L().tabs.dirty.size).toBe(0);
  });

  test("the Terminal's opening is per session, and a closed session's tabs are forgotten", async () => {
    const s1 = codeSession();
    const s2 = codeSession({ id: "0193f1a2-7b3c-7d4e-8f90-00000000002b" });
    await mount(s1);
    await run(() => L().setExpanded("terminal", true));
    expect(L().tabs.terminalOpen).toBe(true);
    expect(openOf(L().sections).terminal).toBe(true);
    await run(() => probe.setSession(s2));
    expect(L().tabs.terminalOpen).toBe(false);
    expect(openOf(L().sections).terminal).toBe(false);
    await run(() => probe.setSession(s1));
    expect(L().tabs.terminalOpen).toBe(true);
    expect(stored(tabsKey(s1.id)).terminalOpen).toBe(true);
    await run(() => L().tabs.forget());
    expect(localStorage.getItem(tabsKey(s1.id))).toBeNull();
    // Nothing more is written for it, whatever the page does on its way out.
    await run(() => L().tabs.openFile("src/a.ts"));
    expect(localStorage.getItem(tabsKey(s1.id))).toBeNull();
  });
});

describe("the session panel", () => {
  test("one object for the page's life, across renders and sessions", async () => {
    await mount();
    const panel = probe.panel;
    await run(() => L().toggle("files"));
    await run(() => probe.setSession(codeSession({ id: "0193f1a2-7b3c-7d4e-8f90-00000000002b" })));
    expect(probe.panel).toBe(panel);
  });

  test("show() brings the computer into view, opening it for this page only; showPhone() a phone; openMedia() a tab", async () => {
    const s = codeSession({ devices: [device("p1")] });
    await mount(s, {
      [LAYOUT_KEY]: JSON.stringify({ ...DEFAULT_ARRANGEMENT, collapsed: { "screen:computer": true } }),
    });
    const before = localStorage.getItem(LAYOUT_KEY);
    expect(openOf(L().sections)["screen:computer"]).toBe(false);
    await run(() => probe.panel?.show());
    expect(openOf(L().sections)["screen:computer"]).toBe(true);
    expect(L().revealed?.key).toBe("screen:computer");
    await run(() => probe.panel?.showPhone("p1"));
    expect(openOf(L().sections)["screen:phone:p1"]).toBe(true);
    expect(L().revealed?.key).toBe("screen:phone:p1");
    expect(localStorage.getItem(LAYOUT_KEY)).toBe(before);
    await run(() => probe.panel?.openMedia(capture("f1", "screenshot")));
    expect(L().tabs.open).toEqual([":capture:f1"]);
    expect(L().tabs.active).toBe(":capture:f1");
    expect(L().tabs.media.f1?.capture.kind).toBe("screenshot");
    // Opened again: the same tab, on screen.
    await run(() => L().tabs.show(TALK_TAB));
    await run(() => probe.panel?.openMedia(capture("f1", "screenshot")));
    expect(L().tabs.open).toEqual([":capture:f1"]);
    expect(L().tabs.active).toBe(":capture:f1");
  });

  test("a click on a card's line ('See on Screen') calls show() with no argument", async () => {
    const show = mock((..._args: unknown[]) => {});
    const panel: SessionPanel = { show, showPhone: () => {}, openMedia: () => {}, front: () => {} };
    const { services } = await renderPage(
      <ScreenPanelContext.Provider value={panel}>
        <ScreenLine icon="computer" text="Opened example.com" detail="example.com" onShow={panel.show} />
      </ScreenPanelContext.Provider>,
      { api: createFakeApi(seedState()) },
    );
    const line = screen().getByRole("button", { name: new RegExp(services.i18n.t("codeSessions.screenLine.show")) });
    fireEvent.click(line);
    expect(show.mock.calls).toEqual([[]]);
    // Where it is, in the line's tip: never spelled out on it.
    expect(line.querySelector(".ac-tools__target")).toBeNull();
    expect(line.getAttribute("aria-description")).toBe("example.com");
  });
});
