import { describe, expect, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { GENERAL_ID, seedDm } from "../../../web/test/fake-api";
import {
  attach,
  draft,
  drag,
  flickDown,
  holdUploads,
  letGo,
  lockTake,
  openChat,
  pass,
  record,
  running,
  say,
  sayHeld,
  voiceUploads,
  withVoice,
} from "../chat";
import {
  ADA_ID,
  asked,
  controls,
  ENG_ID,
  type FakeState,
  ORG_ID,
  on,
  press,
  pressable,
  seedState,
  show,
  type,
  until,
  words,
} from "../render";

const { useVoiceOutbox } = await import("../../src/features/voice/useVoiceOutbox");
const { handShare } = await import("../../src/features/share/handoff");

// A made-up key with a real one's shape, joined as the test runs so secret scanners don't read it as real.
const KEY = ["sk", "ant", "api03", "thisIsAMadeUpKeyForTestsOnly0000"].join("-");
const TITLE = "This looks like an API key";

/** The words I sent, as the server got them. */
const sent = (state: FakeState) =>
  asked(state, "chat.post").map((args) => (args[2] as { body: string; meta?: unknown }).body);
const post = (state: FakeState, at = -1) => asked(state, "chat.post").at(at)?.[2] as Record<string, unknown>;
/** These stand in the conversation in this order. */
function inOrder(...texts: string[]) {
  const said = words();
  const at = texts.map((text) => said.indexOf(text));
  expect({ said, found: at.every((n) => n >= 0) }).toEqual({ said, found: true });
  expect(at).toEqual([...at].sort((a, b) => a - b));
}

describe("a key in the words asks first, whatever they leave with", () => {
  test("a message: nothing goes until the person picks, and what isn't sent comes back to the field", async () => {
    const { state } = await openChat();
    await say(`use ${KEY}`);
    expect(words()).toContain(TITLE);
    expect([sent(state), draft()]).toEqual([[], ""]);
    // Closed with no pick: the words as typed.
    await flickDown();
    expect([sent(state), draft()]).toEqual([[], `use ${KEY}`]);
    await press("Send");
    await pass();
    await press("Remove it");
    await pass();
    expect(sent(state)).toEqual([]);
    expect(draft()).toStartWith("use");
    expect(draft()).not.toContain(KEY);
    await say(`use ${KEY}`);
    await press("Send anyway");
    await pass();
    expect([sent(state), draft()]).toEqual([[`use ${KEY}`], ""]);
  });

  test("a caption, before its files leave; a command's words", async () => {
    let uploads: ReturnType<typeof holdUploads> = [];
    const { state } = await openChat({ server: (api) => (uploads = holdUploads(api)) });
    await attach("notes.txt");
    await say(KEY);
    expect([words().includes(TITLE), uploads.length]).toEqual([true, 0]);
    await flickDown();
    await press("Remove notes.txt");
    await say(`/remind ${KEY}`);
    expect(words()).toContain(TITLE);
    expect(sent(state)).toEqual([]);
  });

  test("beside a recording: it goes without them, and they wait on the question", async () => {
    await withVoice();
    const voices = voiceUploads();
    await record();
    await lockTake();
    await say(`hear this ${KEY}`);
    await pass(100);
    expect(words()).toContain(TITLE);
    expect(voices.map((v) => "text" in v)).toEqual([false]);
    await flickDown();
    expect(draft()).toBe(`hear this ${KEY}`);
  });
});

test("files not sent yet wait in their conversation while another is open", async () => {
  const { state } = await openChat();
  await attach("notes.txt");
  await openChat({ state, channelId: GENERAL_ID });
  expect(pressable("Remove notes.txt")).toBeNull();
  let uploads: ReturnType<typeof holdUploads> = [];
  await openChat({ state, keepFiles: true, server: (api) => (uploads = holdUploads(api)) });
  await press("Send");
  await pass();
  await uploads[0]?.up();
  await pass();
  expect(post(state)).toMatchObject({ attachments: [expect.any(String)] });
  expect(asked(state, "chat.post").at(-1)?.[1]).toBe(ENG_ID);
  expect(pressable("Remove notes.txt")).toBeNull();
});

describe("what I send while my files go up", () => {
  test("goes after them, in the order sent: words, more files, a GIF, a summary, what another app shared", async () => {
    let uploads: ReturnType<typeof holdUploads> = [];
    const { state } = await openChat({ server: (api) => (uploads = holdUploads(api)) });
    await attach("first.txt");
    await say("with the first");
    await say("words behind");
    await attach("second.txt");
    await say("with the second");
    await press("Send a GIF or a sticker");
    await press("GIF: thank you");
    await press("Attach and more");
    await pass();
    await press("Sum up the chat");
    handShare({ channelId: ENG_ID, files: [], text: "from another app" });
    await pass();
    const order = ["with the first", "words behind", "with the second", "Sum up", "from another app"];
    inOrder(...order);
    expect([sent(state), uploads.map((u) => u.name)]).toEqual([[], ["first.txt"]]);
    let answer = () => {};
    const hold = () => {
      state.holdPosts = new Promise((done) => {
        answer = done;
      });
    };
    hold();
    await uploads[0]?.up();
    await pass();
    // On its way, it keeps its place over what waits for its answer.
    expect(sent(state)).toEqual(["with the first"]);
    inOrder(...order);
    answer();
    hold();
    await pass();
    expect(sent(state)).toEqual(["with the first", "words behind"]);
    inOrder(...order);
    answer();
    state.holdPosts = undefined;
    await pass();
    // The second batch holds what was sent after it, and all of it keeps its place.
    expect(sent(state)).toEqual(["with the first", "words behind"]);
    expect(uploads.map((u) => u.name)).toEqual(["first.txt", "second.txt"]);
    inOrder(...order);
    await uploads[1]?.up();
    await pass(200);
    expect(sent(state)).toEqual([
      "with the first",
      "words behind",
      "with the second",
      "",
      "Sum up the chat for me: what happened while I was away?",
      "from another app",
    ]);
    expect(post(state, 3).media).toMatchObject({ kind: "gif" });
    inOrder(...order);
  });

  test("files that didn't go up go again behind the ones on their way", async () => {
    let uploads: ReturnType<typeof holdUploads> = [];
    const { state } = await openChat({ server: (api) => (uploads = holdUploads(api)) });
    await attach("first.txt");
    await say("with the first");
    await uploads[0]?.failed(new ApiError(413, "artifact.too_large", "Too large"));
    await pass();
    await attach("second.txt");
    await say("with the second");
    await press("Try again");
    expect(uploads.map((u) => u.name)).toEqual(["first.txt", "second.txt"]);
    await uploads[1]?.up();
    await pass();
    await uploads[2]?.up();
    await pass();
    expect(sent(state)).toEqual(["with the second", "with the first"]);
  });

  test("a batch that didn't go up keeps its place when I write again", async () => {
    let uploads: ReturnType<typeof holdUploads> = [];
    await openChat({ server: (api) => (uploads = holdUploads(api)) });
    await attach("first.txt");
    await say("with the first");
    await attach("second.txt");
    await say("with the second");
    await uploads[0]?.up();
    await pass();
    await uploads[1]?.failed(new ApiError(413, "artifact.too_large", "Too large"));
    await pass();
    await attach("third.txt");
    await say("with the third");
    await say("the last words");
    await uploads[2]?.up();
    await pass();
    inOrder("with the second", "with the third", "the last words");
  });
});

test.each([
  ["held, Send stops it and has it read this now", sayHeld, "now"],
  ["pressed, Send leaves it at work", say, undefined],
] as const)(
  "with an agent at work, %s: words, a file with its words, and what waits behind them",
  async (_what, sends, steer) => {
    const state = seedState();
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    state.activeRuns = { [dm]: [running(dm)] };
    let uploads: ReturnType<typeof holdUploads> = [];
    await openChat({ state, channelId: dm, server: (api) => (uploads = holdUploads(api)) });
    await sends("the words");
    await attach("notes.txt");
    await sends("with the file");
    await sends("behind it");
    await uploads[0]?.up();
    await pass(100);
    const posts = asked(state, "chat.post").map((args) => args[2] as { body: string; steer?: string });
    expect(posts.map((p) => [p.body, p.steer])).toEqual([
      ["the words", steer],
      ["with the file", steer],
      ["behind it", steer],
    ]);
  },
);

test("an answer names what it answers: words, words that stop the agent, a GIF", async () => {
  const state = seedState();
  const dm = seedDm(state, { type: "agent", id: ADA_ID }, { body: "what do you think?" });
  state.activeRuns = { [dm]: [running(dm)] };
  await openChat({ state, channelId: dm });
  for (const send of [
    () => say("the words"),
    () => sayHeld("the words that stop it"),
    async () => {
      await press("Send a GIF or a sticker");
      await press("GIF: thank you");
    },
  ]) {
    await (await drag(on().getAllByText("what do you think?")[0] as HTMLElement, 80))?.lift();
    await send();
    await pass();
    expect(post(state).replyTo).toBe(`m-${dm}`);
    expect(controls()).not.toContain("Cancel reply");
  }
});

describe("a message the server refused", () => {
  test("says why where it stands and in a line, and goes again as it was", async () => {
    const state = seedState();
    state.failPosts = new ApiError(403, "message.not_member", "You are not in this conversation");
    await openChat({ state });
    await say("hello there");
    expect(words()).toContain("hello thereNot sent. You don't have permission for this.");
    expect(on().getAllByText(/You don't have permission for this/)).toHaveLength(2);
    state.failPosts = false;
    await press("Try again");
    await pass();
    expect(sent(state)).toEqual(["hello there", "hello there"]);
    expect(words()).not.toContain("Not sent");
  });

  test("with no connection it waits, with no line saying it failed", async () => {
    const state = seedState();
    state.failPosts = new TypeError("no network") as ApiError;
    await openChat({ state });
    await say("hello there");
    expect(words()).toContain("hello thereGoes out when the connection is back");
    expect(words()).not.toContain("Not sent");
    expect(on().queryByRole("alert")).toBeNull();
  });

  test("too long, it can only be changed: its words go back to the field, before what is typed there", async () => {
    const state = seedState();
    state.failPosts = new ApiError(400, "message.too_long", "Too long");
    await openChat({ state });
    await say("the long one");
    await type(/^Message/, "typed since");
    await press("Edit");
    expect([draft(), sent(state)]).toEqual(["the long one\n\ntyped since", ["the long one"]]);
    expect(words()).not.toContain("Not sent");
  });
});

describe("a voice message with words and files", () => {
  test("goes as one: the files first, then the recording with what was typed", async () => {
    let uploads: ReturnType<typeof holdUploads> = [];
    await withVoice({ server: (api) => (uploads = holdUploads(api)) });
    const voices = voiceUploads();
    await attach("notes.txt");
    await record();
    await lockTake();
    await say("listen to this");
    expect(voices).toEqual([]);
    await uploads[0]?.up();
    await pass();
    expect(voices).toHaveLength(1);
    expect(voices[0]).toMatchObject({
      durationMs: "3000",
      text: "listen to this",
      attachments: expect.stringMatching(/^\["art_/),
    });
  });

  test("files that can't go up keep the recording, the words and the files, to send again", async () => {
    let uploads: ReturnType<typeof holdUploads> = [];
    await withVoice({ server: (api) => (uploads = holdUploads(api)) });
    const voices = voiceUploads();
    await attach("notes.txt");
    await record();
    await lockTake();
    await say("listen to this");
    await uploads[0]?.failed(new ApiError(413, "artifact.too_large", "Too large"));
    await pass();
    expect([voices, draft()]).toEqual([[], "listen to this"]);
    expect(pressable("Listen to your recording")).toBeTruthy();
    expect(pressable("Remove notes.txt")).toBeTruthy();
  });

  test("refused, it stays with why and a way out; deleted, its words and files are back in the field", async () => {
    let uploads: ReturnType<typeof holdUploads> = [];
    await withVoice({ server: (api) => (uploads = holdUploads(api)) });
    voiceUploads(429, "voice_limit");
    await attach("notes.txt");
    await record();
    await lockTake();
    await say("listen to this");
    await uploads[0]?.up();
    await pass();
    expect(words()).toContain("Not sent. Today's audio limit is used up.");
    await press("Delete recording");
    await pass();
    expect(draft()).toBe("listen to this");
    expect(pressable("Remove notes.txt")).toBeTruthy();
    expect(words()).not.toContain("Not sent");
  });

  test("refused for want of a plan, it says so each time it is tried", async () => {
    await withVoice();
    const voices = voiceUploads(402, "voice.plan");
    await record();
    await letGo();
    const plan = /Voice messages come with an agentes.chat plan/;
    const line = () => on().queryByRole("alert")?.textContent;
    expect(line()).toMatch(plan);
    await until(() => expect(line()).toBeUndefined());
    await press("Try again");
    await pass();
    expect(voices).toHaveLength(2);
    expect(line()).toMatch(plan);
    await press("Delete recording");

    // One still waiting goes from whatever screen is open, and says the same.
    voiceUploads(503);
    await record();
    await letGo();
    voiceUploads(402, "voice.plan");
    const Elsewhere = () => useVoiceOutbox() ?? null;
    await show(<Elsewhere />);
    await pass();
    expect(line()).toMatch(plan);
  });
});

test("Sum up the chat in a mission's thread shows where the mission stands, and sends nothing", async () => {
  const { state } = await openChat({
    threadId: "m-1",
    server: (api) => {
      const { summary, create } = api.missions;
      const made = create(ORG_ID, { agentId: ADA_ID, channelId: ENG_ID, threadId: "m-1", goal: "Ship it" } as never);
      api.missions.summary = async (...args) => {
        await made;
        return summary(...args);
      };
    },
  });
  await press("Attach and more");
  await pass();
  await press("Sum up the chat");
  await pass();
  expect(asked(state, "chat.post")).toEqual([]);
  expect(words()).toContain("0 of 0 items done");
});
