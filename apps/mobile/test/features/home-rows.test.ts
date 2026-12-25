import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildConversations, type ConversationRow } from "../../src/features/chats/logic";
import type { RowState } from "../../src/features/chats/now";
import {
  createRowReader,
  lastUnsent,
  lineWords,
  type RowContext,
  reuseByKey,
  rowFacts,
  samePlain,
  withOwnWords,
} from "../../src/features/chats/rowFacts";
import { agent, at, thread, translator } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");

const ada = agent({ id: "a-ada", name: "Ada", appearance: { color: "indigo" } });
const NOW = new Date(2026, 9, 17, 15, 0).getTime();

async function context(over: Partial<RowContext> = {}): Promise<RowContext> {
  const t = await translator("en");
  const agents = new Map([[ada.id, ada]]);
  return {
    t,
    locale: "en",
    now: NOW,
    dir: {
      agentById: agents,
      nameOf: (who) =>
        who?.type === "agent" ? (agents.get(who.id ?? "")?.name ?? "") : who?.id === "u-theo" ? "Theo" : "",
    },
    presence: { person: () => null, agent: () => null },
    channelName: () => undefined,
    org: null,
    short: (iso) => `at ${iso.slice(11, 16)}`,
    ...over,
  };
}

const channel = (over: Record<string, unknown> = {}) =>
  buildConversations({
    channels: [
      {
        id: "c-vendas",
        name: "vendas",
        topic: "",
        isMember: true,
        unreadCount: 2,
        mentionCount: 0,
        lastMessage: {
          authorType: "person",
          authorId: "u-theo",
          authorName: "Theo",
          preview: "Bom dia",
          createdAt: at(5),
        },
        ...over,
      },
    ] as never,
    dms: [],
    threads: [],
  })[0] as ConversationRow;

const agentDm = (): ConversationRow => ({
  kind: "dm",
  key: "d:c-ada",
  channelId: "c-ada",
  with: { type: "agent", id: ada.id, name: "Ada", handle: "ada" },
  last: null,
  at: at(30),
  unread: 0,
  working: false,
});

