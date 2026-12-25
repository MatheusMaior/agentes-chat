import { afterAll, expect, setSystemTime, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import { startTransition, use, useReducer, useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import {
  ATLAS_ID,
  actionsOf,
  asked,
  controls,
  on,
  press,
  pressAction,
  seedState,
  settle,
  show,
  toPress,
  words,
} from "../render";

const { ScrollView } = await import("react-native");
const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { CollapsibleSection } = await import("../../src/features/chats/HomeSection");
const { ConversationListScreen } = await import("../../src/features/chats/ConversationListScreen");
const { DEFAULT_LAYOUT, setShown } = await import("../../src/features/chats/home-layout");
const { setHomeLayout } = await import("../../src/features/chats/useHomeLayout");
const { noteLaunched } = await import("../../src/lib/after-launch");
const { ActionList } = await import("../../src/features/shared/parts");
const { Button } = await import("../../src/ui/Button");
const { ListRow } = await import("../../src/ui/ListRow");
const { PressScale } = await import("../../src/ui/PressScale");
const { Sheet } = await import("../../src/ui/Sheet");
const { Text } = await import("../../src/ui/Text");
const { noteWaitingRow } = await import("../../src/ui/swipe-open");
const { useChanges } = await import("../../src/ui/useChanges");
afterAll(() => {
  setSystemTime();
  focusManager.setFocused(undefined);
  setHomeLayout(DEFAULT_LAYOUT);
});

test("a silenced channel that calls for me is marked as read from its row", async () => {
  const state = seedState();
  const eng = state.channels.find((c) => c.name === "eng");
  if (!eng) throw new Error("no #eng in the seed");
  Object.assign(eng, { muted: true, unreadCount: 3, mentionCount: 1 });
  await show(<ChatsScreen />, { state });
  const row = controls().find((c) => c.startsWith("eng, ")) ?? "";
  expect(actionsOf(row)).toContain("Mark as read");
  await pressAction(row, "Mark as read");
  expect(asked(state, "dms.markRead")).toHaveLength(1);
});

test("back in the app after a while, the workspace's name says that another one has something new", async () => {
  const state = seedState();
  const other = "00000000-0000-4000-8000-0000000000b0";
  state.me?.organizations.push({ id: other, name: "Bento", role: "member", showActivity: true });
  noteLaunched();
  let unread = 0;
  await show(<ChatsScreen />, {
    state,
    server: (api) => {
      api.account.unread = async () => ({ organizations: [{ orgId: other, unread, waiting: 0 }] });
    },
  });
  const title = () => controls().find((c) => c.startsWith("Acme, "));
  expect(title()).toBe("Acme, Workspaces");
  unread = 2;
  focusManager.setFocused(false);
  setSystemTime(Date.now() + 60_000);
  focusManager.setFocused(true);
  await settle();
  expect(title()).toBe("Acme, Workspaces, Unread in other workspaces");
});

test("under a closed section, the last unread conversation is the very row it was as another one leaves", async () => {
  function Sales() {
    const [unread, setUnread] = useState(["Ana", "Bento"]);
    const kept = unread.map((name) => <Text key={name}>{name}</Text>);
    return (
      <CollapsibleSection title="Sales" collapsed onToggle={() => setUnread(["Bento"])} kept={kept}>
        {null}
      </CollapsibleSection>
    );
  }
  await show(<Sales />);
  const stays = on().getByText("Bento");
  await press("Sales");
  expect(words()).not.toContain("Ana");
  expect(stays.isConnected).toBe(true);
});

test("a conversation left open on its swipe doesn't take the first tap in a sheet over the list", async () => {
  const close = () => noteWaitingRow(close, false);
  noteWaitingRow(close, true);
  let ran = 0;
  await show(
    <Sheet open onClose={() => {}}>
      <ActionList items={[{ key: "archive", label: "Archive", onPress: () => void ran++ }]} />
    </Sheet>,
  );
  await press("Archive");
  expect(ran).toBe(1);
});

test("a finger that moved the list presses nothing on the row it began on, one that taps it does", async () => {
  let ran = 0;
  await show(<ActionList items={[{ key: "archive", label: "Archive", onPress: () => void ran++ }]} />);
  await press("Archive", { slides: 40 });
  expect(ran).toBe(0);
  await press("Archive", { slides: 6 });
  expect(ran).toBe(1);
});

test("a finger that moved the page opens nothing from the words it began on, one that taps them does", async () => {
  let ran = 0;
  await show(
    <ScrollView>
      <Text accessibilityRole="link" onPress={() => void ran++}>
        The plan
      </Text>
    </ScrollView>,
  );
  await press("The plan", { slides: 40 });
  expect(ran).toBe(0);
  await press("The plan", { slides: 6 });
  expect(ran).toBe(1);
});

test("a hold that a busy phone hears only as the finger lifts is a hold: on a row, on a button and in words", async () => {
  const did: string[] = [];
  const both = (name: string) => ({
    onPress: () => void did.push(`${name} pressed`),
    onLongPress: () => void did.push(`${name} held`),
  });
  await show(
    <>
      <ListRow title="Row" leading={null} accessibilityRole="button" {...both("Row")} />
      <PressScale accessibilityLabel="Button" accessibilityRole="button" {...both("Button")} />
      <Text accessibilityRole="link" {...both("Words")}>
        Words
      </Text>
    </>,
  );
  for (const name of ["Row", "Button", "Words"]) {
    await press(name, { rests: 900 });
    await press(name, { rests: 300 });
  }
  expect(did).toEqual(["Row held", "Row pressed", "Button held", "Button pressed", "Words held", "Words pressed"]);
});

test("a favorite leads the list, one never talked to too, until their strip of faces is asked for", async () => {
  const state = seedState();
  state.sidebarView = { agentSort: "workspace", pins: null, favorites: [`agent:${ATLAS_ID}`] };
  await show(<ChatsScreen />, { state });
  /** The rows from the top, each named twice: what its finger holds and swipes, and what it presses there. */
  const rows = () => controls().flatMap((c) => /^(Atlas|eng|general)\b/.exec(c)?.[0] ?? []);
  expect(rows()).toEqual(["Atlas", "Atlas", "eng", "eng", "general", "general"]);
  const favorite = controls().find((c) => c.startsWith("Atlas")) ?? "";
  expect(favorite).toContain("Favorite");
  await press(favorite);
  expect(asked(state, "dms.open")).toHaveLength(1);
  await act(async () => setHomeLayout(setShown(DEFAULT_LAYOUT, "pinned", true)));
  expect(on().getByLabelText("Favorites")).toBeTruthy();
  expect(controls().some((c) => c.includes("Favorite"))).toBe(false);
});

test("a finger that moved the favorites aside opens none of them, one that taps a favorite does", async () => {
  const state = seedState();
  state.sidebarView = { agentSort: "workspace", pins: null, favorites: [`agent:${ATLAS_ID}`] };
  setHomeLayout(setShown(DEFAULT_LAYOUT, "pinned", true));
  await show(<ChatsScreen />, { state });
  const favorite = toPress("Atlas", on().getByLabelText("Favorites"));
  await press(favorite, { across: 40 });
  expect(asked(state, "dms.open")).toEqual([]);
  await press(favorite, { across: 6 });
  expect(asked(state, "dms.open")).toHaveLength(1);
});

test("a button on a page that stands still takes the thumb that rolled on it", async () => {
  let ran = 0;
  await show(<Button label="Continue" onPress={() => void ran++} />);
  await press("Continue", { slides: 18 });
  expect(ran).toBe(1);
});

test("another list thrown away while it was being drawn leaves the one on screen as it was", async () => {
  const never = new Promise<null>(() => {});
  const Rows = ({ of }: { of: string }) => (of === "unread" ? use(never) : null);
  let choose = () => {};
  let news = () => {};
  const List = () => {
    const [of, setOf] = useState("all");
    choose = () => startTransition(() => setOf("unread"));
    news = useReducer((n: number) => n + 1, 0)[1];
    const changes = useChanges(of);
    return (
      <>
        <Text>{`${of}, changed ${changes} times`}</Text>
        <Rows of={of} />
      </>
    );
  };
  await show(<List />);
  await act(async () => choose());
  await act(async () => news());
  expect(words()).toContain("all, changed 0 times");
});

test("the rest of what a word over the list chose is that word's too, not every conversation", async () => {
  const state = seedState();
  const eng = state.channels.find((c) => c.name === "eng");
  if (!eng) throw new Error("no #eng in the seed");
  eng.unreadCount = 3;
  await show(<ConversationListScreen show="unread" />, { state });
  const rows = controls().filter((c) => /^(eng|general), /.test(c));
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((row) => row.startsWith("eng, "))).toBe(true);
});

test("a word chosen over the list shows its conversations alone, and back on all of them each is the row it was", async () => {
  const state = seedState();
  const eng = state.channels.find((c) => c.name === "eng");
  if (!eng) throw new Error("no #eng in the seed");
  eng.unreadCount = 3;
  await show(<ChatsScreen />, { state });
  const rows = () => [...new Set(controls().filter((name) => /^(eng|general), /.test(name)))];
  const whole = rows();
  const general = toPress("general");
  expect(whole).toHaveLength(2);
  await press(/^Unread/);
  expect(rows()).toEqual([expect.stringMatching(/^eng, /)]);
  await press("All");
  expect(rows()).toEqual(whole);
  expect(toPress("general") === general).toBe(true);
});

test("a conversation left open on its swipe is closed as a word takes the list away, never open again with it", async () => {
  const state = seedState();
  await show(<ChatsScreen />, { state });
  let open = true;
  const close = () => {
    open = false;
    noteWaitingRow(close, false);
  };
  noteWaitingRow(close, true);
  await press(/^Unread/);
  expect(open).toBe(false);
});

test("a word chosen over the list leaves out the channels an administrator is not in", async () => {
  const state = seedState();
  const general = state.channels.find((c) => c.name === "general");
  if (!general) throw new Error("no #general in the seed");
  state.channels.push({ ...general, id: "c-board", name: "board", isMember: false, seenAsAdmin: true });
  await show(<ChatsScreen />, { state });
  expect(words()).toContain("Other channels");
  await press("Unread");
  expect(words()).not.toContain("Other channels");
  await press("All");
  expect(words()).toContain("Other channels");
});
