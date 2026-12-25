import { describe, expect, test } from "bun:test";
import type { LiveRun, SecretRequest } from "@agenteschat/client";
import { firstChange } from "@agenteschat/client/lib/proposals";
import type { ConversationWait } from "@agenteschat/client/lib/waiting";
import {
  APPROVAL_TTL_MS,
  AskStore,
  approvalMayWait,
  askEndedAt,
  asksAtEnd,
  cardShows,
  cardsWaiting,
  changeCardsOf,
  lastDecidedAt,
  MAX_TIMER_MS,
  type Measurable,
  mayAsk,
  type PendingAsk,
  SHOWN_MIN_PX,
  saidAway,
  scrolledSince,
  secretRequestOf,
  timerDelay,
} from "../../src/features/chat/ask-store";
import { awayAskNotice, lineStops, waitingNotice, workingEntries } from "../../src/features/chat/logic";
import { translator } from "./fixtures";

const ask = (id: string, order: number, over: Partial<PendingAsk> = {}): PendingAsk => ({
  id,
  kind: "approval",
  agentId: "dev",
  what: `Enviar o relatório ${id}`,
  messageId: `m-${id}`,
  order,
  ...over,
});

const card = (): Measurable => ({ measureInWindow: () => {} });

describe("the requests waiting in a conversation", () => {
  test("nothing is out of view until the screen has looked once, so the line never flashes on open", () => {
    const store = new AskStore();
    store.put(ask("a", 3));
    expect(store.getAway()).toBeNull();
    store.setHidden(["a"]);
    expect(store.getAway()).toEqual({ ask: ask("a", 3), more: 0 });
  });

  test("a request the screen hasn't looked at yet counts as in view", () => {
    const store = new AskStore();
    store.setHidden([]);
    store.put(ask("a", 1));
    expect(store.getAway()).toBeNull();
  });

  test("the first out of view in the conversation's order, and how many more", () => {
    const store = new AskStore();
    store.put(ask("late", 9));
    store.put(ask("early", 2));
    store.put(ask("seen", 5));
    store.setHidden(["late", "early"]);
    expect(store.getAway()?.ask.id).toBe("early");
    expect(store.getAway()?.more).toBe(1);
  });

  test("sent to its end, the list takes what shows there as in view from the touch until it lands", () => {
    const store = new AskStore();
    store.put(ask("up", 1));
    store.put(ask("last", 9));
    store.setHidden(["up", "last"]);
    let told = 0;
    store.subscribe(() => {
      told += 1;
    });
    store.headFor(["last"]);
    expect(store.getAway()).toEqual({ ask: ask("up", 1), more: 0 });
    // The looks on the way still find both out of view: nothing comes back.
    store.setHidden(["up", "last"], true);
    expect(store.getAway()).toEqual({ ask: ask("up", 1), more: 0 });
    // Landed, with the last one in view: nothing more to say.
    store.setHidden(["up"]);
    expect(told).toBe(1);
    // Read up again, it is out of view as ever.
    store.setHidden(["up", "last"], true);
    expect(store.getAway()).toEqual({ ask: ask("up", 1), more: 1 });
  });

  test("a list that never got there, or that the person took on the way, says the request is out of view again", () => {
    const store = new AskStore();
    store.put(ask("a", 1));
    store.setHidden(["a"]);
    store.headFor(["a"]);
    expect(store.getAway()).toBeNull();
    // The same answer as before the touch, and still news: the list no longer goes there.
    store.setHidden(["a"]);
    expect(store.getAway()?.ask.id).toBe("a");
  });

  test("in use, a request in view is said to be out of it only when two looks in a row find it so", () => {
    const store = new AskStore();
    store.put(ask("a", 1));
    store.setHidden([]);
    // The keyboard came up and the list has not said it moved: one more look is owed, and nothing said.
    expect(store.look(["a"], false)).toBe(true);
    expect(store.getAway()).toBeNull();
    expect(store.look([], false)).toBe(false);
    // Read up for good.
    expect(store.look(["a"], false)).toBe(true);
    expect(store.look(["a"], false)).toBe(false);
    expect(store.getAway()?.ask.id).toBe("a");
    // Back in view: at once.
    expect(store.look([], false)).toBe(false);
    expect(store.getAway()).toBeNull();
  });

  test("sent to its end, a list that rests short of a request says so at its second look there", () => {
    const store = new AskStore();
    store.put(ask("a", 1));
    store.setHidden(["a"]);
    store.headFor(["a"]);
    // On the way it is no news, however often it is looked at.
    expect(store.look(["a"], true)).toBe(false);
    expect(store.look(["a"], true)).toBe(false);
    expect(store.look(["a"], false)).toBe(true);
    expect(store.getAway()).toBeNull();
    expect(store.look(["a"], false)).toBe(false);
    expect(store.getAway()?.ask.id).toBe("a");
  });

  test("a card shows at the list's end when what comes after its message leaves 40 points of it", () => {
    const bottoms: Record<string, number | null> = { "m-near": 1000, "m-far": 300, "m-unmeasured": null };
    const at = { bottomOf: (id: string) => bottoms[id] ?? null, end: 1200, room: 500 };
    const asks = [ask("near", 1), ask("far", 2), ask("unmeasured", 3), ask("gone", 4)];
    expect(asksAtEnd(asks, at)).toEqual(["near"]);
    // The last message itself, over the keyboard's short room; and one the line of who works could cover.
    expect(asksAtEnd([ask("near", 1)], { ...at, end: 1000, room: 200 })).toEqual(["near"]);
    expect(asksAtEnd([ask("near", 1)], { ...at, room: 300 })).toEqual([]);
  });

  test("a card is looked at where the list is now, not where React Native last heard it was", () => {
    // Put at its end 2400 down as it opens: React Native still places what is in it as if it were at its top.
    const since = scrolledSince({ frame: 0, content: 0, scroll: 2400 });
    const band = { top: 116, bottom: 700 };
    expect(cardShows(2900, 180, band)).toBe(false);
    expect(cardShows(2900 - since, 180, band)).toBe(true);
    // One near the top of what is loaded is measured in the band, and is far above it.
    expect(cardShows(300, 180, band)).toBe(true);
    expect(cardShows(300 - since, 180, band)).toBe(false);
    // Once it has heard, the places are the list's own (a list that starts under something else on the screen too).
    expect(scrolledSince({ frame: 60, content: 60 - 2400, scroll: 2400 })).toBe(0);
  });

  test("out of view, back in view, out again", () => {
    const store = new AskStore();
    store.put(ask("a", 1));
    store.put(ask("b", 2));
    store.setHidden(["a", "b"]);
    expect(store.getAway()).toEqual({ ask: ask("a", 1), more: 1 });
    store.setHidden(["b"]);
    expect(store.getAway()).toEqual({ ask: ask("b", 2), more: 0 });
    store.setHidden([]);
    expect(store.getAway()).toBeNull();
    store.setHidden(["a"]);
    expect(store.getAway()?.ask.id).toBe("a");
  });

  test("a request that stops waiting leaves the line, and the next one takes it", () => {
    const store = new AskStore();
    store.put(ask("a", 1));
    store.put(ask("b", 2));
    store.setHidden(["a", "b"]);
    store.drop("a");
    expect(store.getAway()).toEqual({ ask: ask("b", 2), more: 0 });
  });

  test("answered here: gone at once, and a late report can't bring it back", () => {
    const store = new AskStore();
    store.put(ask("a", 1));
    store.setHidden(["a"]);
    store.settle("a");
    expect(store.getAway()).toBeNull();
    expect(store.hasWaiting()).toBe(false);
    store.put(ask("a", 1));
    expect(store.hasWaiting()).toBe(false);
    expect(store.getAway()).toBeNull();
  });

  test("the line hears only when what it shows changes", () => {
    const store = new AskStore();
    let heard = 0;
    const off = store.subscribe(() => {
      heard += 1;
    });
    store.put(ask("a", 1));
    expect(heard).toBe(0);
    store.setHidden(["a"]);
    expect(heard).toBe(1);
    store.setHidden(["a"]);
    store.put(ask("a", 1));
    store.put(ask("b", 4));
    expect(heard).toBe(1);
    store.setHidden(["a", "b"]);
    expect(heard).toBe(2);
    store.put(ask("a", 1, { what: "Enviar o relatório de outubro" }));
    expect(heard).toBe(3);
    off();
    store.setHidden([]);
    expect(heard).toBe(3);
  });

  test("the screen is asked to look when a request comes, or its card is drawn or goes", () => {
    const store = new AskStore();
    let looks = 0;
    store.watch(() => {
      looks += 1;
    });
    store.put(ask("a", 1));
    expect(looks).toBe(1);
    store.put(ask("a", 1));
    expect(looks).toBe(1);
    const drawn = card();
    const gone = store.register("a", drawn);
    expect(store.cardOf("a")).toBe(drawn);
    expect(looks).toBe(2);
    gone();
    expect(store.cardOf("a")).toBeUndefined();
    expect(looks).toBe(3);
  });

  test("a card drawn again keeps its place when the old one leaves after it", () => {
    const store = new AskStore();
    const old = card();
    const fresh = card();
    const oldGone = store.register("a", old);
    store.register("a", fresh);
    oldGone();
    expect(store.cardOf("a")).toBe(fresh);
  });
});

