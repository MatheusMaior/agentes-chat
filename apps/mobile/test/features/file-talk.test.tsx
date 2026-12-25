import { expect, mock, test } from "bun:test";
import type { Message } from "@agenteschat/client";
import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { createElement, type ReactNode, useImperativeHandle } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { ADA_ID, controls, ENG_ID, ORG_ID, on, phone, press, seedState, settle, show, words } from "../render";

const { FlatList } = await import("react-native");
mock.module("@legendapp/list/keyboard", () => ({
  KeyboardAwareLegendList: ({ ref, ...props }: Record<string, unknown>) => {
    const state = {
      distanceFromEnd: 0,
      isAtEnd: true,
      isFollowingEnd: true,
      indexByKey: () => 0,
      listen: () => () => {},
    };
    useImperativeHandle(
      ref as never,
      () => ({ getState: () => state, scrollToEnd: async () => {}, reportContentInset: () => {} }) as never,
    );
    return createElement(FlatList as never, props);
  },
}));
mock.module("../../src/features/chat/SwipeReply", () => ({
  SwipeReply: ({ onReply, children }: { onReply: () => void; children: ReactNode }) => (
    <>
      <button type="button" aria-label="Swipe to reply" onClick={onReply} />
      {children}
    </>
  ),
}));
const { ChatScreen } = await import("../../src/features/chat/ChatScreen");
const { messageActionsOf } = await import("../../src/features/chat/sheets");
const { messageTalkFile, useTalkFocus } = await import("../../src/features/live-files/talk/hooks");
const { default: i18n } = await import("i18next");
const { MessageRow } = await import("../../src/features/chat/MessageRow");

const NOON = "2026-10-14T15:00:00.000Z";
/** A person's message in #eng, `more` of it said. */
const said = (id: string, more: Partial<Message> = {}): Message => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: { type: "person", id: "u-joao" },
  body: id,
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: NOON,
  ...more,
});
const picture = { artifacts: [{ id: "pic", version: 1, title: "plan.png", contentType: "image/png", kind: "file" }] };

/** #eng, where a picture and plain words were each answered in a thread before. */
async function conversation() {
  const state = seedState();
  state.messages = [
    said("picture", { meta: picture }),
    said("late", { threadId: "picture" }),
    said("words"),
    said("answer", { threadId: "words" }),
  ];
  await show(<ChatScreen channelId={ENG_ID} />, {
    state,
    server: ({ artifacts }) => {
      for (const id of ["picture", "words"]) void state.openThread?.(ORG_ID, id, NOON);
      const { get, upload } = artifacts;
      const up = upload(ORG_ID, new File(["x"], "plan.png", { type: "image/png" }));
      artifacts.get = async (orgId) => ({ ...(await get(orgId, (await up).id)), id: "pic" });
      artifacts.conversation = async () => ({ channelId: "talk", rootId: "root" }) as never;
    },
  });
  await settle(20);
}

test("a picture's message shows no thread, and Reply opens the picture's comments; plain words keep both", async () => {
  await conversation();
  expect(controls().filter((name) => name === "1 reply")).toHaveLength(1);
  const [onPicture, onWords] = document.querySelectorAll<HTMLElement>("[aria-label='Swipe to reply']");
  await press(onWords as HTMLElement);
  expect(on().getByLabelText(/^Replying to João/)).toBeTruthy();
  expect(phone.opened).toEqual([]);
  await press(onPicture as HTMLElement);
  await settle(20);
  expect(phone.opened).toEqual(["/chat/talk?thread=root"]);

  await show(
    [said("picture", { meta: picture }), said("words")].map((m) => (
      <MessageRow key={m.id} message={m} grouped={false} meId={null} replying={ADA_ID} />
    )),
  );
  expect(words().split("is replying in the thread")).toHaveLength(2);
});

