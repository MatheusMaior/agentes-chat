import { expect, test } from "bun:test";
import type { ChannelEvent, Message } from "../src/index";
import { applyTypingEvent } from "../src/index";
import { mayDelete, mayEdit, wordsGone } from "../src/lib/message-changes";
import { localMeta } from "../src/lib/reply";
import { threadTitle } from "../src/lib/threads";
import { buildTimeline } from "../src/lib/timeline";

const msg = (over: Partial<Message> = {}): Message => ({
  id: "m",
  channelId: "c",
  threadId: null,
  author: { type: "person", id: "ana" },
  body: "The numbers are in.",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt: "2026-10-16T10:00:00.000Z",
  ...over,
});
const who = (userId = "ana", administrator = false, kind: Parameters<typeof mayDelete>[1]["kind"] = "channel") => ({
  userId,
  administrator,
  kind,
});
const may = (over: Partial<Message>, by = "ana") => [mayEdit(msg(over), by), mayDelete(msg(over), who(by))];

test("only who wrote a message changes it, but an administrator deletes any of a channel", () => {
  expect(may({})).toEqual([true, true]);
  expect(may({}, "joao")).toEqual([false, false]);
  expect(may({ author: { type: "agent", id: "ana" } })).toEqual([false, false]);
  expect(may({ local: "pending" })).toEqual([false, false]);
  expect(may({ deleted: true })).toEqual([false, false]);
  for (const type of ["person", "agent", "app"] as const) {
    const theirs = msg({ author: { type, id: "other" } });
    expect(mayDelete(theirs, who("ana", true))).toBe(true);
    expect(mayEdit(theirs, "ana")).toBe(false);
    for (const kind of ["dm", "task", "file", "code"] as const)
      expect(mayDelete(theirs, who("ana", true, kind))).toBe(false);
  }
  expect(mayDelete(msg({ local: "failed" }), who("rui", true))).toBe(false);
  expect(mayDelete(msg({ deleted: true }), who("rui", true))).toBe(false);
});

test("what the person didn't type is deleted and not edited; what stands for something else is neither", () => {
  expect(may({ body: "" })).toEqual([false, true]);
  const voice = { clipId: "v", durationMs: 1000, peaks: [0.5], mime: "audio/webm", size: 10 };
  expect(may({ meta: { voice } })).toEqual([false, true]);
  for (const key of ["choiceReply", "blockReply", "answersQuestionId", "routine", "routineBrief", "bodyCode"])
    expect(may({ meta: { [key]: "x" } })).toEqual([false, true]);
  expect(may({ meta: { confidential: true } })).toEqual([false, true]);
  for (const key of ["threadStart", "missionStart", "taskConversation", "fileConversation", "codeSession"])
    expect(may({ meta: { [key]: {} } })).toEqual([false, false]);
});

test("a thread whose first message was deleted says so in the reader's words, unless it has a title", () => {
  const thread = { title: null, rootText: "Message deleted", rootDeleted: true as const };
  expect(threadTitle(thread, undefined, "Mensagem apagada")).toBe("Mensagem apagada");
  expect(threadTitle({ ...thread, title: "Budget" }, undefined, "Mensagem apagada")).toBe("Budget");
  expect(threadTitle({ title: null, rootText: "Hello" }, undefined, "Mensagem apagada")).toBe("Hello");
});

test("a reply shown away from its deleted root says the original is gone, never its English words", () => {
  const list = [
    msg({ id: "root", deleted: true, body: "Message deleted" }),
    msg({ id: "other", createdAt: "2026-10-16T10:01:00.000Z" }),
    msg({ id: "reply", threadId: "root", createdAt: "2026-10-16T10:02:00.000Z" }),
  ];
  const reply = buildTimeline(list, [], []).at(-1);
  expect(reply?.kind === "message" && reply.context?.deleted).toBe(true);
});

test("a message that only passed on a deleted one reads as deleted in the replies to it; words or a file of its own stay", () => {
  const forwarded = { messageId: "far", author: { type: "person", id: null }, authorName: "", body: "", deleted: true };
  const alone = msg({ id: "root", body: "", meta: { forwarded } });
  expect(wordsGone(alone)).toBe(true);
  for (const over of [
    { body: "Look at this" },
    { meta: { forwarded, artifacts: [{ id: "a", version: 1, title: "totals.pdf" }] } },
    { meta: { forwarded: { ...forwarded, body: "The totals", deleted: undefined } } },
  ])
    expect(wordsGone({ ...alone, ...over })).toBe(false);
  expect(localMeta(alone, "Ana", []).replyTo).toMatchObject({ messageId: "root", authorName: "", deleted: true });
  const list = [
    alone,
    msg({ id: "other", createdAt: "2026-10-16T10:01:00.000Z" }),
    msg({ id: "reply", threadId: "root", createdAt: "2026-10-16T10:02:00.000Z" }),
  ];
  const reply = buildTimeline(list, [], []).at(-1);
  expect(reply?.kind === "message" && reply.context?.deleted).toBe(true);
});

test("an edit doesn't end what its writer is typing now", () => {
  const typing = applyTypingEvent({}, { type: "user.typing", channelId: "c", userId: "ana" } as ChannelEvent, 0);
  const sent = { type: "message.created", channelId: "c", messageId: "m", authorUserId: "ana" } as ChannelEvent;
  expect(applyTypingEvent(typing, { ...sent, changed: true } as ChannelEvent, 1)).toBe(typing);
  expect(applyTypingEvent(typing, sent, 1)).not.toBe(typing);
});

test("the rule is the server's own: a mark it refuses is refused here", async () => {
  const lists = async (path: string) => {
    const source = await Bun.file(new URL(path, import.meta.url)).text();
    return ["STANDS_FOR", "NOT_TYPED"].map((name) => new RegExp(`${name} = (\\[[^\\]]+\\])`).exec(source)?.[1]);
  };
  const server = await lists("../../engine/src/message-changes.ts");
  expect(server.every(Boolean)).toBe(true);
  expect(await lists("../src/lib/message-changes.ts")).toEqual(server);
});
