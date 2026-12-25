import { afterEach, beforeAll, expect, jest, test } from "bun:test";
import { ApiError, keys, NetworkError } from "@agenteschat/client";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { act, fireEvent } from "../../../../packages/ui/node_modules/@testing-library/react";
import { openChat } from "../chat";
import { controls, field, press, pressable, pull, settle, show, toPress, type, words } from "../render";

const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { RETRY_EVERY_MS, ServerDownPanel, useServerDown } = await import("../../src/features/server/ServerDown");
const { SERVER_STUCK_MS } = await import("../../src/lib/org-choice");

/** The tests' own, which answers nothing (`render.tsx`). */
let fetch = globalThis.fetch;
beforeAll(() => {
  fetch = globalThis.fetch;
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = fetch;
  onlineManager.setOnline(true);
});
const pass = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
const noAnswer = () => new NetworkError(new Error("fetch failed: no answer"));
/** A tap while the test's own clock runs (`press` waits on the real one). */
const tapNow = (name: string) =>
  act(async () => {
    const button = toPress(name);
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    fireEvent.click(button);
  });

/**
 * The app's gate over a server that stops answering: what it says of it, and the tries still with no answer. `retries`:
 * as in the app, each is followed by others (`show`'s), and the test's own clock runs from the first one on.
 */
async function outage({ retries = false } = {}) {
  const server = { out: false, tries: [] as (() => void)[], asked: 0 };
  let forget = () => {};
  let again = () => {};
  let last = () => {};
  function Gate() {
    const queries = useQueryClient();
    forget = () => void queries.resetQueries({ queryKey: keys.me });
    const down = useServerDown(true);
    again = () => down?.retry();
    if (down) last = down.retry;
    return down ? <ServerDownPanel down={down} /> : null;
  }
  await show(<Gate />, {
    retries,
    server: ({ account }) => {
      const { me } = account;
      account.me = () => {
        server.asked++;
        if (!server.out) return me();
        return new Promise((_, no) => server.tries.push(() => no(noAnswer())));
      };
    },
  });
  server.out = true;
  if (retries) jest.useFakeTimers();
  await act(async () => forget());
  return {
    server,
    again: () => act(async () => again()),
    /** As a finger still on the button that is on its way out. */
    late: () => act(async () => last()),
    fails: () =>
      act(async () => {
        for (const fail of server.tries.splice(0)) fail();
      }),
  };
}

test("the notice stays through every new try, with the address being typed over it, until the server answers", async () => {
  const { server, again, fails } = await outage();
  expect(pressable("Try now")).toBeNull();
  await fails();
  await settle();
  await press("Change server");
  await type("Server address", "agentes.example.com");
  for (let i = 0; i < 2; i++) {
    await again();
    expect(field("Server address").value).toBe("agentes.example.com");
    await fails();
    await settle();
    expect(field("Server address").value).toBe("agentes.example.com");
  }
  server.out = false;
  await again();
  await settle();
  expect(pressable("Use this server")).toBeNull();
});

/** Conversas with nothing kept on the phone, each request for its channels waiting to be answered. */
async function conversas({ retries = false } = {}) {
  const tries: { no: () => void; yes: () => void }[] = [];
  let open = (_: boolean) => {};
  function Home() {
    const [there, setThere] = useState(true);
    open = setThere;
    return there ? <ChatsScreen /> : null;
  }
  await show(<Home />, {
    retries,
    server: ({ chat }) => {
      const { channels } = chat;
      chat.channels = (orgId) =>
        new Promise((yes, no) => tries.push({ no: () => no(noAnswer()), yes: () => yes(channels(orgId)) }));
    },
  });
  return {
    tries,
    answers: (how: "no" | "yes") =>
      act(async () => {
        for (const one of tries.splice(0)) one[how]();
      }),
    open: (there: boolean) => act(async () => open(there)),
  };
}
/** Whether it says the server didn't answer. */
const saysDown = () => controls().some((name) => name.startsWith("Try now"));

test("so does Conversas' own, with nothing to show yet, and its rows take its place once they come", async () => {
  const { answers } = await conversas();
  await answers("no");
  await settle();
  await press("Try now");
  expect(controls()).toContain("Try now (off)");
  await answers("yes");
  await settle();
  expect(saysDown()).toBe(false);
  expect(controls().some((name) => name.startsWith("eng, "))).toBe(true);
});

test("Conversas waits as long after a try by hand, and says what is wrong by each try", async () => {
  const { tries, answers } = await conversas();
  jest.useFakeTimers();
  await answers("no");
  await pass(1);
  expect(words()).toContain("didn't answer");
  await pass(RETRY_EVERY_MS - 1000);
  await tapNow("Try now");
  await answers("no");
  await pass(RETRY_EVERY_MS - 100);
  expect(tries).toHaveLength(0);
  // The server is back, and its conversations still don't load.
  globalThis.fetch = Object.assign(async () => Response.json({ name: "agentes.chat", api: 1 }), {
    preconnect: () => {},
  });
  await pass(100);
  expect(tries).toHaveLength(1);
  await answers("no");
  await pass(1);
  expect(words()).toContain("answered, but your chats didn't load");
});

