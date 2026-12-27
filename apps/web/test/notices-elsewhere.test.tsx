import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ISLAND_LIFE_MS } from "@agenteschat/client/lib/island";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { NEWS_AN_HOUR, NOTICE_GAP_MS } from "@/lib/desktop";
import { island } from "@/lib/island";
import { createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/** What reaches me in a workspace of mine that isn't on screen (ADR 0071). */

const NORTH = "00000000-0000-4000-8000-0000000000bb";
const NOTICE = "00000000-0000-4000-8000-0000000000c1";
const win = () => window as { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
let asked: { kind: string; title?: string; body?: string; path?: string; ring?: boolean }[] = [];
let played: SoundName[] = [];
/** Each test starts more than an hour after the notifications of the one before. */
let clock = Date.now();
let focus: ReturnType<typeof spyOn<Document, "hasFocus">>;

beforeEach(() => {
  focus = spyOn(document, "hasFocus").mockReturnValue(false);
  asked = [];
  played = [];
  setSoundPlayer((name) => played.push(name));
  win().__agentesDesktop = { version: "9.9.9", platform: "mac" };
  win().__TAURI_INTERNALS__ = {
    invoke: async (command: string, { request }: { request: { kind: string } }) => {
      if (command === "this_mac") asked.push(request);
      return {};
    },
  };
});
afterEach(async () => {
  // In front again, nothing waits its turn for the next test.
  focus.mockReturnValue(true);
  await wait(2 * NOTICE_GAP_MS);
  cleanup();
  jest.useRealTimers();
  focus.mockRestore();
  island.clear();
  setSoundPlayer(null);
  await settle();
  delete win().__agentesDesktop;
  delete win().__TAURI_INTERNALS__;
});
const notified = () => asked.filter((r) => r.kind === "notify");
const titles = () => notified().map((r) => r.title?.split(" · ")[0]);
const wait = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
/** `settle` with the test's own clock. */
const flush = async (times: number) => {
  for (let i = 0; i < times; i++) await wait(0);
};

const notice = (more: object = {}) => ({
  type: "notice.elsewhere",
  orgId: NORTH,
  orgName: "Northwind",
  notificationId: NOTICE,
  at: "2026-12-26T10:00:00.000Z",
  kind: "approval",
  waiting: true,
  title: "Atlas pede sua aprovação",
  body: "Publicar a página de preços",
  ...more,
});

async function open() {
  const state = seedState();
  state.me?.organizations.push({ id: NORTH, name: "Northwind", role: "member", showActivity: true });
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  await settle(4);
  clock += 10_000_000;
  jest.useFakeTimers({ now: clock });
  const says = async (event: object) => {
    await act(async () => socket.push({ type: "event", scope: "user", event }));
    await flush(4);
  };
  return { r, says };
}

/** The same news from the workspace on screen. */
const own = (kind: string, waiting = false, more: object = {}) => ({
  type: "notification.upserted",
  alert: true,
  notification: {
    id: crypto.randomUUID(),
    kind,
    waiting,
    actors: [],
    count: 1,
    source: {},
    latest: { text: "x" },
    readAt: null,
    doneAt: null,
    snoozedUntil: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...more,
  },
});

test("the desktop app notifies it once, named after its workspace, and its click opens it there", async () => {
  const { says } = await open();
  await says(notice());
  await says(notice());
  expect(notified()).toEqual([
    {
      kind: "notify",
      title: "Atlas pede sua aprovação · Northwind",
      body: "Publicar a página de preços",
      path: `/org/${NORTH}/notifications?open=${NOTICE}`,
    },
  ]);
  expect(played).toEqual(["attention"]);
  // Said again later, a reminder is news.
  await says(notice({ at: "2026-12-27T10:00:00.000Z" }));
  await wait(NOTICE_GAP_MS);
  expect(notified()).toHaveLength(2);
});

test("the desktop app notifies of another workspace what it notifies of this one, and the island shows the rest", async () => {
  const { says } = await open();
  const told = async (event: object) => {
    const before = notified().length;
    await says(event);
    await wait(NOTICE_GAP_MS);
    return notified().length > before;
  };
  const kinds = ["mention", "agent_reply", "run_failed", "reaction", "machine_connected", "agent_unreached"];
  const both: [string, boolean, boolean][] = [];
  for (const kind of [...kinds, "widget_alert", "call_missed", "issue_assigned"]) {
    const here = await told(own(kind));
    both.push([kind, here, await told(notice({ kind, waiting: false, notificationId: crypto.randomUUID() }))]);
  }
  expect(both).toEqual([
    ["mention", true, true],
    ["agent_reply", true, true],
    ["run_failed", true, true],
    ["reaction", false, false],
    ["machine_connected", false, false],
    ["agent_unreached", false, false],
    ["widget_alert", false, false],
    ["call_missed", true, true],
    ["issue_assigned", false, false],
  ]);
  expect(await told(notice({ kind: "issue_status", notificationId: crypto.randomUUID() }))).toBe(true);
  await says(notice({ kind: "reaction", waiting: false, notificationId: "quiet" }));
  expect(island.get().items.map((i) => i.n.id)).toContain("quiet");
});

test("a phone of mine in use there has the notification's Stop, as here; a computer in use has none", async () => {
  const { says } = await open();
  await says(notice({ kind: "device.in_use", waiting: false, title: "Lia está usando Pixel 8" }));
  expect(notified()).toEqual([]);
  await says(notice({ kind: "device.in_use", waiting: false, at: "2026-12-26T10:01:00.000Z", phoneId: "phone-1" }));
  expect(notified()).toMatchObject([{ orgId: NORTH, phoneId: "phone-1" }]);
});

test("the app drops what comes too close, so each waits its turn: this workspace's and what waits on me first", async () => {
  const { says } = await open();
  const there = (title: string, waiting = false) =>
    says(notice({ title, waiting, kind: waiting ? "approval" : "agent_reply", notificationId: crypto.randomUUID() }));
  await there("first");
  await there("news");
  await there("waits", true);
  await says(own("approval", true));
  expect(titles()).toEqual(["first"]);
  await wait(NOTICE_GAP_MS - 200);
  expect(titles()).toEqual(["first"]);
  await wait(200);
  expect(titles()).toEqual(["first", "waits"]);
  // A call's skips the line, and the app counts the next one from it.
  await says(ringing());
  expect(titles()).toEqual(["first", "waits", "Noor está ligando"]);
  await wait(NOTICE_GAP_MS);
  await wait(NOTICE_GAP_MS);
  expect(titles().slice(3)).toEqual([expect.stringMatching(/aprova/i), "news"]);
});

test("a burst longer than ten in line loses its last news, never what waits on me", async () => {
  const { says } = await open();
  const names = Array.from({ length: 13 }, (_, i) => `news ${i}`);
  for (const title of names)
    await says(notice({ title, waiting: false, kind: "agent_reply", notificationId: crypto.randomUUID() }));
  await says(notice({ title: "waits" }));
  for (let i = 0; i < 14; i++) await wait(NOTICE_GAP_MS);
  expect(titles()).toEqual(["news 0", "waits", ...names.slice(1, 10)]);
});

test("busy workspaces leave room in the app's hour for what is for me, and for this workspace", async () => {
  const { says } = await open();
  const there = async (kind: string, title: string) => {
    await says(notice({ kind, title, waiting: kind === "approval", notificationId: crypto.randomUUID() }));
    await wait(NOTICE_GAP_MS);
  };
  for (let i = 0; i < 2 * NEWS_AN_HOUR; i++) await there("agent_reply", `news ${i}`);
  expect(titles()).toHaveLength(NEWS_AN_HOUR);
  for (const kind of ["approval", "dm", "mention", "call_missed"]) await there(kind, kind);
  await says(own("agent_reply"));
  await wait(NOTICE_GAP_MS);
  expect(titles().slice(NEWS_AN_HOUR)).toEqual([
    "approval",
    "dm",
    "mention",
    "call_missed",
    expect.stringMatching(/respondeu/i),
  ]);
  // An hour later there is room for news again.
  await wait(3600_000);
  await there("agent_reply", "later");
  expect(titles().at(-1)).toBe("later");
});

test("back in the window, what still waited its turn goes: none comes after they leave again", async () => {
  const { says } = await open();
  await says(notice({ title: "first" }));
  await says(notice({ title: "second", notificationId: crypto.randomUUID() }));
  focus.mockReturnValue(true);
  await wait(NOTICE_GAP_MS);
  focus.mockReturnValue(false);
  await wait(4 * NOTICE_GAP_MS);
  expect(titles()).toEqual(["first"]);
});

test("a long workspace name leaves room for what happened, within what the app takes", async () => {
  const { says } = await open();
  await says(notice({ orgName: "N".repeat(60), title: "T".repeat(80), body: "b".repeat(300) }));
  const [one] = notified();
  expect(one?.title?.length).toBeLessThanOrEqual(80);
  expect(one?.title).toMatch(/^T{30,}… · N{30,}…$/);
  expect(one?.body?.length).toBeLessThanOrEqual(180);
});

test("this workspace's own is told by its own event alone", async () => {
  const { says } = await open();
  await says(notice({ orgId: ORG_ID }));
  expect(notified()).toEqual([]);
  expect(island.get().items).toEqual([]);
  expect(played).toEqual([]);
});

test("on screen it says what and where, and opens it in its workspace", async () => {
  const { r, says } = await open();
  await says(notice());
  const pill = document.querySelector(".ni__pill") as HTMLElement;
  expect(pill.textContent).toBe("Atlas pede sua aprovação · Northwind");
  await act(async () => fireEvent.click(pill));
  await flush(3);
  const row = document.querySelector(".ni__item") as HTMLElement;
  expect(row.textContent).toContain("Northwind");
  expect(row.textContent).toContain("Publicar a página de preços");
  expect(within(row).queryByRole("button", { name: "Responder" })).toBeNull();
  await act(async () => fireEvent.click(within(row).getByRole("button", { name: "Abrir" })));
  await flush(3);
  expect(r.router.state.location.pathname).toStartWith(`/org/${NORTH}/`);
  expect(island.get().items).toEqual([]);
});

test("left alone it goes when its time is up: nobody tells this app that it was settled there", async () => {
  const { says } = await open();
  await says(notice());
  expect(island.get().items).toHaveLength(1);
  await act(async () => island.tick(ISLAND_LIFE_MS));
  expect(island.get().items).toEqual([]);
});

const ringing = (more: object = {}) => ({
  type: "call.ring",
  ringId: NOTICE,
  callId: "call-north",
  orgId: NORTH,
  orgName: "Northwind",
  kind: "dm",
  from: { kind: "person", id: "u-noor", name: "Noor", image: null },
  endsAt: new Date(Date.now() + 40_000).toISOString(),
  ...more,
});

test("with such notifications turned off there, a call only rings in the app", async () => {
  const { says } = await open();
  await says(ringing({ alert: false }));
  expect(notified()).toEqual([]);
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Noor");
});

test("a call ringing there calls from the app's icon too, as one of this workspace does", async () => {
  const { says } = await open();
  await says(ringing());
  expect(notified()).toEqual([
    {
      kind: "notify",
      title: "Noor está ligando · Northwind",
      body: "Chamada de voz",
      path: `/org/${NORTH}/notifications?open=${NOTICE}`,
      ring: true,
    },
  ]);
});
