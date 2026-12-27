import { expect, test } from "bun:test";
import {
  agentListOf,
  CHAT_TEXT_SIZES,
  chatLookOf,
  chatWidthOf,
  facesShown,
  firstUnreadId,
  listStyleOf,
  mineOnRight,
  openAtOf,
  opensAtLastRead,
  phoneLookOf,
  textSizeOf,
  unreadThreadRootId,
} from "../src/lib/chat-look";

test("Tamanho do texto: five steps, smallest first, the middle one until the person picks", () => {
  expect(CHAT_TEXT_SIZES).toEqual(["xs", "sm", "md", "lg", "xl"]);
  expect(textSizeOf(undefined)).toBe("md");
  expect(textSizeOf({ dmStyle: "left" })).toBe("md");
  expect(textSizeOf({ textSize: "xs" })).toBe("xs");
});

test("the sidebar's list: detailed until the person picks", () => {
  expect(listStyleOf(undefined)).toBe("detailed");
  expect(listStyleOf({ textSize: "xs" })).toBe("detailed");
  expect(listStyleOf({ listStyle: "compact" })).toBe("compact");
});

test("the sidebar's agents: with the people in Mensagens diretas until the person moves them apart", () => {
  expect(agentListOf(undefined)).toBe("dms");
  expect(agentListOf({ listStyle: "compact" })).toBe("dms");
  expect(agentListOf({ agentList: "sections" })).toBe("sections");
});

test("the conversation takes the whole width until the person picks", () => {
  expect(chatWidthOf(undefined)).toBe("full");
  expect(chatWidthOf({ textSize: "xs" })).toBe("full");
  expect(chatWidthOf({ width: "medium" })).toBe("medium");
});

const said = (id: string, author: { type: "person" | "agent"; id: string }, createdAt: string) => ({
  id,
  author,
  createdAt,
});

test("channels, groups and DMs open in bubbles of the conversation's light color unless the person has picked a look", () => {
  for (const dm of [false, true]) {
    expect(chatLookOf(undefined, dm)).toEqual({ style: "bubbles", tone: "light" });
    expect(chatLookOf({ textSize: "lg" }, dm)).toEqual({ style: "bubbles", tone: "light" });
  }
});

test("channels and DMs keep their own style and color choices across devices", () => {
  const prefs = { channelStyle: "compact", dmStyle: "comfortable", channelTone: "strong", dmTone: "light" } as const;
  expect(chatLookOf(prefs, false)).toEqual({ style: "compact", tone: "strong" });
  expect(chatLookOf(prefs, true)).toEqual({ style: "comfortable", tone: "light" });
  expect(chatLookOf({ channelStyle: "left" }, false)).toEqual({ style: "left", tone: "light" });
  expect(chatLookOf({ dmTone: "strong", channelTone: "light" }, false)).toEqual({ style: "bubbles", tone: "light" });
});

test("the phone opens on the page look, in a channel and in a DM, and a look the person chose wins there too", () => {
  for (const dm of [false, true]) {
    expect(phoneLookOf(undefined, dm)).toEqual({ style: "comfortable", tone: "light" });
    expect(phoneLookOf({ textSize: "lg" }, dm)).toEqual({ style: "comfortable", tone: "light" });
  }
  const prefs = { channelStyle: "bubbles", channelTone: "strong", dmTone: "strong" } as const;
  expect(phoneLookOf(prefs, false)).toEqual({ style: "bubbles", tone: "strong" });
  expect(phoneLookOf(prefs, true)).toEqual({ style: "comfortable", tone: "strong" });
  expect(phoneLookOf({ dmStyle: "left" }, true)).toEqual({ style: "left", tone: "light" });
});

test("my rows stand apart only in the styles that keep the right side", () => {
  expect(["comfortable", "left", "bubbles", "compact"].map((s) => mineOnRight(s as never))).toEqual([
    true,
    false,
    true,
    false,
  ]);
});

test("a DM drops the other side's face where my rows keep the right side; channels and the other looks keep it", () => {
  const styles = ["comfortable", "left", "bubbles", "compact"] as const;
  expect(styles.map((s) => facesShown(s, true))).toEqual([false, true, false, true]);
  expect(styles.map((s) => facesShown(s, false))).toEqual([true, true, true, true]);
});

