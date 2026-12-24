import { describe, expect, test } from "bun:test";
import {
  type BrowserHandoff,
  controlledBy,
  handoffIsMine,
  heldTakeoversHere,
  type LiveRun,
  machineProfiles,
} from "@agenteschat/client";
import { sortWaiting, waitingCardOf } from "../../src/features/activity/logic";
import {
  browserGranted,
  cardStateOf,
  framesWanted,
  isShut,
  keyPastDraft,
  type PageGap,
  pageNoteOf,
  skyBehind,
  stepIcon,
  touchOnPage,
  waitsForPage,
} from "../../src/features/browser/logic";
import { type Row, withLiveRows } from "../../src/features/chat/screen/rows";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";
import { handoffHref, hrefForPush, hrefFromUrl, notificationHref } from "../../src/features/links/logic";
import { readPushData } from "../../src/lib/push-payload";
import { notification } from "./fixtures";

describe("the help request card", () => {
  test("its state: waiting, me in control, someone else, or how it ended", () => {
    expect(cardStateOf({ status: "pending", controllerUserId: null }, "u1")).toBe("waiting");
    expect(cardStateOf({ status: "active", controllerUserId: "u1" }, "u1")).toBe("mine");
    expect(cardStateOf({ status: "active", controllerUserId: "u2" }, "u1")).toBe("helping");
    expect(cardStateOf({ status: "active", controllerUserId: "u2" }, null)).toBe("helping");
    expect(cardStateOf({ status: "done", controllerUserId: "u1" }, "u1")).toBe("done");
    expect(cardStateOf({ status: "expired", controllerUserId: null }, "u1")).toBe("expired");
  });
});

describe("whose help request it is", () => {
  const asked = (requestedForUserId: string | null, screen?: "browser" | "desktop") => ({ requestedForUserId, screen });
  const member = { permissions: ["own_browsers"] };
  const browsers = { permissions: ["own_browsers", "control_browsers"] };
  const computers = { permissions: ["own_browsers", "own_computers", "control_browsers", "control_computers"] };

  test("the person it was asked of and the agent's responsible person, not everyone else", () => {
    expect(handoffIsMine(asked("me"), "me", "owner", member)).toBe(true);
    expect(handoffIsMine(asked("someone"), "me", "me", member)).toBe(true);
    expect(handoffIsMine(asked("someone"), "me", "owner", member)).toBe(false);
  });

  test("an admin isn't called for one asked of someone else", () => {
    expect(handoffIsMine(asked("someone"), "me", "owner", browsers)).toBe(false);
  });

  test("asked of no one in particular: only who may control every agent's screen", () => {
    expect(handoffIsMine(asked(null), "me", null, browsers)).toBe(true);
    expect(handoffIsMine(asked(null), "me", null, member)).toBe(false);
    expect(handoffIsMine(asked(null, "desktop"), "me", null, browsers)).toBe(false);
    expect(handoffIsMine(asked(null, "desktop"), "me", null, computers)).toBe(true);
  });

  test("whose roles don't give them that screen: none, not even their own agent's", () => {
    expect(handoffIsMine(asked("me"), "me", "me", { permissions: [] })).toBe(false);
    expect(handoffIsMine(asked("me", "desktop"), "me", "me", member)).toBe(false);
  });
});

describe("the browser card", () => {
  test("each step of its history has an icon; one it doesn't know is the browser's", () => {
    expect(stepIcon("browser_open")).toBe("globe");
    expect(stepIcon("mcp__agentes__browser_click")).toBe("right");
    expect(stepIcon("browser_something_new")).toBe("globe");
    expect(stepIcon("constructor")).toBe("globe");
  });
});

describe("the card's browser frames next to the agent's screen (ADR 0058 §7)", () => {
  const base = { watching: true, profile: false, holding: false, settled: true, desktop: false };

  test("watches the frames when the screen isn't shown", () => {
    expect(framesWanted(base)).toBe(true);
    expect(framesWanted({ ...base, watching: false })).toBe(false);
    expect(framesWanted({ ...base, watching: false, profile: true })).toBe(true);
  });

  test("watches no frames while it shows the screen, nor before the screen's status answers", () => {
    expect(framesWanted({ ...base, desktop: true })).toBe(false);
    expect(framesWanted({ ...base, settled: false })).toBe(false);
  });

  test("whoever holds the browser always watches: their watch keeps their control", () => {
    expect(framesWanted({ ...base, holding: true, desktop: true })).toBe(true);
    expect(framesWanted({ ...base, holding: true, settled: false })).toBe(true);
  });
});

