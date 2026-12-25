import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import {
  CHANNEL_NAME,
  channelCardFacts,
  channelOptions,
  channelQuery,
  channelRefsOf,
  insertChannelRef,
  resolveChannelRef,
  splitChannelRefs,
  toChannelName,
} from "../src/lib/channel-refs";

const eng = { id: "c-eng", name: "eng", isMember: true };
const general = { id: "c-gen", name: "general", isMember: true };
const vendas = { id: "c-ven", name: "vendas", isMember: false };

test("splits #names out of a text, keeping what was typed; never a#b, &#39; or ##", () => {
  expect(splitChannelRefs("veja #Eng.")).toEqual([{ text: "veja " }, { text: "#Eng", name: "eng" }, { text: "." }]);
  expect(splitChannelRefs("a#b &#39; ##dois")).toEqual([{ text: "a#b &#39; ##dois" }]);
  expect(splitChannelRefs("(#infra)")).toEqual([{ text: "(" }, { text: "#infra", name: "infra" }, { text: ")" }]);
  expect(splitChannelRefs("PR #2025, #42")).toEqual([{ text: "PR #2025, #42" }]);
  expect(splitChannelRefs("#2025-plan").map((p) => p.name)).toEqual(["2025-plan"]);
});

test("the stored channel wins over the current names; else by name, ignoring case; unknown is null", () => {
  expect(resolveChannelRef("engenharia", { engenharia: "c-eng" }, [eng])).toEqual({
    id: "c-eng",
    known: eng,
    name: "engenharia",
  });
  expect(resolveChannelRef("ENG", {}, [eng])).toEqual({ id: "c-eng", known: eng, name: "eng" });
  expect(resolveChannelRef("antigo", { antigo: "c-old" }, [eng])).toEqual({ id: "c-old", known: null, name: "antigo" });
  expect(resolveChannelRef("nada", undefined, [eng])).toBeNull();
});

test("meta.channelRefs: only a map of strings, the same object each time", () => {
  const meta = { channelRefs: { eng: "c-eng" } };
  expect(channelRefsOf(meta)).toBe(meta.channelRefs);
  expect(channelRefsOf({ channelRefs: ["x"] })).toEqual({});
  expect(channelRefsOf({ channelRefs: { eng: 1 } })).toEqual({});
  expect(channelRefsOf(undefined)).toBe(channelRefsOf({}));
});

test("the # picker: query at the caret, names starting with it first, then mine; insert #name + space", () => {
  expect(channelQuery("veja #en", 8)).toEqual({ start: 5, query: "en" });
  expect(channelQuery("a#b", 3)).toBeNull();
  expect(channelOptions("en", [vendas, general, eng]).map((c) => c.name)).toEqual(["eng", "general", "vendas"]);
  expect(channelOptions("", [vendas, general, eng]).map((c) => c.name)).toEqual(["eng", "general", "vendas"]);
  expect(channelOptions("20", [{ id: "c-y", name: "2025", isMember: true }, vendas])).toEqual([]);
  expect(channelOptions("ven", [vendas, general, eng]).map((c) => c.name)).toEqual(["vendas"]);
  expect(insertChannelRef("veja #en agora", { start: 5, query: "en" }, "eng")).toEqual({
    text: "veja #eng agora",
    caret: 10,
  });
});

test("one rule for the composers, the renderer and the server", async () => {
  // The UI kit's composer and the engine read the same module through `@agenteschat/ui/channel-refs`.
  const shared = await import("@agenteschat/tokens/channel-refs");
  const lib = await import("../src/lib/channel-refs");
  expect(lib.CHANNEL_REF).toBe(shared.CHANNEL_REF);
  expect([lib.channelQuery, lib.insertChannelRef]).toEqual([shared.channelQuery, shared.insertChannelRef]);
});

test("a channel card's facts: people and agents (web card and phone sheet); its Join button says I'm not in it", () => {
  const t = ((key: string, v?: { count?: number }) => (v ? `${key}=${v.count}` : key)) as unknown as TFunction;
  expect(channelCardFacts(t, { people: 2, agents: 1 })).toBe("channelRefs.people=2 · channelRefs.agents=1");
});

test("a channel named in any script: its rule, its links and its picker", () => {
  for (const ok of ["마케팅", "마케팅-회의", "営業", "маркетинг", "विपणन", "การตลาด", "q4-영업"]) {
    expect(CHANNEL_NAME.test(ok)).toBe(true);
    expect(toChannelName(ok)).toBe(ok);
  }
  for (const no of ["", "-영업", "영업 회의", "영업!", "Eng", "ação", "ｅｎｇ", "가".repeat(81), "🚀"]) {
    expect(CHANNEL_NAME.test(no)).toBe(false);
  }
  expect(toChannelName("Ação Ｂ２ Йога")).toBe("acao-b2-йога");
  // Decomposed, as macOS names files.
  expect(toChannelName("마케팅".normalize("NFD"))).toBe("마케팅");

  const sales = { id: "c-s", name: "영업", isMember: true };
  const support = { id: "c-ss", name: "영업지원", isMember: true };
  const eng = { id: "c-eng", name: "eng", isMember: true };
  const all = [sales, support, eng];
  expect(splitChannelRefs("#영업에서 봐요")).toEqual([{ text: "#영업에서", name: "영업에서" }, { text: " 봐요" }]);
  expect(resolveChannelRef("영업에서", undefined, all)).toEqual({ id: "c-s", known: sales, name: "영업" });
  // The longest name wins, and a Latin word is never cut.
  expect(resolveChannelRef("영업지원에", undefined, all)?.id).toBe("c-ss");
  expect(resolveChannelRef("eng에서", undefined, all)?.name).toBe("eng");
  expect(resolveChannelRef("engenharia", undefined, all)).toBeNull();
  // Nor one of another script that puts spaces between words; Japanese and Thai run on, as Korean does.
  const named = (...names: string[]) => names.map((name) => ({ id: name, name }));
  expect(resolveChannelRef("программа", undefined, named("про"))).toBeNull();
  expect(resolveChannelRef("προϊόντα", undefined, named("προ"))).toBeNull();
  expect(resolveChannelRef("営業から", undefined, named("営業"))?.name).toBe("営業");
  expect(resolveChannelRef("การตลาดครับ", undefined, named("การตลาด"))?.name).toBe("การตลาด");
  // "#42번" is still a number.
  expect(resolveChannelRef("42번", undefined, [{ id: "n", name: "42" }])).toBeNull();
  expect(channelQuery("봐요 #영", 5)).toEqual({ start: 3, query: "영" });
  expect(channelOptions("영", all).map((c) => c.name)).toEqual(["영업", "영업지원"]);
});