describe("the request dock over the composer", () => {
  const ids = (store: AskStore) => store.getDock().entries.map((e) => e.messageId);

  test("one entry per asking message, in the conversation's order, the oldest in front", () => {
    const store = new AskStore(true);
    store.put(ask("b", 5));
    store.put(ask("a", 2));
    store.put(ask("c", 9, { messageId: "m-b" }));
    expect(ids(store)).toEqual(["m-a", "m-b"]);
    expect(store.getDock().entries[1]?.ids).toEqual(["b", "c"]);
    expect(store.getDock().front).toBe("m-a");
  });

  test("docked, no request is ever out of view: the line above the composer never says one", () => {
    const store = new AskStore(true);
    store.put(ask("a", 1));
    store.setHidden(["a"]);
    expect(store.getAway()).toBeNull();
    expect(store.docked(["a"])).toBe(true);
    expect(store.docked(["z"])).toBe(false);
  });

  test("a store that doesn't dock keeps its cards where they are", () => {
    const store = new AskStore();
    store.put(ask("a", 1));
    expect(store.docked(["a"])).toBe(false);
    expect(store.getDock().entries).toEqual([]);
  });

  test("an approval from elsewhere docks even with inline local cards, and cannot reappear after deciding", () => {
    const store = new AskStore();
    const elsewhere = [{ messageId: "elsewhere", id: "other" }];
    store.put(ask("local", 1));
    store.setElsewhere(elsewhere);
    expect(ids(store)).toEqual(["elsewhere"]);
    expect(store.waiting().map((a) => a.id)).toEqual(["local"]);
    store.fold(true);
    expect(store.getDock().folded).toBe(true);
    store.settle("other");
    store.setElsewhere(elsewhere);
    expect(ids(store)).toEqual([]);
    store.setElsewhere([{ messageId: "elsewhere", id: "next" }]);
    expect(store.getDock()).toMatchObject({ front: "elsewhere", folded: false });
    store.setElsewhere([]);
    expect(store.getDock().front).toBeNull();
  });

  test("an approval arriving before its message stays in front once the local card takes over", () => {
    const store = new AskStore(true);
    const approval = ask("a", 1);
    store.setElsewhere([approval]);
    expect(store.getDock().front).toBe(approval.messageId);
    store.put(approval);
    expect(ids(store)).toEqual([approval.messageId]);
    store.setElsewhere([]);
    expect(store.getDock().front).toBe(approval.messageId);
    expect(store.docked([approval.id])).toBe(true);
    store.settle(approval.id);
    expect(ids(store)).toEqual([]);
  });

  test("a single dock steps from local cards to other conversations and back", () => {
    const store = new AskStore(true);
    store.setElsewhere([{ messageId: "other", id: "b" }]);
    store.put(ask("a", 1));
    expect(ids(store)).toEqual(["m-a", "other"]);
    expect(store.getDock().front).toBe("m-a");
    store.step(1);
    expect(store.getDock().front).toBe("other");
    store.fold(true);
    store.setElsewhere([{ messageId: "other", id: "c" }]);
    expect(store.getDock()).toMatchObject({ front: "other", folded: false });
    store.setElsewhere([]);
    expect(store.getDock().front).toBe("m-a");
  });

  test("what the dock said is not said again by the card that comes back to its message", () => {
    // Docked while it waits, and for the moment its card says how it went.
    let said = saidAway(false, true, true);
    said = saidAway(said, true, false);
    expect(said).toBe(true);
    // The dock let it go: its message shows how it ended, with nothing to play.
    said = saidAway(said, false, false);
    expect(said).toBe(true);
    // The decision didn't go through and it waits in its message: decided there, its key says it.
    said = saidAway(said, false, true);
    expect(said).toBe(false);
    expect(saidAway(said, false, false)).toBe(false);
  });

  test("its steps go round the stack, and a stub brings its card forward, open", () => {
    const store = new AskStore(true);
    for (const [id, order] of [
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ] as const)
      store.put(ask(id, order));
    store.step(-1);
    expect(store.getDock()).toMatchObject({ front: "m-c" });
    store.step(1);
    expect(store.getDock()).toMatchObject({ front: "m-a" });
    store.fold(true);
    expect(store.getDock().folded).toBe(true);
    const flash = store.getDock().flash;
    store.show("m-b");
    expect(store.getDock()).toMatchObject({ front: "m-b", folded: false, flash: flash + 1 });
  });

  test("answered, the request in front gives its place to the one after it", () => {
    const store = new AskStore(true);
    for (const [id, order] of [
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ] as const)
      store.put(ask(id, order));
    store.show("m-b");
    store.settle("b");
    expect(store.getDock().front).toBe("m-c");
    store.settle("c");
    expect(store.getDock().front).toBe("m-a");
  });

  test("a new request opens a folded dock", () => {
    const store = new AskStore(true);
    store.put(ask("a", 1));
    store.fold(true);
    store.put(ask("b", 2));
    expect(store.getDock().folded).toBe(false);
  });

  test("a folded one stays folded as the first request of its card is decided, the others still waiting", () => {
    const store = new AskStore(true);
    store.put(ask("a", 1));
    store.put(ask("b", 1, { messageId: "m-a" }));
    store.fold(true);
    store.settle("a");
    expect(store.getDock()).toMatchObject({ folded: true, entries: [{ messageId: "m-a", ids: ["b"] }] });
  });

  test("an older request that loads goes behind the card a finger is on, whatever was written in it", () => {
    const store = new AskStore(true);
    store.put(ask("b", 5));
    store.hold();
    store.put(ask("a", 2));
    expect(store.getDock().front).toBe("m-b");
    expect(ids(store)).toEqual(["m-a", "m-b"]);
    store.settle("b");
    expect(store.getDock().front).toBe("m-a");
  });

  describe("answered, the front one stays a moment while its card says how it went", () => {
    const STAYS = 20;
    const stack = (...list: string[]) => {
      const store = new AskStore(true, STAYS);
      for (const [i, id] of list.entries()) store.put(ask(id, i + 1));
      return store;
    };

    test("in its place, its message still a stub, then the next one comes forward", async () => {
      const store = stack("a", "b");
      store.settle("a");
      expect(ids(store)).toEqual(["m-a", "m-b"]);
      expect(store.getDock().front).toBe("m-a");
      expect(store.docked(["a"])).toBe(true);
      expect(store.waitingOf(["a"])?.what).toBe("Enviar o relatório a");
      // It asks for nothing any more: only the one after it waits.
      expect(store.waiting().map((a) => a.id)).toEqual(["b"]);
      await Bun.sleep(STAYS * 2);
      expect(ids(store)).toEqual(["m-b"]);
      expect(store.getDock().front).toBe("m-b");
      expect(store.docked(["a"])).toBe(false);
      expect(store.waitingOf(["a"])).toBeNull();
    });

    test("one from another conversation too, which leaves its list as it is decided", async () => {
      const store = new AskStore(false, STAYS);
      store.setElsewhere([{ messageId: "other", id: "o" }]);
      store.setElsewhere([]);
      expect(store.getDock().front).toBe("other");
      await Bun.sleep(STAYS * 2);
      expect(store.getDock().front).toBeNull();
    });

    test("taken back (the server refused the decision), it waits again and nothing takes it away", async () => {
      const store = stack("a", "b");
      store.drop("a");
      store.put(ask("a", 1));
      await Bun.sleep(STAYS * 2);
      expect(ids(store)).toEqual(["m-a", "m-b"]);
      expect(store.getDock().front).toBe("m-a");
    });

    test("one behind it, one folded away and a change that is made leave at once: no card says how they went", () => {
      const behind = stack("a", "b");
      behind.settle("b");
      expect(ids(behind)).toEqual(["m-a"]);
      const folded = stack("a", "b");
      folded.fold(true);
      folded.settle("a");
      expect(ids(folded)).toEqual(["m-b"]);
      const change = new AskStore(true, STAYS);
      change.put(ask("p", 1, { kind: "proposal" }));
      change.settle("p");
      expect(ids(change)).toEqual([]);
    });
  });

  test("its listeners hear only a change", () => {
    const store = new AskStore(true);
    let heard = 0;
    store.subscribeDock(() => heard++);
    store.put(ask("a", 1));
    store.put(ask("a", 1));
    store.fold(false);
    expect(heard).toBe(1);
  });
});

