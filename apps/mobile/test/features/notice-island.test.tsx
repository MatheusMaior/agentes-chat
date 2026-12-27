import { afterEach, expect, test } from "bun:test";
import { ISLAND_LIFE_MS } from "@agenteschat/client/lib/island";
import { act } from "react";
import { notification } from "../../../web/test/fakes/notifications";
import { ADA_ID, ENG_ID, settle, show, words } from "../render";

const { given, goTo } = await import("../native");
const { CALL_BAR, holdCallBar } = await import("../../src/features/calls/bar");
const { StyleSheet } = await import("react-native");
const { NoticeIsland } = await import("../../src/features/island/NoticeIsland");
const { island } = await import("../../src/features/island/island");

const question = notification({
  id: "n1",
  kind: "agent_question",
  waiting: true,
  actors: [{ type: "agent", id: ADA_ID }],
  source: { channelId: ENG_ID, questionId: "q1" },
  latest: { text: "Which color for the banner?" },
});
const shows = () => words().includes("Ada");
const path = async (to: string) => {
  await act(async () => goTo({ path: to }));
  await settle();
};
afterEach(() => island.dismiss(question.id));

test("over a call what waits on me shows for its seconds, then rests out of sight until I leave the call's screen", async () => {
  await show(<NoticeIsland />);
  await path("/call/call-1");
  await act(async () => island.arrive(question));
  await settle();
  expect(words()).toContain("Which color for the banner?");
  await act(async () => island.tick(ISLAND_LIFE_MS));
  await settle();
  expect(shows()).toBe(false);
  // It still waits: a call's recap, or the chat opened from the call, has it again.
  await path("/call-recap/call-1");
  expect(document.querySelector("[role=button]")).not.toBeNull();
  await path("/call/call-1");
  expect(document.querySelector("[role=button]")).toBeNull();
});

test("a notice stands under the bar of a call, never on its microphone and Leave, nor small beside the camera", async () => {
  const { SafeAreaInsetsContext } = await import("react-native-safe-area-context");
  await show(
    <SafeAreaInsetsContext.Provider value={{ top: 59, bottom: 34, left: 0, right: 0 }}>
      <NoticeIsland />
    </SafeAreaInsetsContext.Provider>,
  );
  await path("/");
  await act(async () => island.arrive(question));
  await settle();
  const top = () => {
    let at: Element | null = document.querySelector("[role=button]");
    for (; at; at = at.parentElement) {
      const style = StyleSheet.flatten(given.get(at)?.style) ?? {};
      if (style.zIndex) return style.top;
    }
  };
  const alone = top();
  let gone = () => {};
  await act(async () => {
    gone = holdCallBar();
  });
  expect(top()).toBe(alone + CALL_BAR);
  await act(async () => gone());
  expect(top()).toBe(alone);
  await act(async () => island.tick(ISLAND_LIFE_MS));
  // Beside the camera, over the status bar, whose colors a call's bar changes.
  expect(top()).toBeLessThan(59);
  await act(async () => {
    gone = holdCallBar();
  });
  expect(top()).toBeGreaterThanOrEqual(59 + CALL_BAR);
  await act(async () => gone());
});
