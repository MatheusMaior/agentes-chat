import { describe, expect, test } from "bun:test";
import { useCallback } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import type { AskView } from "../../src/features/chat/asks";
import { pass } from "../chat";
import { show } from "../render";

const { AskStore } = await import("../../src/features/chat/ask-store");
const { useAskWatch } = await import("../../src/features/chat/asks");

/** What the phone answers for a view: a list 600 tall, and a request's card in it at `at.y`, or at `at.once` the first
 * time it is asked. */
const at: { y: number; once?: number | undefined } = { y: 0 };
const list = { measureInWindow: (say: (x: number, y: number, w: number, h: number) => void) => say(0, 0, 400, 600) };
const card = {
  measureInWindow: (say: (x: number, y: number, w: number, h: number) => void) => {
    const y = at.once ?? at.y;
    at.once = undefined;
    say(0, y, 400, 120);
  },
};

async function watching() {
  const store = new AskStore();
  let moved = () => {};
  const Watch = () => {
    const insets = useCallback(() => ({ top: 60, bottom: 80 }), []);
    const view: AskView = { frame: () => list, scrolls: () => null, insets, drawn: () => true, going: () => false };
    moved = useAskWatch(store, view).watch;
    return null;
  };
  await show(<Watch />);
  store.register("a", card);
  at.y = 300;
  await act(async () =>
    store.put({ id: "a", kind: "approval", agentId: "ada", what: "Send it", messageId: "m-a", order: 1 }),
  );
  await pass(200);
  const said: (string | undefined)[] = [];
  store.subscribe(() => said.push(store.getAway()?.ask.id));
  return { said, scrolled: () => moved() };
}

describe("the look at the requests that wait here", () => {
  test("one gone from view is said with no other move of the list", async () => {
    const { said, scrolled } = await watching();
    at.y = 700;
    scrolled();
    await pass(400);
    expect(said).toEqual(["a"]);
  });

  test("one measured before the list said it moved is never said", async () => {
    const { said, scrolled } = await watching();
    at.once = 700;
    scrolled();
    await pass(400);
    expect(at.once).toBeUndefined();
    expect(said).toEqual([]);
  });
});
