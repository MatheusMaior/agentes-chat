import { expect, test } from "bun:test";
import type { CodeSession, ThreadInfo } from "@agenteschat/client";
import { codeSession } from "../../../web/test/code-session-fixture";
import { live, message, openChat } from "../chat";
import { ADA_ID, controls, ENG_ID, seedState } from "../render";

/** The thread's state on the server. */
let state: ThreadInfo["state"] = "open";
let rootId = "";
/** Opens a thread, started by an agent's message, and gives what its bar says. */
async function barOf(first: ThreadInfo["state"], meta?: Record<string, unknown>, session?: CodeSession) {
  state = first;
  const seed = seedState();
  const root = message({ body: "Fix the cart", author: { type: "agent", id: ADA_ID }, ...(meta ? { meta } : {}) });
  seed.messages = [root];
  rootId = root.id;
  await openChat({
    state: seed,
    threadId: root.id,
    server: (api) => {
      const { get } = api.threads;
      api.threads.get = async (org, id) => ({ ...(await get(org, id)), state });
      if (session) api.code.get = async () => session;
      api.code.task = async () => ({
        id: "ct1",
        threadId: root.id,
        provider: "t3",
        title: "Fix the cart",
        project: "acme/shop",
        state: "completed",
        text: null,
        url: null,
        prUrl: null,
        prState: null,
        ci: null,
        canControl: true,
        updatedAt: root.createdAt,
      });
    },
  });
  return barNow();
}
const barNow = () => controls().find((name) => name.includes("Fix the cart"));

test("a coding thread's bar says it is closed or archived first, then its agent's work", async () => {
  const work = "Ada via T3 Code · Done";
  const meta = { codingTask: { id: "ct1" } };
  expect(await barOf("open", meta)).toContain(`Fix the cart, ${work}`);
  expect(await barOf("closed", meta)).toContain(`Fix the cart, Closed · ${work}`);
  expect(await barOf("archived", meta)).toContain(`Fix the cart, Archived · ${work}`);
});

test("so does any other thread's, archived, before where it is", async () => {
  expect(await barOf("open")).toContain("Fix the cart, Thread in #eng");
  expect(await barOf("closed")).toContain("Fix the cart, Closed thread in #eng");
  expect(await barOf("archived")).toContain("Fix the cart, Archived · Thread in #eng");
});

test.each([
  [
    "a task's conversation",
    { taskConversation: { issueId: "i1", number: 12, title: "Fix the cart" } },
    "#12 · Fix the cart",
  ],
  ["a file's", { fileConversation: { artifactId: "f1", kind: "canvas", title: "Fix the cart" } }, "Fix the cart"],
  ["a code session's", { codeSession: { sessionId: "s1", repo: "acme/shop", title: "Fix the cart" } }, "acme/shop"],
])("so does %s, closed too", async (_, meta, line) => {
  expect(await barOf("open", meta)).toContain(`, ${line}`);
  expect(await barOf("closed", meta)).toContain(`, Closed · ${line}`);
  expect(await barOf("archived", meta)).toContain(`, Archived · ${line}`);
});

test("a code session's keeps its state in front once the session itself is read", async () => {
  const meta = { codeSession: { sessionId: "s1", repo: "acme/shop", title: "Fix the cart" } };
  const session = codeSession({ id: "s1", title: "Fix the cart", repo: "acme/shop" });
  const line = "ready · sign-in-1a2b";
  expect(await barOf("open", meta, session)).toContain(`Fix the cart, ${line}`);
  expect(await barOf("closed", meta, session)).toContain(`Fix the cart, Closed · ${line}`);
  expect(await barOf("archived", meta, session)).toContain(`Fix the cart, Archived · ${line}`);
});

test("one closed, then opened again, while it is on screen says so in its bar at once", async () => {
  const work = "Ada via T3 Code · Done";
  await barOf("open", { codingTask: { id: "ct1" } });
  const turns = async (to: "closed" | "open") => {
    state = to;
    const change = to === "closed" ? "closed" : "reopened";
    await live(ENG_ID, { type: "thread.updated", channelId: ENG_ID, threadId: rootId, change, state: to });
  };
  await turns("closed");
  expect(barNow()).toContain(`Fix the cart, Closed · ${work}`);
  await turns("open");
  expect(barNow()).toContain(`Fix the cart, ${work}`);
});