describe("the page box with no page to show", () => {
  test("a closed browser has no words or spinner: its sky, and the button that opens it", () => {
    expect(pageNoteOf("closed", false, false)).toEqual({ say: "closed", spin: false, help: null });
    expect(isShut("closed") && isShut("ended")).toBe(true);
    expect(isShut(null) || isShut("offline")).toBe(false);
  });

  test("someone else in control: the screen stays theirs", () => {
    expect(pageNoteOf(null, true, false)).toEqual({ say: "hidden", spin: false, help: null });
    // A reason to show nothing at all wins over who holds it.
    expect(pageNoteOf("offline", true, false)).toEqual({ say: "offline", spin: false, help: null });
    // A closed browser is held until a frame, and no frame reaches a hidden view: who holds it is what it says.
    expect(pageNoteOf("closed", true, false)).toEqual({ say: "hidden", spin: false, help: null });
    expect(pageNoteOf("ended", true, false)).toEqual({ say: "hidden", spin: false, help: null });
  });

  test("opening and reconnecting spin; the person in control hears the 2-minute grace", () => {
    expect(pageNoteOf(null, false, false)).toEqual({ say: "starting", spin: true, help: null });
    expect(pageNoteOf("reconnecting", false, true)).toEqual({ say: "reconnecting", spin: true, help: "grace" });
    expect(pageNoteOf("reconnecting", false, false)).toEqual({ say: "reconnecting", spin: true, help: null });
    for (const gap of ["offline", "no_computer", "unavailable", "forbidden", "ended"] as const)
      expect(pageNoteOf(gap, false, false)).toEqual({ say: gap, spin: false, help: null });
  });

  test("a closed, ended or offline browser shows the agent's sky behind its words; a page on its way doesn't", () => {
    for (const gap of ["closed", "ended", "offline"] as const)
      expect(skyBehind(pageNoteOf(gap, false, false))).toBe(true);
    for (const gap of [null, "reconnecting", "no_computer", "unavailable", "forbidden"] as const)
      expect(skyBehind(pageNoteOf(gap, false, false))).toBe(false);
    // Someone else in control: their screen stays theirs, no sky.
    expect(skyBehind(pageNoteOf("closed", true, false))).toBe(false);
  });

  test("opening, reconnecting or not available for too long says it couldn't open, with Try again; nothing else does", () => {
    for (const gap of [null, "reconnecting", "unavailable"] as const) {
      expect(pageNoteOf(gap, false, true, true)).toEqual({ say: "stuck", spin: false, help: "stuckHelp" });
      expect(waitsForPage(gap)).toBe(true);
    }
    // What waiting can't change keeps its own words, and a page someone else holds stays theirs.
    for (const gap of ["closed", "offline", "no_computer", "forbidden", "ended", "tooMany"] as const) {
      expect(pageNoteOf(gap, false, false, true).say).toBe(gap);
      expect(waitsForPage(gap)).toBe(false);
    }
    expect(pageNoteOf(null, true, false, true).say).toBe("hidden");
    expect(skyBehind(pageNoteOf(null, false, false, true))).toBe(false);
  });

  test("a profile's browser that didn't answer says so at once, with Try again; a hidden page keeps its words", () => {
    expect(pageNoteOf("unavailable", false, true, false, true)).toEqual({
      say: "noAnswer",
      spin: false,
      help: "stuckHelp",
    });
    expect(pageNoteOf("unavailable", false, true, true, true).say).toBe("noAnswer");
    expect(pageNoteOf("unavailable", true, false, false, true).say).toBe("unavailable");
  });

  test("every reason has its words in both languages (the key is built from the reason); a closed one has none", () => {
    const reasons: (Exclude<PageGap, "closed" | "ended" | "blocked"> | "stuck" | "noAnswer")[] = [
      "reconnecting",
      "offline",
      "no_computer",
      "unavailable",
      "forbidden",
      "tooMany",
      "stuck",
      "noAnswer",
    ];
    for (const keys of [featureKeysPtBR, featureKeysEn]) {
      const words = keys.browser.live.unavailable as Record<string, string>;
      for (const r of reasons) for (const g of ["F", "M"]) expect(words[`${r}${g}`]).toBeTruthy();
      for (const r of ["closed", "ended"]) for (const g of ["F", "M"]) expect(words[`${r}${g}`]).toBeUndefined();
      const live = keys.browser.live as Record<string, unknown>;
      for (const g of ["F", "M"]) expect(live[`stuckHelp${g}`]).toBeTruthy();
    }
    expect(featureKeysPtBR.browser.live.unavailable.stuckF).toBe("Não deu para abrir o navegador da {{name}}.");
    expect(featureKeysEn.browser.live.stuckHelpM).toBe("Try again restarts the browser. Logins stay saved.");
  });
});

