import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { ApiError } from "../src/api/http";
import {
  applyCallEvent,
  askedNow,
  type CallPresence,
  type CallView,
  callKeys,
  callsWithoutMySeat,
  followMySeat,
  giveUpMySeat,
  holdMySeat,
  presenceWithoutMySeat,
  releaseMySeat,
  withoutMySeat,
} from "../src/calls";

const person = (id: string, state: "in" | "joining" | "left" | "ringing" = "in") =>
  ({ kind: "person", id, state, voice: null }) as const;
const call = (channelId: string, people: CallView["participants"], more: Partial<CallView> = {}): CallView => ({
  id: `call-${channelId}`,
  channelId,
  kind: "channel",
  state: "live",
  startedAt: "2030-01-01T00:00:00Z",
  endedAt: null,
  endReason: null,
  participants: people,
  ...more,
});
const move = (channelId: string, more = {}) => ({
  orgId: "o",
  channelId,
  callId: `call-${channelId}`,
  meId: "me",
  ...more,
});
const states = (calls: readonly CallView[] | undefined) =>
  calls?.map((c) => c.participants.map((p) => `${p.id} ${p.state}`).join(", "));
const both = (channelId = "c") => call(channelId, [person("joao"), person("me")]);

afterEach(() => {
  for (const channelId of ["c", "d", "dm"]) releaseMySeat(channelId);
});

test("while I leave, and for whatever was asked before that is over, my seat is left; asked after it, the server's word", () => {
  const before = askedNow();
  const release = holdMySeat(move("c"));
  const meanwhile = askedNow();
  expect(states(callsWithoutMySeat([both(), both("d")], before))).toEqual(["joao in, me left", "joao in, me in"]);
  expect(states(callsWithoutMySeat([both()]))).toEqual(["joao in, me left"]);
  release();
  expect(withoutMySeat(both(), meanwhile).participants[1]?.state).toBe("left");
  // On another device after all, or the leave failed.
  expect(states(callsWithoutMySeat([both()], askedNow()))).toEqual(["joao in, me in"]);
  expect(states(callsWithoutMySeat([both()]))).toEqual(["joao in, me in"]);
});

test("joined again, the last leave's late answer hides nothing; a ring of mine is never touched", () => {
  const left = holdMySeat(move("c"));
  releaseMySeat("c");
  left();
  expect(states(callsWithoutMySeat([both()], askedNow()))).toEqual(["joao in, me in"]);
  const joining = holdMySeat(move("c"));
  left();
  expect(states(callsWithoutMySeat([both()]))).toEqual(["joao in, me left"]);
  expect(states(callsWithoutMySeat([call("c", [person("joao"), person("me", "ringing")])]))).toEqual([
    "joao in, me ringing",
  ]);
  joining();
});

test("a call that ends with me, or ended, is off the list; an outside meeting goes on", () => {
  const ada = { kind: "agent", id: "ada", state: "in", voice: "on" } as const;
  const release = holdMySeat(move("c"));
  expect(callsWithoutMySeat([call("c", [ada, person("me")])])).toEqual([]);
  expect(callsWithoutMySeat([call("c", [ada, person("me")], { meetingId: "m" })])).toHaveLength(1);
  release();
  const before = askedNow();
  holdMySeat(move("d", { ended: true }))();
  expect(callsWithoutMySeat([both("d")], before)).toEqual([]);
  expect(callsWithoutMySeat([both("d")], askedNow())).toHaveLength(1);
});

test("who is in a call leaves me out of that one alone, in that workspace alone", () => {
  const at = (id: string, channelId: string | null): CallPresence => ({ kind: "person", id, channelId });
  const release = holdMySeat(move("c"));
  const list = [at("me", "c"), at("me", null), at("me", "d"), at("joao", "c")];
  expect(presenceWithoutMySeat("o", list)).toEqual([at("me", "d"), at("joao", "c")]);
  expect(presenceWithoutMySeat("other", list)).toEqual(list);
  release();
});