describe("a conversation opened again with a request that waited over its field", () => {
  const front = (store: AskStore) => store.getDock().front;
  /** Opened, the request heard from its probe, and closed with it waiting still. */
  const visit = (place: string) => {
    const store = new AskStore(true, 900, place);
    store.put(ask("a", 3));
    expect(store.heard()).toBe(true);
    store.drop("a", true);
  };

  test("it is there from the first drawing, and its probe saying so again draws nothing", () => {
    visit("again");
    const store = new AskStore(true, 900, "again");
    expect(front(store)).toBe("m-a");
    // Older messages are loaded by now: it sits further down, and is the same request.
    store.put(ask("a", 8));
    expect(store.heard()).toBe(false);
    expect(front(store)).toBe("m-a");
  });

  test("decided meanwhile, it is gone as the probes speak, with nothing to say on its way out", () => {
    visit("decided");
    const told = new AskStore(true, 900, "decided");
    told.drop("a");
    expect(told.getDock().entries).toEqual([]);
    expect(told.heard()).toBe(true);
    // No probe speaks of one whose message is no longer loaded.
    visit("unloaded");
    const silent = new AskStore(true, 900, "unloaded");
    expect(silent.heard()).toBe(true);
    expect(silent.getDock().entries).toEqual([]);
    expect(front(new AskStore(true, 900, "unloaded"))).toBeNull();
  });

  test("answered there it isn't recalled, nor in another conversation, nor where requests stay in their messages", () => {
    visit("here");
    expect(front(new AskStore(true, 900, "elsewhere"))).toBeNull();
    expect(new AskStore(false, 900, "here").waiting()).toEqual([]);
    const store = new AskStore(true, 0, "here");
    store.put(ask("a", 3));
    store.settle("a");
    expect(front(new AskStore(true, 0, "here"))).toBeNull();
  });

  test("with its requests in their messages, the screen is drawn again when one waits", () => {
    const store = new AskStore(false);
    expect(store.heard()).toBe(false);
    store.put(ask("a", 1));
    expect(store.heard()).toBe(true);
  });
});