test("an outage that is over is not said again by the first look at Conversas after it", async () => {
  const { answers, open } = await conversas();
  await answers("no");
  await settle();
  expect(saysDown()).toBe(true);
  await open(false);
  await open(true);
  await settle();
  expect(saysDown()).toBe(false);
  await answers("no");
  await settle();
  expect(saysDown()).toBe(true);
});

test("once the server answers, a last try from a finger still on the button is the last", async () => {
  const { server, again, fails, late } = await outage();
  await fails();
  await settle();
  server.out = false;
  await again();
  await settle();
  jest.useFakeTimers();
  await late();
  const asked = server.asked;
  await pass(RETRY_EVERY_MS);
  await pass(RETRY_EVERY_MS);
  expect(server.asked).toBe(asked);
});

/** What the app does by itself with a server that is out: each try it makes fails, the waits between them growing. */
async function trying(fails: () => Promise<void>) {
  for (const wait of [1000, 2000, 4000]) {
    await fails();
    await pass(wait);
  }
  await fails();
}

test("between the app's own tries, Try now asks at once and is there again as soon as that one fails", async () => {
  const { server, fails } = await outage({ retries: true });
  await trying(fails);
  // Eleven seconds in, its next one four away.
  await pass(SERVER_STUCK_MS - 6000);
  await pass(1);
  const asked = server.asked;
  await tapNow("Try now");
  expect(server.asked).toBe(asked + 1);
  expect(pressable("Try now")).toBeNull();
  await fails();
  await pass(1);
  expect(pressable("Try now")).not.toBeNull();
  // Its own next one is as far away again: a second tap doesn't wait for it either.
  await tapNow("Try now");
  expect(server.asked).toBe(asked + 2);
});

test("so do Conversas', which say that nothing comes after ten seconds, not once the tries of two minutes are over", async () => {
  const { tries, answers, open } = await conversas({ retries: true });
  await open(false);
  jest.useFakeTimers();
  await open(true);
  await trying(() => answers("no"));
  expect(saysDown()).toBe(false);
  await pass(SERVER_STUCK_MS - 7000);
  expect(saysDown()).toBe(true);
  expect(tries).toHaveLength(0);
  await tapNow("Try now");
  expect(tries).toHaveLength(1);
  await answers("no");
  await pass(1);
  expect(controls()).toContain("Try now");
  await tapNow("Try now");
  await answers("yes");
  await pass(1);
  expect(saysDown()).toBe(false);
  expect(controls().some((name) => name.startsWith("eng, "))).toBe(true);
});

test("on no network, Conversas says so at its first try", async () => {
  onlineManager.setOnline(false);
  const { answers } = await conversas({ retries: true });
  await answers("no");
  await settle();
  expect(saysDown()).toBe(true);
});

test("a pull the server doesn't answer says that these are the rows there were, until they are read again", async () => {
  const { answers } = await conversas({ retries: true });
  const old = () => words().includes("Showing what was already in the app.");
  await answers("yes");
  await settle();
  await pull();
  await answers("no");
  await settle();
  expect(old()).toBe(true);
  expect(controls().some((name) => name.startsWith("eng, "))).toBe(true);
  await press("Try again");
  await answers("yes");
  await settle();
  expect(old()).toBe(false);
});

test("a conversation whose messages don't come says so, not that it has none, and Try again brings them", async () => {
  for (const threadId of [null, "m-1"]) {
    let refuses: Error | null = noAnswer();
    await openChat({
      threadId,
      server: ({ chat }) => {
        const { messages } = chat;
        chat.messages = async (...asks) => {
          if (refuses) throw refuses;
          return messages(...asks);
        };
      },
    });
    expect(words()).toContain("Couldn't load this");
    expect(words()).not.toContain("Say hi");
    refuses = null;
    await press("Try again");
    await settle(8);
    expect(words()).not.toContain("Couldn't load this");
    expect(words()).toContain("devolvendo 401 desde o deploy");
    // Deleted meanwhile: nothing to try again.
    refuses = new ApiError(404, "channel.not_found", "gone");
    await openChat({
      threadId,
      server: ({ chat }) => {
        chat.messages = () => Promise.reject(refuses);
      },
    });
    expect(words()).toContain("isn't here anymore");
    expect(controls()).not.toContain("Try again");
  }
});

test("it asks again on its own once its wait is over, and a try by hand starts that wait over", async () => {
  const { server, again, fails } = await outage();
  jest.useFakeTimers();
  await fails();
  await pass(RETRY_EVERY_MS - 1000);
  await again();
  await fails();
  await pass(RETRY_EVERY_MS - 1);
  expect(server.tries).toHaveLength(0);
  await pass(1);
  expect(server.tries).toHaveLength(1);
});