describe("whether the agent may use its browser", () => {
  test("only for an agent granted its browser (all tools doesn't cover it)", () => {
    const access = (state: "granted" | "inherited" | "denied" | "off") => ({
      builtins: [{ scope: "browser:use", label: "Navegador", state, tools: [] }],
    });
    expect(browserGranted(access("granted"))).toBe(true);
    expect(browserGranted(access("inherited"))).toBe(false);
    expect(browserGranted(access("off"))).toBe(false);
    expect(browserGranted({ builtins: [] })).toBe(false);
    expect(browserGranted(undefined)).toBe(false);
  });
});

describe("where a browser request opens", () => {
  test("the push opens its conversation with the card in control", () => {
    const data = readPushData({ orgId: "o1", kind: "browser_handoff", channelId: "c1", handoffId: "h1" });
    expect(data.handoffId).toBe("h1");
    expect(hrefForPush(data)).toBe("/chat/c1?handoff=h1");
    expect(hrefForPush({ kind: "browser_handoff", channelId: "c1", threadId: "t1", handoffId: "h1" })).toBe(
      "/chat/c1?thread=t1&handoff=h1",
    );
    // Without the conversation, the bare route finds it.
    expect(hrefForPush({ kind: "browser_handoff", handoffId: "h1" })).toBe("/handoff/h1");
    // Another kind with a stray handoffId still opens its conversation.
    expect(hrefForPush({ kind: "mention", channelId: "c1", handoffId: "h1" })).toBe("/chat/c1?end=1");
  });

  test("the deep links and the inbox item", () => {
    expect(hrefFromUrl("agenteschat://handoff/h1")).toBe("/handoff/h1");
    expect(hrefFromUrl("agenteschat://chat/c1?handoff=h1")).toBe("/chat/c1?handoff=h1");
    expect(handoffHref("h1", "c1", "c1")).toBe("/chat/c1?handoff=h1");
    const n = notification({
      id: "n1",
      kind: "browser_handoff",
      waiting: true,
      source: { channelId: "c1", handoffId: "h1" },
    });
    expect(notificationHref(n)).toBe("/chat/c1?handoff=h1");
  });

  test("one sent to someone who can't open its conversation opens the agent's computer", () => {
    const n = notification({
      id: "n1",
      kind: "browser_handoff",
      waiting: true,
      source: { handoffId: "h1", agentId: "a1" },
    });
    expect(notificationHref(n)).toBe("/computer/a1");
    // In my DM with the agent: that DM, the card in control.
    expect(notificationHref({ ...n, source: { dmId: "d1", handoffId: "h1", agentId: "a1" } })).toBe(
      "/chat/d1?handoff=h1",
    );
  });

  test("it is a waiting card that opens, and it comes first", () => {
    const n = notification({
      id: "n1",
      kind: "browser_handoff",
      waiting: true,
      latest: { text: "Entrar no painel", expiresAt: "2026-10-19T12:10:00.000Z" },
    });
    expect(waitingCardOf(n)).toEqual({
      kind: "browser",
      title: "Entrar no painel",
      expiresAt: "2026-10-19T12:10:00.000Z",
      action: "open",
    });
    const q = notification({ id: "n2", kind: "agent_question", waiting: true });
    expect(sortWaiting([q, n]).map((x) => x.id)).toEqual(["n1", "n2"]);
  });
});

describe("a take over held in the conversation (the card outlives the run's live row)", () => {
  const takeover: BrowserHandoff = {
    id: "t1",
    agentId: "a1",
    runId: "r1",
    machineId: "m1",
    kind: "takeover",
    instructions: "",
    status: "active",
    requestedForUserId: null,
    controllerUserId: "u1",
    note: null,
    expiresAt: null,
    createdAt: "2026-10-19T12:00:00.000Z",
    resolvedAt: null,
  };
  const here = { runIds: new Set(["r1"]), drawnAgents: new Set<string>() };

  test("an open take over of a run of this conversation gets its row; others don't", () => {
    expect(heldTakeoversHere([takeover, null, undefined], here)).toEqual([takeover]);
    // Another conversation's run, an ended one, or the agent's own request (its message is its card).
    expect(heldTakeoversHere([{ ...takeover, runId: "r9" }], here)).toEqual([]);
    expect(heldTakeoversHere([{ ...takeover, status: "done" }], here)).toEqual([]);
    expect(heldTakeoversHere([{ ...takeover, kind: "ask" }], here)).toEqual([]);
    expect(heldTakeoversHere([{ ...takeover, runId: null }], here)).toEqual([]);
  });

  test("not while the run's live browser row still draws it, and one per agent", () => {
    expect(heldTakeoversHere([takeover], { ...here, drawnAgents: new Set(["a1"]) })).toEqual([]);
    expect(heldTakeoversHere([takeover, { ...takeover, id: "t2" }], here)).toHaveLength(1);
  });

  test("in control: only the person holding it", () => {
    expect(controlledBy(takeover, "u1")).toBe(true);
    expect(controlledBy(takeover, "u2")).toBe(false);
    expect(controlledBy({ ...takeover, status: "pending" }, "u1")).toBe(false);
  });
});