describe("whether a card shows", () => {
  const band = { top: 100, bottom: 700 };

  test(`${SHOWN_MIN_PX} points between the header and the composer is on screen`, () => {
    expect(cardShows(660, 200, band)).toBe(true);
    expect(cardShows(661, 200, band)).toBe(false);
    expect(cardShows(-100, 240, band)).toBe(true);
    expect(cardShows(-100, 239, band)).toBe(false);
    expect(cardShows(300, 200, band)).toBe(true);
  });

  test("under the floating header or behind the composer is out of view", () => {
    expect(cardShows(0, 80, band)).toBe(false);
    expect(cardShows(720, 300, band)).toBe(false);
  });

  test("a smaller card shows when all of it does; one not laid out yet counts as shown", () => {
    expect(cardShows(300, 30, band)).toBe(true);
    expect(cardShows(690, 30, band)).toBe(false);
    expect(cardShows(5000, 0, band)).toBe(true);
  });
});

describe("which messages may ask something", () => {
  const agent = { type: "agent" as const, id: "dev" };

  test("an agent's message with a request's key", () => {
    expect(mayAsk({ author: agent, meta: { approvalId: "a1" } })).toBe(true);
    expect(mayAsk({ author: agent, meta: { secretRequest: { id: "s1" } } })).toBe(true);
  });

  test("a change an agent proposed may ask the person to make it (ADR 0092, amendment of 2026-12-08)", () => {
    expect(mayAsk({ author: agent, meta: { proposalId: "p1" } })).toBe(true);
    expect(mayAsk({ author: agent, meta: { memoryUpdates: [{ action: "proposed", proposalId: "p1" }] } })).toBe(true);
  });

  test("the cards of changes that may ask: the agent's, and the right hand's unless its decision was handed over", () => {
    const updates = { memoryUpdates: [{ action: "proposed", proposalId: "p1", proposalIds: ["p1", "p2"] }] };
    expect(changeCardsOf(updates)).toEqual([["p1", "p2"]]);
    // What it learned or saved is no change of anyone's setup.
    expect(changeCardsOf({ memoryUpdates: [{ action: "saved", itemId: "m1" }] })).toEqual([]);
    expect(changeCardsOf({ proposalId: "p3" })).toEqual([["p3"]]);
    const settings = { kind: "settings_proposal", forUserId: "u1", proposalIds: ["p4"] };
    expect(changeCardsOf({ actionCard: settings })).toEqual([["p4"]]);
    const handed = { ...settings, delegate: { agentId: "lodi", state: "approved", reason: "" } };
    expect(changeCardsOf({ actionCard: handed })).toEqual([]);
    expect(changeCardsOf(undefined)).toEqual([]);
  });

  test("no such key, or a person's message", () => {
    expect(mayAsk({ author: agent, meta: { consulted: [] } })).toBe(false);
    expect(mayAsk({ author: agent })).toBe(false);
    expect(mayAsk({ author: { type: "person", id: "u1" }, meta: { approvalId: "a1" } })).toBe(false);
  });
});

