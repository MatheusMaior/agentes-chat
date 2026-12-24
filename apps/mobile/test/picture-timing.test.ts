import { expect, test } from "bun:test";
import { englishAnswers, inEnglish } from "../../web/stories/english";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "../../web/test/fake-api";
import { timingReport } from "../pictures/timing";
import { DM_ADA_ID, firstFile, pageCards, swapped, team, teamApi, timingDm } from "../pictures/worlds";

test("a full walk saves only timing lines, once, after measuring the third return", () => {
  const reports: string[] = [];
  const record = timingReport("tour.done", (value) => reports.push(value));
  const lines = ["[perf] chatPush {}", "[perf] tour.back2 {}", "[perf] chatPush {}", "[perf] tour.back3 {}"];
  for (const line of [null, 3, "[pictures] ready", ...lines]) record?.(line);
  expect(reports).toEqual([]);
  record?.("[perf] tour.done 14");
  record?.("[perf] tour.done 14");
  expect(reports).toEqual([lines.concat("[perf] tour.done 14", "").join("\n")]);
});

test("recording ends at the second return and normal launches collect nothing", () => {
  const reports: string[] = [];
  const save = (value: string) => reports.push(value);
  for (const other of [null, undefined, true, "tour.back1"]) expect(timingReport(other, save)).toBeUndefined();
  const record = timingReport("tour.back2", save);
  record?.("[perf] tour.back1 {}");
  record?.("[perf] tour.back2 {}");
  record?.("[perf] tour.done 14");
  expect(reports).toEqual(["[perf] tour.back1 {}\n[perf] tour.back2 {}\n"]);
});

test("the optional timing DM can be prefetched by its latest message and leaves the channel walk alone", async () => {
  const state = team(seedState());
  const channel = state.messages.filter((m) => m.channelId === ENG_ID);
  timingDm(state);
  const dm = state.messages.filter((m) => m.channelId === DM_ADA_ID);
  expect(dm.length).toBeGreaterThan(30);
  expect(dm.at(-1)?.author.type).toBe("agent");
  expect(dm.at(-2)?.author.type).toBe("person");
  expect(new Set(dm.map((m) => m.id)).size).toBe(dm.length);
  const latest = (await createFakeApi(state).dms.list(ORG_ID)).find((d) => d.channelId === DM_ADA_ID);
  expect(latest?.lastMessage?.id).toBe(dm.at(-1)?.id);
  expect(state.messages.filter((m) => m.channelId === ENG_ID)).toEqual(channel);
});

test("a page of messages hands over its cards' approvals before it returns, as the server's include=cards", async () => {
  const api = createFakeApi(seedState());
  pageCards(api);
  const order: string[] = [];
  const page = await api.chat.messages(ORG_ID, ENG_ID, {
    onCards: (cards) => order.push(`cards ${(cards.approvals ?? []).map((a) => a.id).join(",")}`),
  });
  order.push("page");
  expect(page.some((m) => m.meta?.approvalId === "ap-merge")).toBe(true);
  expect(order).toEqual(["cards ap-merge", "page"]);
  expect(await api.chat.messages(ORG_ID, ENG_ID)).toEqual(page);
});

test("the workspace's fixed ids are found in its fake, as the app builds it", async () => {
  const api = createFakeApi(inEnglish(team(inEnglish(seedState()))));
  englishAnswers(api);
  pageCards(api);
  teamApi(api);
  expect(Object.values(await firstFile(api))).toEqual([expect.any(String)]);
});

test("fixed ids swapped both ways, in a copy", () => {
  const to = new Map([["fixed", "real"]]);
  const answer = {
    id: "fixed",
    list: ["fixed", "other"],
    byId: { fixed: 1 } as Record<string, number>,
    when: new Date(0),
  };
  const out = swapped(answer, to);
  expect(out).toEqual({ id: "real", list: ["real", "other"], byId: { real: 1 }, when: new Date(0) });
  expect(answer.id).toBe("fixed");
  expect(out.when).toBe(answer.when);
  expect(swapped(answer, new Map())).toBe(answer);
});
