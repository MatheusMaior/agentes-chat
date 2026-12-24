import { describe, expect, test } from "bun:test";
import type { Channel, DirectMessage } from "@agenteschat/client";
import { agentStarters, buildConversations, pinnedRows, recentRows } from "../../src/features/chats/logic";
import { faceMark } from "../../src/features/chats/rowFacts";
import { at, thread } from "./fixtures";

const channel = (id: string, minutesAgo: number): Channel => ({
  id,
  name: id,
  topic: "",
  visibility: "public",
  isMember: true,
  createdAt: at(1000),
  lastMessage: {
    id: `m-${id}`,
    authorType: "person",
    authorId: "u1",
    authorName: "Caio",
    preview: "oi",
    meta: null,
    createdAt: at(minutesAgo),
  },
});
const dm = (type: "agent" | "person", id: string, minutesAgo: number, unread = 0): DirectMessage => ({
  channelId: `d-${id}`,
  with: { type, id, name: id, handle: type === "agent" ? id : null },
  lastMessage: { id: `m-${id}`, body: "Oi", createdAt: at(minutesAgo), authorType: type },
  unread,
});

// Ada and Dev talked to; Theo never (no DM); Ana a person; two channels; one thread.
const rows = buildConversations({
  channels: [channel("vendas", 30), channel("bugs", 2)],
  dms: [dm("agent", "ada", 50), dm("agent", "dev", 5, 3), dm("person", "ana", 10)],
  threads: [thread({ id: "t1", title: "Deploy", lastActivityAt: at(1) })],
});
const team = [
  { id: "ada", name: "Ada", handle: "ada" },
  { id: "dev", name: "Dev", handle: "dev" },
  { id: "theo", name: "Theo", handle: "theo" },
];
const starters = agentStarters(team);
const keys = (list: { key: string }[]) => list.map((r) => r.key);

describe("the strip of Favoritos (ADR 0260)", () => {
  test("people, agents and channels together, in the person's order", () => {
    const favorites = ["person:ana", "agent:dev", "channel:vendas", "agent:ada"];
    expect(keys(pinnedRows(rows, starters, favorites))).toEqual(["d:d-ana", "d:d-dev", "c:vendas", "d:d-ada"]);
  });

  test("a favorite agent never talked to stands as one to start; its DM's row once there is one", () => {
    const strip = pinnedRows(rows, starters, ["agent:theo", "agent:ada"]);
    expect(strip.map((r) => [r.key, r.channelId])).toEqual([
      ["a:theo", ""],
      ["d:d-ada", "d-ada"],
    ]);
  });

  test("a favorite of something no longer listed (gone, hidden, the right hand) holds no place; none, nothing", () => {
    const favorites = ["agent:gone", "agent:dev", "channel:left", "person:nobody", "bogus"];
    expect(keys(pinnedRows(rows, starters, favorites))).toEqual(["d:d-dev"]);
    expect(pinnedRows(rows, starters, [])).toEqual([]);
  });

  test("an agent whose DM wouldn't open is never one to start, though the Agents tab lists it", () => {
    // Who it answers or who manages it opens its DM (the server's `openDm`, ADR 0085 addendum of 2026-11-17): an agent I
    // only edit, or someone's private agent under a mere "Edit agents", would open a refused one.
    const edited = { id: "iris", name: "Iris", handle: "iris", canTalk: false, canEdit: true, canManage: false };
    const locked = { id: "ivo", name: "Ivo", handle: "ivo", canTalk: false, canManage: false };
    const managed = { id: "lia", name: "Lia", handle: "lia", canTalk: false, canManage: true };
    const favorites = ["agent:iris", "agent:ivo", "agent:lia", "agent:ada"];
    // The one I manage opens its DM (its composer offers to let me in); the others hold no place on the strip.
    expect(keys(pinnedRows(rows, agentStarters([...team, edited, locked, managed]), favorites))).toEqual([
      "a:lia",
      "d:d-ada",
    ]);
  });
});

describe("Recentes", () => {
  test("every DM and channel by latest activity, pinned ones in their place, threads out", () => {
    // Dev and #vendas are pinned: Recentes keeps them where their activity puts them.
    expect(keys(recentRows(rows))).toEqual(["c:bugs", "d:d-dev", "d:d-ana", "c:vendas", "d:d-ada"]);
  });

  test("agents never talked to stay out (Agentes and the strip have them)", () => {
    expect(recentRows(rows).some((r) => r.key.startsWith("a:"))).toBe(false);
  });
});

describe("a face's mark stands for its row's second line", () => {
  const state = (over: { mark?: "wait" | "clock" | null; amber?: boolean }) => ({
    kind: "state" as const,
    mark: over.mark ?? null,
    word: "w",
    strong: false,
    em: true,
    amber: over.amber ?? false,
    rest: "",
  });

  test("at work none (its face wears its aura), waiting on you the amber square, a wait elsewhere the clock", () => {
    expect(faceMark({ kind: "doing", text: "Writing the report" })).toBeNull();
    expect(faceMark(state({}))).toBeNull();
    expect(faceMark(state({ amber: true }))).toBe("wait");
    expect(faceMark(state({ mark: "clock" }))).toBe("clock");
    expect(faceMark({ kind: "away", text: "Waiting for the laptop" })).toBe("clock");
    expect(faceMark({ kind: "last", lead: "", text: "Done" })).toBeNull();
  });
});