describe("a secret request in a message", () => {
  const request: SecretRequest = {
    id: "s1",
    agentId: "dev",
    channelId: "c1",
    threadId: null,
    messageId: "m1",
    requestedForUserId: "u1",
    name: "API_TOKEN",
    purpose: "Para publicar o pacote da Acme",
    target: { kind: "env" },
    site: null,
    machineId: "mac1",
    publicKey: "key",
    status: "pending",
    expiresAt: "2026-10-31T12:10:00.000Z",
    deliveredAt: null,
    removed: false,
  };

  test("is read when it is one", () => {
    expect(secretRequestOf({ secretRequest: request })).toEqual(request);
  });

  test("anything else is none", () => {
    expect(secretRequestOf(undefined)).toBeNull();
    expect(secretRequestOf({})).toBeNull();
    expect(secretRequestOf({ secretRequest: "s1" })).toBeNull();
    expect(secretRequestOf({ secretRequest: { ...request, id: 1 } })).toBeNull();
    expect(secretRequestOf({ secretRequest: { ...request, status: undefined } })).toBeNull();
    expect(secretRequestOf({ secretRequest: { ...request, target: null } })).toBeNull();
  });
});

describe("an approval's age", () => {
  const now = Date.parse("2026-10-31T12:00:00.000Z");

  test("one asked less than a day ago may still wait", () => {
    expect(approvalMayWait("2026-10-30T12:00:01.000Z", now)).toBe(true);
  });

  test("one asked a day ago or more has expired, so it isn't asked for", () => {
    expect(APPROVAL_TTL_MS).toBe(24 * 3600_000);
    expect(approvalMayWait("2026-10-30T12:00:00.000Z", now)).toBe(false);
    expect(approvalMayWait("2026-10-01T09:00:00.000Z", now)).toBe(false);
  });

  test("a time it can't read never hides a request", () => {
    expect(approvalMayWait("not a date", now)).toBe(true);
  });

  test("a request that joined the card of an older message waits there, until its own deadline", () => {
    const at = (messageId: string | null, over: { status?: "pending" | "approved"; expiresAt?: string } = {}) => ({
      messageId,
      status: over.status ?? ("pending" as const),
      expiresAt: over.expiresAt ?? "2026-11-01T09:00:00.000Z",
    });
    const waiting = cardsWaiting(
      [
        at("days-ago", { status: "approved" }),
        at("days-ago"),
        at("decided", { status: "approved" }),
        at("run-out", { expiresAt: "2026-10-31T12:00:00.000Z" }),
        at(null),
      ],
      now,
    );
    expect([...waiting]).toEqual(["days-ago"]);
    expect(cardsWaiting(undefined, now).size).toBe(0);
  });
});

