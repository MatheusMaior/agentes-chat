import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markedPieces, markInk } from "@agenteschat/client/lib/activity";
import type { WorkItem } from "@agenteschat/client/lib/working";
import {
  ALONG_STRIP,
  alongHref,
  alongInAccessory,
  alongRunId,
  alongStrip,
  alongStripBottom,
  alongWords,
  givesWay,
  runMenuItems,
  workAlong,
} from "../../src/features/work-along/logic";
import { contrastRatio } from "../../src/lib/nav";
import { appColors } from "../../src/ui/palette";
import { translator } from "./fixtures";

const NOW = Date.parse("2026-11-14T12:00:00.000Z");
const item = (over: Partial<WorkItem> = {}): WorkItem => ({
  key: "r:r-1",
  agentId: "atlas",
  kind: "run",
  what: null,
  channelId: "c-vendas",
  threadId: null,
  where: { kind: "channel", name: "vendas" },
  missionId: null,
  plan: null,
  since: new Date(NOW - 5 * 60_000).toISOString(),
  waiting: false,
  forAgentId: null,
  messageId: null,
  ...over,
});

describe("the work-along line, the phone's Agora (ADR 0128 addendum)", () => {
  test("its words: whom it helps, what waits on you, what it is on", async () => {
    const t = await translator("pt-BR");
    expect(alongWords(t, item({ forAgentId: "ada" }), "Atlas", "Ada")).toBe("Atlas · ajudando a Ada");
    expect(alongWords(t, item({ waiting: true, forAgentId: "ada" }), "Atlas", "Ada")).toBe("Atlas · esperando você");
    expect(alongWords(t, item({ what: "Corrigir o link" }), "Atlas")).toBe("Atlas · Corrigir o link");
    expect(alongWords(t, item(), "Atlas")).toBe("Atlas está trabalhando");
    const en = await translator("en");
    expect(alongWords(en, item({ forAgentId: "ada" }), "Atlas", "Ada")).toBe("Atlas · helping Ada");
    // On a short line the names and a title give way, the words between them stay whole.
    const long = "Bartolomeu Constantino de Albuquerque e Vasconcelos";
    expect(markedPieces(alongWords(t, item({ forAgentId: "ada" }), long, "Ada", markInk))).toEqual([
      { text: long, bold: true },
      { text: " · ajudando a ", bold: false },
      { text: "Ada", bold: true },
    ]);
    // A short name stays whole beside a long one: "Ada · ajudando o Bartolomeu…".
    expect(markedPieces(alongWords(t, item({ forAgentId: "atlas" }), "Ada", long, markInk)).map(givesWay)).toEqual([
      false,
      false,
      true,
    ]);
    expect(markedPieces(alongWords(t, item({ what: "Corrigir o link" }), "Atlas", undefined, markInk))).toEqual([
      { text: "Atlas", bold: true },
      { text: " · ", bold: false },
      { text: "Corrigir o link", bold: true },
    ]);
  });

  test("a tap: one piece of work opens its place, at the reply that handed it; several open the task manager", () => {
    const handed = item({ threadId: "t-9", messageId: "m-9", forAgentId: "ada" });
    expect(alongHref(handed, 0)).toBe("/chat/c-vendas?thread=t-9&m=m-9");
    expect(alongHref(handed, 2)).toBe("/task-manager");
    // Its long press acts on a run; a mission has none.
    expect(alongRunId(handed)).toBe("r-1");
    expect(alongRunId(item({ key: "m:mission-1", kind: "mission" }))).toBeNull();
  });

  test("a long press: Ver passos for a run the task manager lists, Parar for who may; a run it hides opens its place", () => {
    expect(runMenuItems({ canStop: true })).toEqual(["steps", "stop"]);
    expect(runMenuItems({ canStop: false })).toEqual(["steps"]);
    // Two agents' work, for someone who reads only where it was handed off: no steps to show, never an empty sheet.
    expect(runMenuItems(undefined)).toEqual([]);
    const line = readFileSync(join(import.meta.dir, "../../src/features/work-along/WorkAlong.tsx"), "utf8");
    expect(line.replace(/\s+/g, " ")).toContain(
      "if (items.length === 0 || !task) { router.push(alongHref(lead, 0)); return; }",
    );
  });

  test("what waits on you leads, then the newest long work; a quick reply never shows", () => {
    const quick = item({ key: "r:quick", since: new Date(NOW - 10_000).toISOString() });
    expect(workAlong([quick], NOW)).toBeNull();
    const along = workAlong([item(), item({ key: "r:wait", agentId: "theo", waiting: true }), quick], NOW);
    expect(along?.lead.key).toBe("r:wait");
    expect(along?.others).toBe(1);
  });

  test("iOS 26 holds it in the tab bar's accessory; Android and older iOS in a strip on the bar's top", () => {
    expect(alongInAccessory("ios", "26.1")).toBe(true);
    expect(alongInAccessory("ios", "18.4")).toBe(false);
    expect(alongInAccessory("android", 35)).toBe(false);
    // 48 points on iOS; on Android Material's one-line list item, 56dp.
    expect(ALONG_STRIP).toBe(48);
    expect(alongStrip("ios")).toBe(48);
    expect(alongStrip("android")).toBe(56);
    expect(alongStripBottom("android", 24)).toBe(0);
    expect(alongStripBottom("ios", 34)).toBe(83);
    // The tab roots keep its room at their lists' end, so no row moves under it; the layout gives it only where no
    // accessory holds the line.
    const shell = readFileSync(join(import.meta.dir, "../../src/ui/LargeTitleScreen.tsx"), "utf8");
    expect(shell).toContain("bottom: safe.bottom + tabBar + footRoom");
    expect(shell).toContain("paddingBottom: bottomInset + (IOS ? 0 : footRoom)");
    // Under the system's large title the system keeps the list clear of the tab bar; the strip's room is ours.
    expect(shell).toContain("contentContainerStyle={{ paddingBottom: bottomInset + (foot?.height ?? 0) }}");
    const layout = readFileSync(join(import.meta.dir, "../../app/(app)/(main,sheet)/(tabs)/_layout.tsx"), "utf8");
    // On the iPhone's toolbar a capsule over it; the tab bar's accessory on iOS 26; the strip elsewhere, the lists
    // keeping the strip's own height on each system (48 on iOS, Android's 56).
    expect(layout.replace(/\s+/g, " ")).toContain(
      "!along ? null : docked ? { node: <AlongOverToolbar />, height: ALONG_OVER_TOOLBAR } : ACCESSORY ? null : { node: <AlongStrip />, height: STRIP_HEIGHT }",
    );
    expect(layout).not.toContain("ALONG_STRIP");
    expect(readFileSync(join(import.meta.dir, "../../src/features/tabs/SystemTabBar.tsx"), "utf8")).toContain(
      "{along && ACCESSORY ? (",
    );
  });

  test("'esperando você' keeps 4.5:1 on the light bars: the amber's darker ink, at Medium on Android", () => {
    const line = readFileSync(join(import.meta.dir, "../../src/features/work-along/WorkAlong.tsx"), "utf8");
    expect(line).toContain("lead.waiting ? { color: colors.amberInk, fontWeight: WAITING_WEIGHT } : null");
    expect(line).toContain("const WAITING_WEIGHT = ANDROID ? weights.medium : weights.semibold;");
    const light = appColors("light");
    // iOS's raised strip and Android's bar tone.
    expect(contrastRatio(light.amberInk, light.raised)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.amberInk, light.chrome)).toBeGreaterThanOrEqual(4.5);
    const dark = appColors("dark");
    expect(contrastRatio(dark.amberInk, dark.chrome)).toBeGreaterThanOrEqual(4.5);
  });
});