test("it opens at the last read message until the person picks the newest, and only with something unread", () => {
  expect(openAtOf(undefined)).toBe("read");
  expect(openAtOf({ dmStyle: "left" })).toBe("read");
  expect(openAtOf({ openAt: "latest" })).toBe("latest");
  expect(opensAtLastRead(undefined, 3)).toBe(true);
  expect(opensAtLastRead({}, 3)).toBe(true);
  expect(opensAtLastRead({ openAt: "read" }, 3)).toBe(true);
  // An explicit choice of the newest message stays theirs.
  expect(opensAtLastRead({ openAt: "latest" }, 3)).toBe(false);
  expect(opensAtLastRead(undefined, 0)).toBe(false);
  expect(opensAtLastRead({ openAt: "read" }, 0)).toBe(false);
});

test("the first unread message is past the read mark and not mine", () => {
  const list = [
    said("a", { type: "agent", id: "ada" }, "2026-11-05T10:00:00.000Z"),
    said("b", { type: "person", id: "me" }, "2026-11-05T11:00:00.000Z"),
    said("c", { type: "agent", id: "ada" }, "2026-11-05T12:00:00.000Z"),
  ];
  expect(firstUnreadId(list, "2026-11-05T10:30:00.000Z", "me")).toBe("c");
  expect(firstUnreadId(list, "2026-11-05T12:30:00.000Z", "me")).toBeNull();
  expect(firstUnreadId(list, null, "me")).toBe("a");
  // An answer to my own AI app is not unread for me, and is for anyone else.
  const forApp = list.map((m) => ({ ...m, meta: m.id === "a" ? { answersAppOf: "me" } : {} }));
  expect(firstUnreadId(forApp, null, "me")).toBe("c");
  expect(firstUnreadId(forApp, null, "bia")).toBe("a");
});

test("opened with an unread reply in a thread and nothing new at the end: the thread's root to bring into view", () => {
  const ada = { type: "agent" as const, id: "ada" };
  const me = { type: "person" as const, id: "me" };
  const list = [
    said("root", ada, "2026-11-01T10:00:00.000Z"),
    said("other", ada, "2026-11-02T10:00:00.000Z"),
    said("mine", me, "2026-11-05T10:00:00.000Z"),
  ];
  const thread = (id: string, author: typeof ada | typeof me, createdAt: string) => ({
    id,
    lastMessage: { author, excerpt: "", createdAt },
  });
  const read = "2026-11-05T11:00:00.000Z";
  // The latest reply since I read, when several threads have one.
  expect(
    unreadThreadRootId(
      list,
      [thread("root", ada, "2026-11-05T12:00:00.000Z"), thread("other", ada, "2026-11-05T13:00:00.000Z")],
      read,
      "me",
    ),
  ).toBe("other");
  // One with something for me before a later one with none.
  expect(
    unreadThreadRootId(
      list,
      [
        { ...thread("root", ada, "2026-11-05T12:00:00.000Z"), unread: 1 },
        { ...thread("other", ada, "2026-11-05T13:00:00.000Z"), unread: 0 },
      ],
      read,
      "me",
    ),
  ).toBe("root");
  // A reply before my read, my own reply, and a thread with no reply: nothing to bring.
  expect(unreadThreadRootId(list, [thread("root", ada, "2026-11-05T10:30:00.000Z")], read, "me")).toBeNull();
  expect(unreadThreadRootId(list, [thread("root", me, "2026-11-05T12:00:00.000Z")], read, "me")).toBeNull();
  expect(unreadThreadRootId(list, [{ id: "root", lastMessage: null }], read, "me")).toBeNull();
  // Something new in the conversation itself: the end has it.
  const withNew = [...list, said("new", ada, "2026-11-05T12:30:00.000Z")];
  expect(unreadThreadRootId(withNew, [thread("root", ada, "2026-11-05T12:00:00.000Z")], read, "me")).toBeNull();
  // A new reply under a root older than the latest page: the conversation opens at its end.
  expect(unreadThreadRootId(list, [thread("weeks-old", ada, "2026-11-05T12:00:00.000Z")], read, "me")).toBeNull();
  expect(
    unreadThreadRootId(
      list,
      [thread("weeks-old", ada, "2026-11-05T13:00:00.000Z"), thread("root", ada, "2026-11-05T12:00:00.000Z")],
      read,
      "me",
    ),
  ).toBe("root");
});