describe("the phone keyboard past the typing field", () => {
  test("Backspace on an empty draft deletes there; with a draft it only edits the draft", () => {
    expect(keyPastDraft("", "Backspace")).toBe("Backspace");
    expect(keyPastDraft("a", "Backspace")).toBeNull();
  });

  test("Return on an empty draft is Enter there; letters never pass", () => {
    expect(keyPastDraft("", "Enter")).toBe("Enter");
    expect(keyPastDraft("oi", "Enter")).toBeNull();
    expect(keyPastDraft("", "a")).toBeNull();
  });
});

describe("fingers on the page in control (ADR 0040 §14)", () => {
  // A 1280×720 page in the card's 16:10 box (320×200): drawn 320×180, with 10 px of band above and below.
  const meta = { deviceWidth: 1280, deviceHeight: 720 };
  const box = { width: 320, height: 200 };

  test("where a finger lands on the page: the band around the picture is off it, a drag past it stays at its edge", () => {
    expect(touchOnPage({ x: 160, y: 100 }, box, meta, false)).toEqual({ x: 640, y: 360 });
    expect(touchOnPage({ x: 160, y: 5 }, box, meta, false)).toBeNull();
    expect(touchOnPage({ x: 160, y: 5 }, box, meta, true)).toEqual({ x: 640, y: 0 });
    expect(touchOnPage({ x: 400, y: 195 }, box, meta, true)).toEqual({ x: 1280, y: 720 });
  });
});

test("the computer's screen lists its browser profiles only on a single-mode computer, never the Cloud's", () => {
  const p = { createdAt: "", agentIds: ["ada"], holder: null, lastUsedAt: null };
  const profiles = [
    { ...p, id: "p1", machineId: "m1", name: "Empresa A" },
    { ...p, id: "p2", machineId: "m2", name: "Empresa B" },
  ];
  expect(machineProfiles(profiles, { id: "m1", mode: "single" }).map((x) => x.name)).toEqual(["Empresa A"]);
  // An older server says no mode: single.
  expect(machineProfiles(profiles, { id: "m2" }).map((x) => x.name)).toEqual(["Empresa B"]);
  expect(machineProfiles(profiles, { id: "m1", mode: "system" })).toEqual([]);
  // The Cloud's computer still being prepared: no hello yet, so its view says single, but it's managed.
  expect(machineProfiles(profiles, { id: "m1", mode: "single", kind: "managed" })).toEqual([]);
});

describe("the browser card in the conversation", () => {
  test("it stays where it showed: a message sent while the agent browses goes under it", () => {
    const message = (id: string, createdAt: string) =>
      ({ kind: "message", key: id, grouped: false, message: { id, createdAt } }) as unknown as Row;
    const run = {
      runId: "r1",
      agentId: "a1",
      triggerMessageId: "ask",
      work: [
        { kind: "call", id: "c1", tool: "browser_open", running: true, since: Date.parse("2026-12-04T10:00:10Z") },
      ],
    } as unknown as LiveRun;
    const rows = [message("ask", "2026-12-04T10:00:00Z"), message("also", "2026-12-04T10:00:30Z")];
    const card: Row = { kind: "browser", key: "browser-a1", run };
    const wait = { kind: "wait", key: "wait-r2" } as unknown as Row;
    expect(withLiveRows(rows, [card, wait]).map((r) => r.key)).toEqual(["ask", "browser-a1", "also", "wait-r2"]);
    // Nothing sent since it showed: at the end, as before.
    expect(withLiveRows(rows.slice(0, 1), [card]).map((r) => r.key)).toEqual(["ask", "browser-a1"]);
    // The same person's run is cut by the card: the row under it shows their face and name again.
    const run2 = [
      { ...rows[0], continued: true },
      { ...rows[1], grouped: true },
    ] as Row[];
    const [ask, , also] = withLiveRows(run2, [card]) as Extract<Row, { kind: "message" }>[];
    expect([ask?.continued, also?.grouped]).toEqual([false, false]);
  });
});