test("a cache that follows: out at once, through a read already on its way and an event, then read again", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const stop = followMySeat(qc, callKeys);
  const answers: ((calls: CallView[]) => void)[] = [];
  const observer = new QueryObserver(qc, {
    queryKey: callKeys.live("o"),
    queryFn: async () => {
      const asked = askedNow();
      return callsWithoutMySeat(await new Promise<CallView[]>((answer) => answers.push(answer)), asked);
    },
  });
  const unwatch = observer.subscribe(() => undefined);
  const now = () => states(qc.getQueryData<CallView[]>(callKeys.live("o")));
  answers.shift()?.([both()]);
  await Bun.sleep(5);
  expect(now()).toEqual(["joao in, me in"]);
  void qc.invalidateQueries({ queryKey: callKeys.live("o") });
  const release = holdMySeat(move("c"));
  expect(now()).toEqual(["joao in, me left"]);
  answers.shift()?.([both()]);
  await Bun.sleep(5);
  applyCallEvent(qc, "o", { type: "call.updated", call: both() } as never);
  expect(now()).toEqual(["joao in, me left"]);
  release();
  await Bun.sleep(5);
  expect(now()).toEqual(["joao in, me left"]);
  answers.shift()?.([call("c", [person("joao")])]);
  await Bun.sleep(5);
  expect(now()).toEqual(["joao in"]);
  unwatch();
  stop();
});

test("the caches of the call's own workspace follow, whichever is on screen: its lists, who is there and the call itself", () => {
  const qc = new QueryClient();
  const stop = followMySeat(qc, { ...callKeys, call: callKeys.one });
  for (const orgId of ["o", "open"]) {
    qc.setQueryData(callKeys.live(orgId), [both(orgId === "o" ? "c" : "d")]);
    qc.setQueryData(callKeys.presence(orgId), [{ kind: "person", id: "me", channelId: orgId === "o" ? "c" : "d" }]);
  }
  qc.setQueryData(callKeys.one("o", "call-c"), both());
  const release = holdMySeat(move("c"));
  const one = () => states([qc.getQueryData<CallView>(callKeys.one("o", "call-c")) ?? both()]);
  expect(states(qc.getQueryData(callKeys.live("o")))).toEqual(["joao in, me left"]);
  expect(qc.getQueryData<CallPresence[]>(callKeys.presence("o"))).toEqual([]);
  expect(one()).toEqual(["joao in, me left"]);
  expect(states(qc.getQueryData(callKeys.live("open")))).toEqual(["joao in, me in"]);
  expect(qc.getQueryData<CallPresence[]>(callKeys.presence("open"))).toHaveLength(1);
  release();
  expect(qc.getQueryState(callKeys.one("o", "call-c"))?.isInvalidated).toBe(true);
  expect(qc.getQueryState(callKeys.live("open"))?.isInvalidated).toBe(false);
  stop();
});

test("given up, my seat is held till the server answers: told again with none, never once that conversation's seat moved on", async () => {
  const told: (number | undefined)[] = [];
  let answers: (Error | null)[] = [];
  const leave = async (ago?: number) => {
    told.push(ago);
    const failed = answers.shift();
    if (failed) throw failed;
  };
  const held = () => states(callsWithoutMySeat([both()]))?.[0] === "joao in, me left";
  const lost = () => new TypeError("Failed to fetch");
  answers = [lost(), null];
  await giveUpMySeat(holdMySeat(move("c")), leave);
  expect([told.length, held()]).toEqual([1, true]);
  await Bun.sleep(1_100);
  expect([told[0], (told[1] ?? 0) >= 1_000, held()]).toEqual([undefined, true, false]);

  answers = [new ApiError(403, "forbidden", "No")];
  await giveUpMySeat(holdMySeat(move("c")), leave);
  expect([told.length, held()]).toEqual([3, false]);

  answers = [lost(), lost()];
  await giveUpMySeat(holdMySeat(move("c")), leave);
  await giveUpMySeat(holdMySeat(move("d")), leave);
  releaseMySeat("c");
  const joining = holdMySeat(move("d"));
  await Bun.sleep(1_100);
  expect(told).toHaveLength(5);
  joining();
});

test("on my way in, the call read by itself keeps my seat, as my own tile there", () => {
  const release = holdMySeat({ orgId: "o", channelId: "c", meId: "me" });
  expect(states(callsWithoutMySeat([both()]))).toEqual(["joao in, me left"]);
  expect(states([withoutMySeat(both())])).toEqual(["joao in, me in"]);
  release();
});
