import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildConversations, type ConversationRow } from "../../src/features/chats/logic";
import { createRowReader, type RowContext, reuseByKey, rowFacts, samePlain } from "../../src/features/chats/rowFacts";
import { swipeOffsets } from "../../src/ui/swipe";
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

  test("what waits on you is amber, with what it is", async () => {
    const ctx = await context();
    const facts = rowFacts(agentDm(), { kind: "waiting", wait: "approval", title: "PR #128" }, ctx);
    expect(facts.line).toMatchObject({ kind: "state", mark: null, amber: true, rest: " · PR #128" });
    expect(facts.face).toBe("idle");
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
    expect((await preview(dm.channelId, null)).line).toMatchObject({ kind: "state", status: "neutral" });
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
    expect(facts.line).toMatchObject({
      kind: "state",
      mark: null,
      strong: true,
      word: ctx.t("threads.status.working"),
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

describe("a screen of rows", () => {
  test("a scroll that drifts sideways stays a scroll: a row slides only once the drag is clearly sideways", () => {
    const both = { dragOffsetFromLeft: 24, dragOffsetFromRight: -24 };
    expect(swipeOffsets(true, true, 0)).toEqual(both);
    // The opposite direction must still close the open pane on iOS.
    expect(swipeOffsets(false, true, -1)).toEqual(both);
    expect(swipeOffsets(true, false, 1)).toEqual(both);
  });

  test("a closed row on either system leaves a drag toward an empty side to the screen, including a fast swipe to You", () => {
    const row = swipeOffsets(false, true, 0);
    expect(row.dragOffsetFromLeft).toBeGreaterThan(4096);
    expect(row.dragOffsetFromRight).toBe(-24);
    const reverse = swipeOffsets(true, false, 0);
    expect(reverse.dragOffsetFromLeft).toBe(24);
    expect(reverse.dragOffsetFromRight).toBeLessThan(-4096);
    expect(swipeOffsets(false, false, 0)).toEqual({
      dragOffsetFromLeft: row.dragOffsetFromLeft,
      dragOffsetFromRight: reverse.dragOffsetFromRight,
    });
  });
});