describe("a timer to an expiry", () => {
  test("waits the time left, never less than nothing", () => {
    expect(timerDelay(1_000, 400)).toBe(600);
    expect(timerDelay(1_000, 5_000)).toBe(0);
  });

  test("a far expiry is waited for in steps a timer can take", () => {
    expect(timerDelay(40 * 86_400_000, 0)).toBe(MAX_TIMER_MS);
  });
});

describe("a request beside the working line", () => {
  const question: ConversationWait = {
    id: "n1",
    kind: "agent_question",
    asker: { type: "agent", id: "dev" },
    source: { channelId: "c1", messageId: "m1" },
    question: "O relatório está pronto ou ainda falta revisar os gráficos?",
    since: "2026-10-31T12:00:00.000Z",
  };
  const nameOf = () => "Ada";

  test("a local job names the question's task, with the same action for touch and screen readers", async () => {
    const t = await translator("pt-BR");
    const local = { ask: ask("q1", 1, { kind: "question" }), more: 0 };
    const named = awayAskNotice(t, { ...local, workTitle: "Relatório da semana" }, "Ada");
    expect(named.parts).toEqual([
      { bold: true, text: "Ada" },
      { bold: false, text: " · Relatório da semana" },
    ]);
    expect(named.action).toBe(t("work.viewQuestion"));
    expect(named.label).toBe(`Ada · Relatório da semana. ${named.action}`);
    expect(awayAskNotice(t, local, "Ada").label).toBe(`Ada espera uma resposta. ${t("ask.bar.see")}`);
    const approval = { ask: ask("a1", 1), more: 0, workTitle: "Outra tarefa" };
    expect(awayAskNotice(t, approval, "Ada").label).toBe(`Ada espera sua aprovação. ${t("ask.bar.see")}`);
    // With more waiting behind it, a screen reader hears how many, as the pill shows.
    expect(awayAskNotice(t, { ...approval, more: 2 }, "Ada").label).toBe(
      `Ada espera sua aprovação, +2. ${t("ask.bar.see")}`,
    );
  });

  test("a thread gets one short link from the first render, with the full question for a screen reader", async () => {
    const t = await translator("pt-BR");
    const item = { ...question, fromThread: "root" };
    const loading = waitingNotice(t, item, 1, "", nameOf);
    const ready = waitingNotice(t, item, 1, "Relatório da semana", nameOf);
    for (const notice of [loading, ready]) {
      expect(notice).toMatchObject({ kind: "link", title: "Pergunta de Ada", icon: "reply" });
      expect(notice.label).toContain(question.question);
      expect(notice.label).toContain(t("threads.open"));
    }
    expect(ready.label).toContain("Relatório da semana");
  });

  test("a DM is another conversation even though its channel name is null", async () => {
    const t = await translator("en");
    const item = { ...question, fromChannel: null, question: "" };
    const notice = waitingNotice(t, item, 1, t("threads.dm"), nameOf);
    expect(notice).toMatchObject({ kind: "link", title: "Question from Ada", icon: "chat" });
    expect(notice.label).toContain(t("threads.dm"));
  });

  test("an older request in this conversation keeps its preview and avatar", async () => {
    const notice = waitingNotice(await translator("pt-BR"), question, 1, "", nameOf);
    expect(notice).toMatchObject({ kind: "local", avatar: "dev" });
    expect(notice.title).toContain(question.question);
  });
});

