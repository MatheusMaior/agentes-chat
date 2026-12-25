import { describe, expect, test } from "bun:test";
import { DRAFT_TTL_MS, draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { createDraftStore, DRAFT_SAVE_MS } from "../src/lib/draft-store";

/** The phone's storage, and the app started over it as many times as a test wants. */
function phone() {
  const kept = new Map<string, string>();
  const state = { place: "https://app.example.com", now: 1_000_000, writes: 0 };
  const start = () =>
    createDraftStore({
      place: () => state.place,
      read: (place) => kept.get(place) ?? null,
      write: (place, value) => {
        state.writes++;
        if (value === null) kept.delete(place);
        else kept.set(place, value);
      },
      now: () => state.now,
    });
  return { kept, state, start };
}

const ENG = draftKeyOf("eng");
const settled = () => new Promise((r) => setTimeout(r, DRAFT_SAVE_MS + 50));

describe("the words left unsent in a conversation's field", () => {
  test("they are back in that field after the system closed the app, and in no other", async () => {
    const { start } = phone();
    const app = start();
    app.set(ENG, "I was going to say");
    app.set(draftKeyOf("eng", "t1"), "in the thread");
    await settled();
    const again = start();
    expect(again.get(ENG)).toBe("I was going to say");
    expect(again.get(draftKeyOf("eng", "t1"))).toBe("in the thread");
    expect(again.get(draftKeyOf("design"))).toBe("");
  });

  test("typing is written down once it settles; leaving the app writes it at once, and nothing when nothing changed", async () => {
    const { state, start } = phone();
    const app = start();
    for (const words of ["a", "ag", "ago", "agora"]) app.set(ENG, words);
    expect(state.writes).toBe(0);
    app.flush();
    expect(state.writes).toBe(1);
    expect(start().get(ENG)).toBe("agora");
    // The field opened again with its own words, and the app left again.
    app.set(ENG, "agora");
    app.flush();
    await settled();
    expect(state.writes).toBe(1);
  });

  test("sent or erased, they are gone at once: an app closed right after a send opens with an empty field", () => {
    const { kept, state, start } = phone();
    const app = start();
    app.set(ENG, "sent now");
    app.flush();
    app.set(ENG, "");
    expect(start().get(ENG)).toBe("");
    expect(kept.has(state.place)).toBe(false);
  });

  test("the lists hear of words left once their field closes, never at each key, and until they stop listening", () => {
    const { state, start } = phone();
    const app = start();
    const heard: string[] = [];
    const stop = app.subscribe(() => heard.push(app.get(ENG)));
    for (const words of ["a", "ag", "agora"]) app.set(ENG, words);
    expect(heard).toEqual([]);
    app.left();
    expect(heard).toEqual(["agora"]);
    // Written down by then: the app may be closed from the list.
    expect(state.writes).toBe(1);
    expect(start().get(ENG)).toBe("agora");
    stop();
    app.set(ENG, "");
    app.left();
    expect(heard).toEqual(["agora"]);
  });

  test("one account's words never wait in another's field of the same channel, and signing out leaves none", () => {
    const { kept, state, start } = phone();
    const app = start();
    const ana = "https://app.example.com";
    const joao = "https://app.example.com#joao";
    app.set(ENG, "from Ana");
    app.flush();
    state.place = joao;
    expect(app.get(ENG)).toBe("");
    app.set(ENG, "from João");
    app.flush();
    state.place = ana;
    expect(app.get(ENG)).toBe("from Ana");
    app.forget(ana);
    expect(app.get(ENG)).toBe("");
    expect([...kept.keys()]).toEqual([joao]);
  });

  test("a session that ended by itself: the same person finds their words there, anyone else none", () => {
    const { kept, state, start } = phone();
    const at = state.place;
    const app = start();
    app.belongTo(at, "ana");
    app.set(ENG, "from Ana");
    app.flush();
    const again = start();
    again.belongTo(at, "ana");
    expect(again.get(ENG)).toBe("from Ana");
    const next = start();
    next.belongTo(at, "joao");
    expect(next.get(ENG)).toBe("");
    expect(kept.size).toBe(0);
    next.set(ENG, "from João");
    next.flush();
    next.belongTo(at, "joao");
    expect(next.get(ENG)).toBe("from João");
    next.belongTo(at, "ana");
    expect(next.get(ENG)).toBe("");
  });

  test("words typed as the account signs out aren't written back after it", async () => {
    const { kept, state, start } = phone();
    const app = start();
    app.set(ENG, "half a sentence");
    app.forget(state.place);
    await settled();
    expect(kept.size).toBe(0);
  });

  test("after 30 days they are old news", () => {
    const { state, start } = phone();
    const app = start();
    app.set(ENG, "long ago");
    app.flush();
    state.now += DRAFT_TTL_MS + 1;
    expect(start().get(ENG)).toBe("");
  });
});
