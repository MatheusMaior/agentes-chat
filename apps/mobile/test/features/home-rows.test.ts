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
    const next = channel({ unreadCount: 7 });
    expect(old.key).toBe(next.key);
    expect(read(old).badge).toBe(2);
    expect(read(next).badge).toBe(7);
  });

  test("a channel: who said its last line and what, its time and its count", async () => {
    const ctx = await context();
    const facts = rowFacts(channel(), undefined, ctx);
    expect(facts.line).toEqual({ kind: "last", lead: "Theo", text: "Bom dia" });
    expect(facts.label).toBe("Theo: Bom dia");
    expect(facts.badge).toBe(2);
    expect(facts.mention).toBe(false);
    expect(facts.time).toBe(`at ${at(5).slice(11, 16)}`);
    expect(facts.place).toBeNull();
    // A mention of me is the row's number, as on the web.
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
  test("Conversas and its Ver todos draw the same rows: a swipe to pin or silence, the long press's menu", () => {
    const home = src("chats/ChatsScreen.tsx");
    const all = src("chats/ConversationListScreen.tsx");
    for (const screen of [home, all]) {
      expect(screen).toContain("<HomeRow");
      expect(screen).toContain("facts={factsOf(r, agentStateOf(r))}");
      expect(screen).toContain("onMute={muteRow}");
      expect(screen).toContain("useConversationRows()");
    }
    expect(home).toContain("onHold={menus.openRowMenu}");
    expect(home).toContain("holdActions={menus.rowActionsOf}");
    expect(all).toContain("const { openRowMenu, rowActionsOf, pinLabelOf } = useRowMenus();");
    expect(all).toContain("onHold={openRowMenu}");
    expect(all).toContain("holdActions={rowActionsOf}");
    // Ver todos: the home's large title, rows of its shape while it loads (never "Loading…"), the sheet its menu needs.
    expect(all).toContain('<PushedHeader title={t("mobile.chats.recent")} solid={false} largeTitle />');
    expect(all).toContain("<SkeletonList rows={6} />");
    expect(all).not.toContain("mobile.common.loading");
    expect(all).toContain("<SheetHostProvider>");
    const row = src("chats/HomeRow.tsx");
    expect(row).toContain("export const HomeRow = memo(");
    expect(row).toContain("<SwipeRow right={panes}>");
  });

  test("the long press offers Duplicar canal to who manages the channel, as the web's menu, and opens the copy", () => {
    const menus = src("channel-sectors/menus.tsx");
    expect(menus).toContain("...(channel && managesChannel(channel, meId, org)");
    expect(menus).toContain('label: t("channel.duplicate")');
    expect(menus).toContain("router.push(chatHref(copy.id))");
    expect(menus).toContain('onError: (e) => toast({ title: errorText(t, e), icon: "x" })');
  });

  test("Ver todos draws only the rows near the screen: a list, not every row in a scroll view", () => {
    const all = src("chats/ConversationListScreen.tsx");
    // Each row is a swipe with its own face: hundreds of conversations never mount at once on the push.
    expect(all).toContain("<FlatList");
    expect(all).not.toContain("rows.map(");
    expect(all).toContain("windowSize={ROW_WINDOW}");
    // The screen's first scroll view, so the system's large title folds over it, the rows in the readable column.
    expect(all).toContain('contentInsetAdjustmentBehavior="automatic"');
    expect(all).toContain("paddingHorizontal: side");
    // The stand-ins, the failure and the first step are what the empty list shows.
    expect(all).toContain("ListEmptyComponent={");
  });

  test("See all chats on Android, as the other pushed lists with a large title: the bars' tone once rows pass under the bar, a band behind the navigation buttons", () => {
    const all = src("chats/ConversationListScreen.tsx");
    // The bar takes the bars' tone as the rows scroll under it; in a pane the bar is the pane's, with nothing to tone.
    expect(all).toContain("const onScroll = useScrolledBar(usePane() === null);");
    expect(all).toContain("{...(onScroll ? { onScroll, scrollEventThrottle: 16 } : {})}");
    // Three-button navigation keeps a band in the list's color over the rows: the screen's last piece, over the list.
    expect(all).toMatch(/<\/FocusLive>\s*<NavBarScrim color=\{c\.bg\} \/>\s*<\/>/);
  });

  test("a row reads nothing itself: no directory, presence or clock per row, one minute's clock for the list", () => {
    const row = src("chats/ConversationRowView.tsx");
    const item = row.slice(
      row.indexOf("export const ConversationItem"),
      row.indexOf("export const ConversationRowView"),
    );
    for (const hook of ["useDirectory(", "usePresenceOf(", "useNow(", "useAgentWorkLine(", "useWhen("])
      expect({ hook, read: item.includes(hook) }).toEqual({ hook, read: false });
    expect(src("chats/useRows.ts")).toContain("const now = useNow(WORK_TICK_MS);");
  });

  test("work on a row is the face of who works, in its aura, never an orbit beside it (ADR 0084 §26)", () => {
    const row = src("chats/ConversationRowView.tsx");
    const strip = src("chats/PinnedStrip.tsx");
    for (const file of [row, strip]) expect(file).not.toContain("PixelOrbit");
    // A thread's worker in its last reply's place; a channel's agents at work, each in its group's face.
    expect(row).toContain('<AgentFace agentId={worker} size={AVATAR} mode="run" live={live} />');
    expect(row).toContain("working={facts.working}");
    // The rows' one list of who works now tells which channel each works in.
    expect(src("chats/useRows.ts")).toContain("workingIn: (id) => atWork.get(id) ?? NOBODY,");
  });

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

  test("the home never sways: lists glide to a new place in a set time, rows fade in where they stand, no hop", () => {
    const section = src("chats/HomeSection.tsx");
    expect(section).toContain(
      "export const LIST_MOVE = LinearTransition.duration(motion.panel).easing(motion.easeInOut);",
    );
    expect(section).not.toContain("springify");
    expect(section).toContain("const look = useAnimatedStyle(() => ({ opacity: shown.get() }));");
    expect(section).not.toContain("translateY");
    const entrance = src("chats/HomeEntrance.tsx");
    expect(entrance).not.toContain("withSpring");
    expect(entrance).toContain('return { mode: awake ? ("idle" as const) : ("sleep" as const) };');
  });

  test("a finger only starting a scroll lights no row; the finger landing already asks for the conversation", () => {
    const section = src("chats/HomeSection.tsx");
    const seeAll = section.slice(section.indexOf("export function SeeAllRow"));
    // A list row: `RowPressable` holds its light back by the row press delay.
    expect(seeAll).toContain("<RowPressable onPress={onPress} hold");
    expect(section.slice(0, section.indexOf("export function SeeAllRow"))).toContain(
      "unstable_pressDelay={ROW_PRESS_DELAY}",
    );
    // The prefetch starts on touch-down, not after the press delay (it started only a few ms before the push): the
    // messages and what the rows wait for (`prefetchConversation`), a thread's replies too; fresh ones aren't read
    // again.
    const row = src("chats/ConversationRowView.tsx");
    expect(row).toContain("onTouchStart={warm}");
    expect(row).toContain("const prefetch = usePrefetchConversation(orgId);");
    expect(row).toContain(
      'if (r.channelId) prefetch(r.channelId, r.kind === "thread" || r.kind === "mission" ? r.threadId : null);',
    );
    const ui = (file: string) => readFileSync(join(import.meta.dir, "../../src/ui", file), "utf8");
    // Android's row ripples under the finger instead of holding a light.
    expect(ui("ListRow.tsx")).toMatch(
      /<RowPressable\s+android_ripple=\{rippleOf\(c\.ripple\)\}\s+\{\.\.\.press\}\s+hold=\{opens && !ANDROID\}/,
    );
    expect(ui("RowPressable.tsx")).toContain("unstable_pressDelay = ROW_PRESS_DELAY,");
    expect(ui("RowPressable.tsx")).toContain("onPressIn?.(e);");
  });

  test("the home's sky is already there under the splash: the splash's ring opens on it, nothing fades in", () => {
    const home = src("chats/ChatsScreen.tsx");
    expect(home).toContain("<GreetingSky />");
    expect(home).not.toContain("SKY_ARRIVE_MS");
  });
});

test("a row's, a pinned face's and a sector's long press is felt as it takes, before its menu opens", () => {
  // iOS's preview menu gives its own; elsewhere (Android, beside the open conversation) the hold opens our sheet.
  const row = src("chats/ConversationRowView.tsx");
  expect(row).toMatch(/onLongPress: \(\) => \{\s*haptics\.medium\(\);\s*onHold\(r\);\s*\}/);
  const section = src("chats/HomeSection.tsx");
  expect(section).toMatch(/onLongPress: \(\) => \{\s*haptics\.medium\(\);\s*held\.onPress\(\);\s*\}/);
  // A part of Conversas held: on iOS the system's menu over the lifted header, as a message's; elsewhere our sheet.
  expect(section).toContain("const system = hold && !menu && HAS_SYSTEM_MENU ? hold : null;");
  expect(section).toContain("onPress: () => void showActionSheet(title, hold.actions)");
  expect(section).toMatch(/\bsystem \? \([\s\S]*?<SystemMenu\b[\s\S]*?\{head\}\s*<\/SystemMenu>/);
});