test("a held message offers a thread; a picture's only the one it started earlier", async () => {
  const offers = (m: Message, more: object = {}) =>
    messageActionsOf({ message: m, canMission: false, inThread: false, ...more } as never, () => {}, {
      t: i18n.t,
      qc: new QueryClient(),
      orgId: ORG_ID,
      meId: null,
      dir: { nameOf: () => "" },
    } as never)
      .groups.flat()
      .map((action) => action.label)
      .filter((label) => label.includes("thread"));
  const aPicture = said("picture", { meta: picture });
  const thread = { id: "picture" };
  expect(offers(said("words"))).toEqual(["Reply in thread"]);
  // On its way, the server doesn't know its id yet: a thread or a comment on it would hang on nothing.
  expect(offers(said("words", { local: "pending" }))).toEqual([]);
  expect(offers(aPicture)).toEqual([]);
  expect(offers(aPicture, { thread })).toEqual(["Open the thread"]);
  expect(offers(aPicture, { thread, inThread: true })).toEqual([]);
  // A reply that carries one stays in its thread.
  expect(messageTalkFile(new QueryClient(), ORG_ID, said("reply", { meta: picture, threadId: "words" }))).toBeNull();
  expect(messageTalkFile(new QueryClient(), ORG_ID, { ...aPicture, local: "pending" })).toBeNull();
  expect(messageTalkFile(new QueryClient(), ORG_ID, aPicture)).toBe("pic");
});

let made = 0;
/** A file's screen, as it opens: the mentions of me in its conversation, then the ones that came later. */
async function opens(kind: string, mentions: number, messageId?: string) {
  const unread = [{ artifactId: "file", mentions }];
  let client: QueryClient | undefined;
  const content = { kind: "file", contentType: "image/png" };
  const conversation = { channelId: `talk-${++made}`, rootId: "root" };
  const file = { id: "file", kind, title: "Plan", content, conversation } as never;
  function Screen() {
    client = useQueryClient();
    useTalkFocus(file, messageId);
    return null;
  }
  await show(<Screen />, {
    server: (api) =>
      void Object.assign(api, { reads: { ...api.reads, unreadFiles: async () => structuredClone(unread) } }),
  });
  await settle(8);
  const atOnce = phone.opened.splice(0);
  Object.assign(unread[0] ?? {}, { mentions: mentions + 1 });
  await act(async () => client?.invalidateQueries());
  await settle(8);
  return [atOnce, phone.opened];
}

const { Runs } = await import("../../src/features/live-files/document/DocumentScreen");
test("a link in a document opens over the app, the words beside it do nothing", async () => {
  await show(<Runs runs={[{ text: "See " }, { text: "the plan", link: "https://example.com/plan" }]} />);
  await press("the plan");
  expect(phone.links).toEqual(["https://example.com/plan"]);
});

const liveScreens = {
  canvas: (await import("../../src/features/live-files/canvas/CanvasScreen")).CanvasScreen,
  document: (await import("../../src/features/live-files/document/DocumentScreen")).DocumentScreen,
  slides: (await import("../../src/features/live-files/slides/SlidesScreen")).SlidesScreen,
  spreadsheet: (await import("../../src/features/live-files/spreadsheet/SpreadsheetScreen")).SpreadsheetScreen,
};
test.each(Object.entries(liveScreens))(
  "a %s opened for a message of its conversation opens that conversation at it",
  async (kind, Screen) => {
    const file = { id: "file", kind, title: "Plan", version: 1, content: { kind } };
    const conversation = { channelId: `talk-of-${kind}`, rootId: "root" };
    await show(<Screen id="file" slide={null} focusId="comment" />, {
      server: (api) => {
        api.artifacts.get = async () => ({ ...file, conversation }) as never;
      },
    });
    await settle(8);
    expect(phone.opened).toEqual([`/chat/talk-of-${kind}?thread=root&m=comment`]);
  },
);

test("a file's conversation comes up by itself only for a named message or a mention of me, and never while I work", async () => {
  expect(await opens("canvas", 0)).toEqual([[], []]);
  expect(await opens("canvas", 1)).toEqual([["/chat/talk-2?thread=root"], []]);
  expect(await opens("canvas", 1, "comment")).toEqual([["/chat/talk-3?thread=root&m=comment"], []]);
  // A picture's stays behind its line.
  expect(await opens("file", 1)).toEqual([[], []]);
});
