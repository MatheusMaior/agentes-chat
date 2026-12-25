import { afterAll, expect, mock, test } from "bun:test";
import { on, phone, show, until, words } from "../render";

// A wait of seconds is over in a moment here: the wait a link gives up after is one of them.
const real = globalThis.setTimeout;
globalThis.setTimeout = ((run: () => void, ms = 0, ...args: []) =>
  real(run, ms >= 5000 && ms <= 30_000 ? ms / 50 : ms, ...args)) as typeof setTimeout;
afterAll(() => {
  globalThis.setTimeout = real;
});

type Options = Record<string, unknown>;
let optionsOf = (_: { route: { name: string } }): Options => ({});
const router = await import("expo-router");
const Stack = ({ screenOptions }: { screenOptions: typeof optionsOf }) => {
  optionsOf = screenOptions;
  return null;
};
mock.module("expo-router", () => ({ ...router, Stack: Object.assign(Stack, { Screen: () => null }) }));

const { default: Link } = await import("../../app/(app)/(main)/link");
const { default: Screens } = await import("../../app/(app)/(main)/_layout");

test("a link that finds no answer gives up, says so on Chats, and an answer that comes later moves nobody", async () => {
  let answer = (_: { id: string; channelId: string }) => {};
  await show(<Link />, {
    params: { thread: "t1" },
    server: (api) => {
      api.threads.get = () => new Promise((r) => (answer = r as typeof answer));
    },
  });
  expect(phone.opened).toEqual([]);
  expect(on().queryByRole("alert")).toBeNull();
  // Its own wait is running by now: the test's, as long, would be over in the same moment.
  globalThis.setTimeout = real;
  await until(() => expect(phone.opened).toEqual(["/"]));
  expect(words()).toMatch(/connection|network|reach/i);
  answer({ id: "t1", channelId: "c1" });
  await new Promise((r) => real(r, 20));
  expect(phone.opened).toEqual(["/"]);
});

test("while it looks, its screen has the bar with the way back, and comes in without a slide", async () => {
  await show(<Screens />);
  expect(optionsOf({ route: { name: "link" } })).toMatchObject({ headerShown: true, animation: "none" });
});
