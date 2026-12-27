import { expect, test } from "bun:test";
import { CHAT_AGENT_LISTS, CHAT_LIST_STYLES, chatPrefsOf } from "../src";

test("the sidebar's list style is kept when known, dropped when not", () => {
  expect(CHAT_LIST_STYLES).toEqual(["detailed", "compact"]);
  expect(chatPrefsOf({ listStyle: "compact", textSize: "lg" })).toEqual({ listStyle: "compact", textSize: "lg" });
  expect(chatPrefsOf({ listStyle: "huge" })).toEqual({});
});

test("where the sidebar lists agents is kept when known, dropped when not", () => {
  expect(CHAT_AGENT_LISTS).toEqual(["dms", "sections"]);
  expect(chatPrefsOf({ agentList: "sections" })).toEqual({ agentList: "sections" });
  expect(chatPrefsOf({ agentList: "sideways" })).toEqual({});
});

test("the conversation's width is kept when known, dropped when not", () => {
  expect(chatPrefsOf({ width: "narrow" })).toEqual({ width: "narrow" });
  expect(chatPrefsOf({ width: 760 })).toEqual({});
});