describe("a conversation's row says it from plain values, worked out once per screen", () => {
  test("the conversations list identifies a thread preview without moving the DM entry", async () => {
    const ctx = await context();
    const read = (threadId?: string) => {
      const [row] = buildConversations({
        channels: [],
        threads: [],
        dms: [
          {
            channelId: "c-ada",
            with: { type: "agent", id: ada.id, name: "Ada", handle: "ada" },
            lastMessage: { id: "msg", body: "Done", threadId, createdAt: at(5), authorType: "agent" },
            unread: 1,
          },
        ],
      });
      if (!row) throw new Error("missing DM");
      expect(row.key).toBe("d:c-ada");
      return rowFacts(row, undefined, ctx);
    };
    expect(read("root").line).toMatchObject({ kind: "last", text: "Thread · Done" });
    expect(read().line).toMatchObject({ kind: "last", text: "Done" });
  });

  test("a screen formats a stable row once and refreshes it on a new clock or directory", async () => {
    const reader = createRowReader();
    let calls = 0;
    const ctx = await context({
      short: () => {
        calls++;
        return "10:15";
      },
    });
    const read = reader(ctx);
    const row = channel();
    const first = read(row);
    expect(read(row)).toBe(first);
    expect(calls).toBe(1);
    const tick = reader({ ...ctx, now: ctx.now + 60_000 });
    expect(tick(row)).toBe(first);
    expect(calls).toBe(2);
    const later = reader({ ...ctx, short: () => "Yesterday", workingIn: () => [ada.id] });
    expect(later(row)).toMatchObject({ time: "Yesterday", working: [ada.id] });
    expect(read(row).time).toBe("10:15");
  });

  test("an agent starting work or a new message with the same conversation key never uses an old preview", async () => {
    const read = createRowReader()(await context());
    const dm = agentDm();
    const original = read(dm);
    const hold = { kind: "computer", computer: "Mac" } as const;
    const waiting = read(dm, hold);
    expect(waiting).not.toBe(original);
    expect(read(dm, hold)).toBe(waiting);
    expect(read(dm)).toEqual(original);
    const old = channel();
    const next = channel({ mentionCount: 7 });
    expect(old.key).toBe(next.key);
    expect(read(old).badge).toBe(0);
    expect(read(next).badge).toBe(7);
  });

  test("a channel: who said its last line and what, its time and its count", async () => {
    const ctx = await context();
    const facts = rowFacts(channel(), undefined, ctx);
    expect(facts.line).toEqual({ kind: "last", lead: "Theo", text: "Bom dia" });
    expect(facts.label).toBe("Theo: Bom dia");
    // Unread but nothing for me: bold, no number, as on the web.
    expect(facts.badge).toBe(0);
    expect(facts.mention).toBe(false);
    expect(facts.time).toBe(`at ${at(5).slice(11, 16)}`);
    expect(facts.place).toBeNull();
    // What is for me (a mention, a reply in a thread I follow) is the row's red number, as on the web.
    expect(rowFacts(channel({ mentionCount: 1 }), undefined, ctx)).toMatchObject({ badge: 1, mention: true });
  });

  test("an agent at work: its face works in its aura, what it does in place of its last line", async () => {
    const ctx = await context();
    const facts = rowFacts(
      agentDm(),
      { kind: "working", work: { kind: "run", what: "Corrigir o link" } as never },
      ctx,
    );
    expect(facts.face).toBe("run");
    // Its own face says it: nobody else's face on the row works.
    expect(facts.working).toEqual([]);
    expect(facts.line).toEqual({ kind: "doing", text: "Corrigir o link" });
    expect(facts.label).toBe(ctx.t("mobile.homeNow.doingLabel", { what: "Corrigir o link" }));
  });

  test("an agent in a call says its call over its work, as the web's sidebar", async () => {
    const ctx = await context({ inCall: (id) => (id === ada.id ? "In a call in #standup" : null) });
    const facts = rowFacts(
      agentDm(),
      { kind: "working", work: { kind: "run", what: "Corrigir o link" } as never },
      ctx,
    );
    expect(facts.line).toEqual({ kind: "call", text: "In a call in #standup" });
    expect(facts.label).toBe("In a call in #standup");
    expect(src("chats/ConversationRowView.tsx")).toContain('l.kind === "call"');
  });

  test("a channel with a call going on says so on its row, with how many are in it", async () => {
    const ctx = await context({ callIn: (id) => (id === "c-vendas" ? 3 : 0) });
    const facts = rowFacts(channel(), undefined, ctx);
    expect(facts.line).toEqual({ kind: "call", text: "3 in the call" });
    expect(rowFacts(channel(), undefined, await context()).line.kind).toBe("last");
  });

  test("a channel's agents at work wear their aura in its face, each its own", async () => {
    const working = await context({ workingIn: (id) => (id === "c-vendas" ? [ada.id] : []) });
    expect(rowFacts(channel(), undefined, working).working).toEqual([ada.id]);
    expect(rowFacts(channel(), undefined, await context()).working).toEqual([]);
  });

  test("an agent waiting for its computer dozes, and says so by a clock", async () => {
    const ctx = await context();
    const facts = rowFacts(agentDm(), { kind: "computer", computer: "MacBook" }, ctx);
    expect(facts.face).toBe("rest");
    expect(facts.line).toEqual({ kind: "away", text: ctx.t("mobile.outage.rowWaiting", { computer: "MacBook" }) });
  });

  const waits = (over: Partial<Extract<RowState, { kind: "waiting" }>> = {}): RowState => ({
    kind: "waiting",
    wait: "approval",
    title: "merge PR #128",
    agentId: ada.id,
    ...over,
  });

  test("what waits on you says so and what it is, in one line, in the words it came with", async () => {
    const ctx = await context();
    const facts = rowFacts(agentDm(), waits(), ctx);
    expect(facts.line).toEqual({ kind: "wait", lead: "Needs your OK:", text: "merge PR #128" });
    expect(facts.label).toBe("Needs your OK: merge PR #128");
    expect(facts.face).toBe("idle");
    expect(rowFacts(agentDm(), waits({ wait: "question", title: "Which day?" }), ctx).line).toEqual({
      kind: "wait",
      lead: "Asks:",
      text: "Which day?",
    });
  });

  test("in a channel the line says who asks, in place of its last message", async () => {
    const ctx = await context();
    expect(rowFacts(channel(), waits(), ctx).line).toEqual({
      kind: "wait",
      lead: "Ada needs your OK:",
      text: "merge PR #128",
    });
    // Nobody to name: the request alone.
    expect(rowFacts(channel(), waits({ agentId: null }), ctx).line).toMatchObject({ lead: "Needs your OK:" });
  });

  test("asked with no words of its own, the row says that it waits", async () => {
    const ctx = await context();
    expect(rowFacts(agentDm(), waits({ title: "" }), ctx).line).toEqual({
      kind: "state",
      clock: false,
      word: ctx.t("mobile.homeNow.rowWait.approval"),
      tone: "you",
      rest: "",
    });
  });

  test("what its work waits on me for in a channel of mine is said there, not on its DM too", async () => {
    const dm = { ...agentDm(), last: { author: { type: "agent", id: ada.id } as const, text: "Done." } };
    const since = new Date(NOW - 60_000).toISOString();
    const work = {
      state: "you",
      at: null,
      since,
      ask: null,
      runId: "run",
      channelId: "c-vendas",
      threadId: null,
      channelKind: "channel",
      channelName: "vendas",
      messageId: null,
      forAgentId: null,
      routine: false,
      count: 1,
    };
    const presence = {
      person: () => null,
      agent: () => ({ presence: "online", status: undefined, line: null, noAi: false, work }),
    } as unknown as RowContext["presence"];
    const read = async (joined: boolean) =>
      rowFacts(dm, undefined, await context({ presence, joined: () => joined })).line;
    expect(await read(true)).toMatchObject({ kind: "last", text: "Done." });
    expect(await read(false)).toMatchObject({ kind: "state", tone: "you" });
  });

  test("a DM keeps its last message when the agent scheduled a return in a channel or a thread", async () => {
    const dm = { ...agentDm(), last: { author: { type: "agent", id: ada.id } as const, text: "Report sent." } };
    const at = new Date(NOW + 30 * 60_000).toISOString();
    const preview = async (channelId: string, threadId: string | null) => {
      const ctx = await context({
        presence: {
          person: () => null,
          agent: () => ({
            presence: "online",
            status: undefined,
            line: null,
            noAi: false,
            work: {
              state: "later",
              at,
              since: at,
              ask: null,
              runId: "run",
              channelId,
              threadId,
              channelKind: channelId === dm.channelId ? "dm" : "channel",
              channelName: null,
              messageId: null,
              forAgentId: null,
              routine: false,
              count: 0,
            },
          }),
        },
      });
      return rowFacts(dm, undefined, ctx);
    };
    expect(await preview("c-vendas", null)).toMatchObject({ label: "Report sent.", face: "idle" });
    expect(await preview(dm.channelId, "t")).toMatchObject({ label: "Report sent.", face: "idle" });
    expect((await preview(dm.channelId, null)).line).toMatchObject({ kind: "state", tone: "quiet" });
  });

  test("a queued or closed thread shows no agent working", async () => {
    const ctx = await context();
    const rows = buildConversations({
      channels: [],
      dms: [],
      threads: [
        thread({ id: "in-line", title: "New prices", working: true, worker: ada.id, wait: "queued" }),
        thread({ id: "done", title: "Old prices", working: true, worker: ada.id, state: "closed" }),
      ],
    });
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(rowFacts(row, undefined, ctx)).toMatchObject({ face: "idle", working: [] });
  });

  test("a thread at work: its longest worker's face and how long, the place over its name", async () => {
    const ctx = await context();
    const [row] = buildConversations({
      channels: [],
      dms: [],
      threads: [
        thread({
          id: "t-1",
          channelName: "vendas",
          title: "Preço novo",
          working: true,
          worker: ada.id,
          since: new Date(NOW - 22 * 60_000).toISOString(),
        }),
      ],
    });
    const facts = rowFacts(row as ConversationRow, undefined, ctx);
    expect(facts.working).toEqual([ada.id]);
    expect(facts.line).toEqual({
      kind: "state",
      clock: false,
      word: ctx.t("threads.status.working"),
      tone: "on",
      rest: " · 22 min",
    });
    expect(facts.place).toBe(`${ctx.t("mobile.chats.thread")} · #vendas`);
  });

  test("a teammate's private agent says whose it is by its tag: its owner's first name, or the role that answers for it", async () => {
    const theirs = agent({
      id: "a-ada",
      name: "Ada",
      role: "Writer",
      canTalk: false,
      audienceMode: "owner",
      ownerUserId: "u-theo",
    });
    const roles = agent({ ...theirs, ownerUserId: null, ownerRoleId: "r-eng" });
    const ctxOf = (a: typeof theirs) =>
      context({
        dir: {
          agentById: new Map([[a.id, a]]),
          nameOf: (who) => (who?.id === "u-theo" ? "Theo Lima" : ""),
        },
        roleName: (id) => (id === "r-eng" ? "Engineering" : undefined),
      });
    expect(rowFacts(agentDm(), undefined, await ctxOf(theirs)).role).toBe("Theo's");
    expect(rowFacts(agentDm(), undefined, await ctxOf(roles)).role).toBe("Engineering's");
    // One that answers me keeps its role.
    expect(rowFacts(agentDm(), undefined, await ctxOf({ ...theirs, canTalk: true })).role).toBe("Writer");
  });

  test("words left in its field show over the last message, on one line, and what waits on me stays over them", async () => {
    const ctx = await context();
    const quiet = rowFacts(channel(), undefined, ctx);
    const none = { unsent: null, draft: "" };
    expect(withOwnWords(quiet, none, ctx.t)).toBe(quiet);
    const left = withOwnWords(quiet, { ...none, draft: " About the prices:\n\nthe new list " }, ctx.t);
    expect(left.line).toEqual({ kind: "draft", lead: "Draft:", text: "About the prices: the new list" });
    expect(left.label).toBe("Draft: About the prices: the new list");
    // The count and the time stay the conversation's.
    expect([left.badge, left.time]).toEqual([quiet.badge, quiet.time]);
    const asked = rowFacts(
      channel(),
      { kind: "waiting", wait: "approval", agentId: ada.id, title: "Merge PR #131" } as RowState,
      ctx,
    );
    expect(asked.line.kind).toBe("wait");
    expect(withOwnWords(asked, { ...none, draft: "ok" }, ctx.t)).toBe(asked);
  });

  test("my message that waits for the connection shows on its own conversation's row, the last one sent there", async () => {
    const ctx = await context();
    const waiting = [
      { channelId: "c-vendas", threadId: null, body: "one" },
      { channelId: "c-vendas", threadId: "t1", body: "in the thread" },
      { channelId: "c-vendas", threadId: null, body: "two" },
      { channelId: "c-ada", threadId: null, body: "to Ada" },
    ];
    expect(lastUnsent(waiting, { channelId: "c-vendas", threadId: null })?.body).toBe("two");
    expect(lastUnsent(waiting, { channelId: "c-vendas", threadId: "t1" })?.body).toBe("in the thread");
    expect(lastUnsent(waiting, { channelId: "c-ops", threadId: null })).toBeNull();
    const quiet = rowFacts(channel(), undefined, ctx);
    // Over a draft too, and over what waits on me: it is what I just did there.
    const held = withOwnWords(quiet, { unsent: "two", draft: "and three" }, ctx.t);
    expect(held.line).toEqual({ kind: "unsent", text: "two" });
    expect(held.label).toBe("two. Goes out when the connection is back");
    // A file alone has no words of its own.
    expect(withOwnWords(quiet, { unsent: "", draft: "" }, ctx.t).line).toEqual({
      kind: "unsent",
      text: "Goes out when the connection is back",
    });
  });

  test("a line's words are new when what it says changes, not when its time ticks", () => {
    const state = (word: string, rest: string) => lineWords({ kind: "state", clock: false, word, tone: "on", rest });
    expect(state("Working", " · 21 min")).toBe(state("Working", " · 22 min"));
    expect(state("Working", " · 22 min")).not.toBe(state("Waiting for you", " · 22 min"));
    expect(lineWords({ kind: "last", lead: "Theo", text: "Hi" })).not.toBe(
      lineWords({ kind: "last", lead: "Ada", text: "Hi" }),
    );
  });

  test("a row kept while nothing in it changes: the same object, so its memoized drawing stays", async () => {
    const ctx = await context();
    const one = channel();
    const again = channel();
    expect(one).not.toBe(again);
    expect(samePlain(one, again)).toBe(true);
    const first = reuseByKey(new Map(), [one]);
    const second = reuseByKey(first.byKey, [again, agentDm()]);
    expect(second.list[0]).toBe(one);
    // A changed row is the new one.
    const third = reuseByKey(second.byKey, [channel({ unreadCount: 3 })]);
    expect(third.list[0]).not.toBe(one);
    expect(samePlain(rowFacts(one, undefined, ctx), rowFacts(again, undefined, ctx))).toBe(true);
  });
});
