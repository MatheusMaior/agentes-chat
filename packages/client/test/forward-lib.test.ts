import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { Agent, Channel, DirectMessage, Member, OrgSummary } from "../src/api/types";
import { canForward, forwardedOf, forwardPlaces, matchPlaces } from "../src/lib/forward";
import { textOrMedia } from "../src/lib/media";
import { listedText } from "../src/lib/voice";

const org = { id: "o", role: "member", permissions: ["dm_agents"] } as unknown as OrgSummary;
const channel = (id: string, at: string, over: Partial<Channel> = {}) =>
  ({ id, name: id, isMember: true, can: { post: true }, lastMessage: { createdAt: at }, ...over }) as Channel;
const dm = (channelId: string, type: "person" | "agent", id: string, at: string) =>
  ({ channelId, with: { type, id, name: id }, lastMessage: { createdAt: at } }) as DirectMessage;

const input = {
  org,
  me: "me",
  from: "here",
  channels: [
    channel("general", "2026-01-02"),
    channel("here", "2026-01-09"),
    channel("notmine", "2026-01-08", { isMember: false }),
    channel("readonly", "2026-01-08", { can: { post: false } } as Partial<Channel>),
  ],
  dms: [dm("d1", "person", "José", "2026-01-03"), dm("d2", "agent", "ada", "2026-01-01")],
  members: ["me", "José", "Bia"].map((name) => ({ userId: name, name }) as Member),
  agents: [
    { id: "ada", name: "ada", role: "Finanças", canTalk: true },
    { id: "theo", name: "theo", role: "", canTalk: true },
    { id: "closed", name: "closed", canTalk: false },
  ] as Agent[],
};

test("places: the latest talked in first, then who has no conversation yet, and never where I can't write", () => {
  const places = forwardPlaces(input);
  expect(places.map((p) => p.name)).toEqual(["José", "general", "ada", "Bia", "theo"]);
  expect(places.find((p) => p.name === "ada")).toMatchObject({ about: "Finanças", channelId: "d2" });
  expect(places.find((p) => p.name === "Bia")?.channelId).toBeUndefined();
  expect(matchPlaces(places, "jose").map((p) => p.name)).toEqual(["José"]);
  expect(matchPlaces(places, "#gen").map((p) => p.name)).toEqual(["general"]);
});

test("without the right to write to agents, none is offered", () => {
  const places = forwardPlaces({ ...input, org: { ...org, permissions: [] } as unknown as OrgSummary });
  expect(places.filter((p) => p.kind === "agent")).toEqual([]);
});

test("words, files and pictures can be forwarded; cards, server lines and what isn't sent yet can't", () => {
  const says = (meta: Record<string, unknown>, body = "", local?: "pending") => canForward({ body, meta, local });
  expect(says({}, "oi")).toBe(true);
  expect(says({ artifacts: [{ id: "a", version: 1, title: "a" }] })).toBe(true);
  expect(says({ forwarded: { messageId: "m", body: "oi" } })).toBe(true);
  expect(says({})).toBe(false);
  expect(says({}, "oi", "pending")).toBe(false);
  expect(says({ approvalId: "x" }, "Pedido de aprovação")).toBe(false);
  expect(says({ confidential: true }, "salário")).toBe(false);
});

test("a list shows the words passed on when the person added none, never a voice message's", () => {
  const forwarded = { messageId: "m", body: "reunião às 15h" };
  expect(listedText("", { forwarded })).toBe("reunião às 15h");
  expect(listedText("olha isso", { forwarded })).toBe("olha isso");
  expect(listedText("", { forwarded: { ...forwarded, voice: true } })).toBe("");
});

test("one deleted where it was written: lists say it is gone, what is written beside it stays, and nothing is left to pass on", () => {
  const forwarded = { messageId: "m", body: "", authorName: "", deleted: true };
  const t = ((key: string) => key) as unknown as TFunction;
  expect(forwardedOf({ forwarded })).toMatchObject({ deleted: true, body: "" });
  expect(textOrMedia(t, "", { forwarded })).toBe("channel.quoteGone");
  expect(textOrMedia(t, "olha isso", { forwarded })).toBe("olha isso");
  expect(canForward({ body: "", meta: { forwarded } })).toBe(false);
  expect(canForward({ body: "olha isso", meta: { forwarded } })).toBe(true);
});
