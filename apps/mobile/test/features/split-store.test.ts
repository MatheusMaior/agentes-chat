import { describe, expect, test } from "bun:test";
import {
  createSplitStore,
  hrefOfRoute,
  routeAbove,
  selectedTabOf,
  splitHandoff,
} from "../../src/features/shared/split-store";

describe("what a split shows beside its list (ADR 0212)", () => {
  test("a choice per workspace; the same item again keeps its pane, `again` draws it afresh", () => {
    const store = createSplitStore((s: string) => s);
    expect(store.shown("w1")).toBeNull();
    expect(store.shownKey("w1")).toBeNull();
    store.choose("w1", "a");
    expect(store.chosen("w1")).toBe("a");
    expect(store.shown("w1")).toBe("a");
    const first = store.shownKey("w1");
    store.choose("w1", "a");
    expect(store.shownKey("w1")).toBe(first);
    store.choose("w1", "a", true);
    expect(store.shownKey("w1")).not.toBe(first);
    expect(store.shownKey("w1")?.startsWith("a:")).toBe(true);
    store.choose("w1", "b");
    expect(store.chosen("w1")).toBe("b");
    // Another workspace has its own.
    expect(store.chosen("w2")).toBeNull();
  });

  test("an offer shows while nothing is chosen, is never the choice, and stays behind one", () => {
    const store = createSplitStore((s: string) => s);
    store.offer("w1", "first");
    expect(store.shown("w1")).toBe("first");
    // Closing the device pushes only a choice.
    expect(store.chosen("w1")).toBeNull();
    const offered = store.shownKey("w1");
    // Choosing what is offered keeps its pane: the same key.
    store.choose("w1", "first");
    expect(store.chosen("w1")).toBe("first");
    expect(store.shownKey("w1")).toBe(offered);
    // A new offer behind a choice changes nothing shown.
    store.offer("w1", "other");
    expect(store.shown("w1")).toBe("first");
    // No offer: nothing.
    const empty = createSplitStore((s: string) => s);
    empty.offer("w1", "x");
    empty.offer("w1", null);
    expect(empty.shown("w1")).toBeNull();
  });

  test("items are named by `keyOf`: one name, one item, the object kept as given", () => {
    const store = createSplitStore((c: { id: string; n: number }) => c.id);
    const one = { id: "a", n: 1 };
    store.choose("w1", one);
    const key = store.shownKey("w1");
    store.choose("w1", { id: "a", n: 2 });
    expect(store.shown("w1")).toBe(one);
    expect(store.shownKey("w1")).toBe(key);
  });

  test("closing the device pushes the choice; opening it takes a page pushed over the split's screen", () => {
    expect(splitHandoff(true, false, { splitShown: true, chosen: "a", pushed: null })).toEqual({
      kind: "push",
      item: "a",
    });
    // Another screen over the split, or nothing chosen: nothing moves.
    expect(splitHandoff(true, false, { splitShown: false, chosen: "a", pushed: null })).toBeNull();
    expect(splitHandoff(true, false, { splitShown: true, chosen: null, pushed: null })).toBeNull();
    expect(splitHandoff(false, true, { splitShown: false, chosen: "a", pushed: "b" })).toEqual({
      kind: "split",
      item: "b",
    });
    expect(splitHandoff(false, true, { splitShown: true, chosen: "a", pushed: null })).toBeNull();
    // No change of size class: nothing.
    expect(splitHandoff(true, true, { splitShown: true, chosen: "a", pushed: "b" })).toBeNull();
    expect(splitHandoff(false, false, { splitShown: true, chosen: "a", pushed: "b" })).toBeNull();
  });

  test("the tab under the pushed screens, read off the tabs' navigator", () => {
    const routes = [{ name: "(chats)" }, { name: "drive" }, { name: "agents" }];
    expect(selectedTabOf({ index: 1, routes })).toBe("drive");
    expect(selectedTabOf({ routes })).toBe("(chats)");
    expect(selectedTabOf({ index: 9, routes })).toBe("agents");
    expect(selectedTabOf({ index: 0, routes: [] })).toBeNull();
    expect(selectedTabOf(undefined)).toBeNull();
  });

  test("the page right above a screen: only when it is on top, right over it", () => {
    const state = {
      index: 2,
      routes: [
        { key: "tabs", name: "(tabs)" },
        { key: "me", name: "me/index" },
        { key: "lang", name: "me/language" },
      ],
    };
    expect(routeAbove(state, "me")?.name).toBe("me/language");
    expect(routeAbove(state, "tabs")).toBeNull();
    expect(routeAbove(state, "lang")).toBeNull();
    expect(routeAbove(state, "nope")).toBeNull();
    expect(routeAbove(undefined, "me")).toBeNull();
    // Settings between: You's page is not over You.
    const deeper = {
      index: 3,
      routes: [...state.routes.slice(0, 2), { key: "set", name: "settings/index" }, { key: "acc", name: "me/account" }],
    };
    expect(routeAbove(deeper, "me")).toBeNull();
    expect(routeAbove(deeper, "set")?.name).toBe("me/account");
  });

  test("a route's address, only with nothing in its params but the mark of a page opened in place", () => {
    expect(hrefOfRoute({ name: "me/language" })).toBe("/me/language");
    expect(hrefOfRoute({ name: "settings/roles/index", params: {} })).toBe("/settings/roles");
    expect(hrefOfRoute({ name: "connectors/index", params: { still: "1" } })).toBe("/connectors");
    expect(hrefOfRoute({ name: "usage", params: { still: undefined } })).toBe("/usage");
    expect(hrefOfRoute({ name: "usage", params: { view: "people" } })).toBeNull();
    expect(hrefOfRoute({ name: "connectors/index", params: { connected: "x" } })).toBeNull();
    expect(hrefOfRoute(null)).toBeNull();
  });
});
