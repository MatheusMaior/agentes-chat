import { describe, expect, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import type { HomeCard } from "../../src/features/home-widgets/card";
import { createHomeStore, onWidgetError, openedWidget, readChoices } from "../../src/features/home-widgets/logic";
import { refreshHomeCards } from "../../src/features/home-widgets/refresh";

const here = { place: "https://space.example.com", userId: "reader", orgId: "studio" };
const other = { ...here, orgId: "another" };
const server = { ...here, place: "https://other.example.com" };
const user = { ...here, userId: "someone_else" };
const one = { id: "tickets", dashboardId: "board", draft: false };
const two = { ...one, id: "sales" };
const make = (key: string): HomeCard => ({
  key,
  title: "Open tickets",
  value: "12",
  lines: [],
  status: "",
  stamp: "",
  light: "#222222",
  dark: "#fefefe",
});

describe("a background Home Screen refresh", () => {
  const reads = {
    current: () => true,
    canRead: async () => true,
    widget: async (_orgId: string, id: string) => ({
      ...one,
      id,
      kind: "kpi" as const,
      title: "Updated",
      spec: { kind: "kpi" as const, value: 4210 },
      status: "ok" as const,
      wait: null,
      refreshedAt: "2026-05-06T08:00:00Z",
    }),
    language: "pt-BR",
    say: (key: string) => key,
  };

  test("on a cold wake reads only visible choices and writes once, keeping the agent colors", async () => {
    const { store, cards, start, writes } = phone();
    // A previous choice has not been reauthorized since returning to this workspace.
    store.choose(here, { ...one, id: "private" }, make);
    store.activate(other);
    store.activate(here);
    store.choose(here, one, make);
    store.choose(here, two, make);
    expect(store.choices()).toHaveLength(3);
    expect(cards()).toHaveLength(2);
    const before = writes();
    const requested: string[] = [];
    await refreshHomeCards(start(), {
      ...reads,
      widget: async (orgId, id) => {
        requested.push(`${orgId}/${id}`);
        return reads.widget(orgId, id);
      },
    });
    expect(requested).toEqual(["studio/sales", "studio/tickets"]);
    expect(writes()).toBe(before + 1);
    expect(cards()).toHaveLength(2);
    expect(cards()[0]).toMatchObject({ title: "Updated", value: "4.210", dark: "#fefefe", light: "#222222" });
  });

  test("withdrawal or a fresher foreground reading wins over an older network response", async () => {
    const { store, cards, start } = phone();
    store.choose(here, one, make);
    const wake = start();
    await refreshHomeCards(wake, {
      ...reads,
      widget: async (orgId, id) => {
        store.update(here, [{ key: "local-1", dashboardId: "board", card: { ...make("local-1"), value: "999" } }]);
        return reads.widget(orgId, id);
      },
    });
    expect(cards()[0]?.value).toBe("999");
    await refreshHomeCards(wake, {
      ...reads,
      widget: async (orgId, id) => {
        store.withdraw(here, "local-1");
        return reads.widget(orgId, id);
      },
    });
    expect(cards()).toBeEmpty();
    expect(start().choices()).toBeEmpty();
  });

  test("no membership hides every reading before querying details, no choices never ask the server", async () => {
    const { store, cards } = phone();
    let checks = 0;
    let details = 0;
    const denied = {
      ...reads,
      canRead: async () => {
        checks++;
        return false;
      },
      widget: async (orgId: string, id: string) => {
        details++;
        return reads.widget(orgId, id);
      },
    };
    await refreshHomeCards(store, denied);
    expect(checks).toBe(0);
    store.choose(here, one, make);
    await refreshHomeCards(store, { ...denied, current: () => false });
    expect(checks).toBe(0);
    await refreshHomeCards(store, denied);
    expect(checks).toBe(1);
    expect(details).toBe(0);
    expect(cards()).toBeEmpty();
  });

  test("access loss drops the affected choice, network outages retain the others, a 401 hides all", async () => {
    const { store, cards } = phone();
    store.choose(here, one, make);
    store.choose(here, two, make);
    await refreshHomeCards(store, {
      ...reads,
      widget: async (_orgId, id) => {
        throw new ApiError(id === one.id ? 403 : 502, "unavailable", "");
      },
    });
    expect(store.choices().map((c) => c.widgetId)).toEqual([two.id]);
    expect(cards()).toEqual([make("local-2")]);
    store.choose(here, one, make);
    await refreshHomeCards(store, {
      ...reads,
      widget: async (orgId, id) => {
        if (id === one.id) throw new ApiError(401, "signed-out", "");
        return reads.widget(orgId, id);
      },
    });
    expect(cards()).toBeEmpty();
    expect(store.choices()).toHaveLength(2);
  });
});

test("the portrait survives another card’s update and is cleared on sign-out", () => {
  const { store, cards } = phone();
  const picked = store.choose(here, one, (key) => ({ ...make(key), layout: "agent", portrait: "face" }));
  store.choose(here, two, make);
  expect(cards().find((card) => card.key === picked)?.portrait).toBe("face");
  store.signOut(here.place);
  expect(cards()).toEqual([]);
});

function phone() {
  let picks = "";
  let json = "[]";
  let count = 0;
  let key = 0;
  let fail = false;
  const pins: string[] = [];
  const start = () =>
    createHomeStore({
      read: () => picks,
      save: (next) => {
        picks = next;
      },
      makeKey: () => `local-${++key}`,
      display: {
        read: () => json,
        replace: (next) => {
          if (fail) return false;
          count++;
          json = next;
          return true;
        },
        requestPin: (key) => {
          pins.push(key);
          return true;
        },
      },
    });
  const store = start();
  store.activate(here);
  return {
    store,
    start,
    pins,
    cards: () => JSON.parse(json) as HomeCard[],
    writes: () => count,
    reject() {
      fail = true;
    },
  };
}

describe("Home Screen choices on this device", () => {
  test("survive a launch, keep the placement on a rename, and let the system pin the requested card", () => {
    const { store, cards, start, writes, pins } = phone();
    const key = store.choose(here, one, make);
    expect(key).toBe("local-1");
    expect(store.choose(here, two, make)).toBe("local-2");
    expect(store.choose(here, one, make)).toBe(key);
    expect(cards().map((c) => c.key)).toEqual(["local-1", "local-2"]);
    const reopened = start();
    reopened.activate(here);
    expect(reopened.requestPin("local-2")).toBe(true);
    expect(pins).toEqual(["local-2"]);
    expect(openedWidget(reopened.choices(), here, key)).toBe(one.id);
    expect(writes()).toBe(3);
    const move = { key: "local-1", dashboardId: "new", card: { ...make("local-1"), title: "New title" } };
    reopened.update(here, [move]);
    reopened.update(here, [move]);
    expect(writes()).toBe(4);
    expect(cards()[0]?.title).toBe("New title");
    expect(reopened.choices()[0]?.dashboardId).toBe("new");
  });

  test("a workspace, place or account switch drops content and rejects a late result or stale tap", () => {
    for (const there of [other, server, user]) {
      const { store, cards } = phone();
      store.choose(here, one, make);
      store.activate(there);
      expect(cards()).toBeEmpty();
      expect(store.choose(here, two, make)).toBeNull();
      expect(store.requestPin("local-1")).toBe(false);
      expect(store.update(here, [{ key: "local-1", dashboardId: "board", card: make("local-1") }])).toBe(false);
      expect(openedWidget(store.choices(), there, "local-1")).toBeNull();
      expect(store.choose(there, one, make)).toBe("local-2");
      expect(cards()).toEqual([make("local-2")]);
      store.signOut(here.place);
      expect(cards()).toEqual(there === server ? [make("local-2")] : []);
      expect(store.choices().some((c) => c.place === here.place)).toBe(false);
    }
  });

  test("a card's button on the Home Screen opens only its own safe address, in its own workspace", () => {
    const { store } = phone();
    const plan = (key: string): HomeCard => ({
      ...make(key),
      button: { label: "Open the plan", url: "https://example.com/plan" },
    });
    const key = String(store.choose(here, one, plan));
    expect(store.pressedAddress(here, key)).toBe("https://example.com/plan");
    expect(store.pressedAddress(other, key)).toBeNull();
    expect(store.pressedAddress(here, "../other")).toBeNull();
    // Any other button opens the widget in the app, where a change counts.
    const ask = String(store.choose(here, two, (k) => ({ ...make(k), button: { label: "Ask Ada" } })));
    expect(store.pressedAddress(here, ask)).toBeNull();
    // A card file from elsewhere still opens no address the app wouldn't.
    const bad = { ...make(key), button: { label: "Run", url: "javascript:alert(1)" } };
    store.update(here, [{ key, dashboardId: "board", card: bad }]);
    expect(store.pressedAddress(here, key)).toBeNull();
  });

  test("withdrawal removes only that card, and re-adding it never reuses the old link", () => {
    const { store, cards } = phone();
    store.choose(here, one, make);
    store.choose(here, two, make);
    expect(store.withdraw(other, "local-1")).toBe(false);
    expect(store.withdraw(here, "local-1")).toBe(true);
    store.update(here, [{ key: "local-1", dashboardId: "board", card: make("local-1") }]);
    expect(cards()).toEqual([make("local-2")]);
    expect(store.choose(here, one, make)).toBe("local-3");
    expect(openedWidget(store.choices(), here, "local-1")).toBeNull();
    expect(openedWidget(store.choices(), here, "local-3")).toBe(one.id);
    expect(openedWidget(store.choices(), here, "../other")).toBeNull();
    store.activate(null);
    expect(cards()).toBeEmpty();
  });

  test("a network problem keeps the reading, an authentication failure hides it, and lost access forgets it", () => {
    expect(onWidgetError(new Error("offline"))).toBe("keep");
    expect(onWidgetError(new ApiError(503, "busy", ""))).toBe("keep");
    expect(onWidgetError(new ApiError(401, "session", ""))).toBe("hide");
    for (const status of [403, 404, 410]) expect(onWidgetError(new ApiError(status, "gone", ""))).toBe("forget");
    const { store, cards } = phone();
    store.choose(here, one, make);
    store.update(here, [{ key: "local-1", action: "hide" }]);
    expect(cards()).toBeEmpty();
    expect(store.choices()).toHaveLength(1);
    store.update(here, [{ key: "local-1", dashboardId: "board", card: make("local-1") }]);
    expect(cards()).toHaveLength(1);
    store.signOut(here.place);
    expect(cards()).toBeEmpty();
    expect(store.choices()).toBeEmpty();
  });

  test("a session refusal hides the entire foreground batch even if a sibling read succeeded", () => {
    const { store, cards } = phone();
    store.choose(here, one, make);
    store.choose(here, two, make);
    store.update(here, [{ key: "withdrawn", action: "hide" }]);
    expect(cards()).toHaveLength(2);
    store.update(here, [
      { key: "local-1", action: "hide" },
      { key: "local-2", dashboardId: two.dashboardId, card: make("local-2") },
    ]);
    expect(cards()).toBeEmpty();
    expect(store.choices()).toHaveLength(2);
    store.update(here, [{ key: "local-1", dashboardId: one.dashboardId, card: make("local-1") }]);
    expect(cards()).toEqual([make("local-1")]);
  });

  test("a rejected write leaves the setting available for retry, but never blocks a sign-out", () => {
    const { store, reject } = phone();
    store.choose(here, one, make);
    reject();
    expect(store.withdraw(here, "local-1")).toBe(false);
    expect(store.choices()).toHaveLength(1);
    expect(store.choose(here, two, make)).toBeNull();
    expect(store.choices()).toHaveLength(1);
    store.signOut(here.place);
    expect(store.choices()).toBeEmpty();
  });

  test("invalid, draft or unsaved choices do not reach the gallery", () => {
    const { store, cards, reject } = phone();
    expect(readChoices("broken")).toEqual([]);
    expect(readChoices(JSON.stringify([1, null, { ...here, key: "one", widgetId: "../" }]))).toEqual([]);
    expect(store.choose(here, { ...one, draft: true }, make)).toBeNull();
    reject();
    expect(store.choose(here, one, make)).toBeNull();
    expect(store.choices()).toEqual([]);
    expect(cards()).toBeEmpty();
  });
});