describe("the line's stop while it shows a request", () => {
  const run = (over: Partial<LiveRun> & { runId: string; agentId: string }): LiveRun => ({
    channelId: "c1",
    threadId: "m1",
    status: "running",
    ...over,
  });
  const name = (id: string) => id;

  test("one agent at work: the runs of it I may stop (not a guess)", () => {
    const runs = [run({ runId: "p", agentId: "dev", provisional: true }), run({ runId: "r1", agentId: "dev" })];
    const entries = workingEntries(runs, [], name);
    expect(lineStops(entries, runs, () => true).map((r) => r.runId)).toEqual(["r1"]);
    expect(lineStops(entries, runs, () => false)).toEqual([]);
  });
});

describe("when a decided request ended", () => {
  const expiresAt = "2026-11-02T14:00:00.000Z";

  test("when someone decided it, or the deadline of one that ran out; a canceled one has no time", () => {
    const decidedAt = "2026-11-01T14:02:00.000Z";
    expect(askEndedAt({ status: "refused", decidedAt, expiresAt })).toBe(decidedAt);
    expect(askEndedAt({ status: "expired", decidedAt: null, expiresAt })).toBe(expiresAt);
    expect(askEndedAt({ status: "canceled", decidedAt: null, expiresAt })).toBeNull();
  });

  test("a card of proposals closes with its last decision, whatever the rows' order", () => {
    const first = { decidedAt: "2026-11-01T14:02:00.000Z" };
    const last = { decidedAt: "2026-11-01T14:09:00.000Z" };
    expect(lastDecidedAt([last, { decidedAt: null }, first])).toBe(last.decidedAt);
    expect(lastDecidedAt([first, last])).toBe(last.decidedAt);
  });

  test("a card whose rows only went stale has no time", () => {
    expect(lastDecidedAt([{ decidedAt: null }, { decidedAt: null }])).toBeNull();
    expect(lastDecidedAt([])).toBeNull();
  });
});

describe("a proposal's short form", () => {
  test("the first line it adds, past a heading; what it removes when it adds nothing", () => {
    const add = (text: string) => ({ kind: "add" as const, text });
    const del = { kind: "del" as const, text: "Responder em inglês." };
    expect(firstChange([del, add("## Aprendido"), add("- Responder em português.")])?.text).toBe(
      "Responder em português.",
    );
    expect(firstChange([add("## Aprendido")])?.text).toBe("## Aprendido");
    expect(firstChange([del])?.text).toBe("Responder em inglês.");
    expect(firstChange(undefined)).toBeUndefined();
  });
});
