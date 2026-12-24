import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { DesktopViewState, MeetingHandle, RecorderHandle } from "@agenteschat/client";
import { act, cleanup, render } from "@testing-library/react";
import { onUnseen } from "../src/lib/unseen";
import "../src/meeting/handle";
import { pageSight } from "./unseen";

let say: (state: DesktopViewState) => void = () => {};
mock.module("../src/components/desktop/DesktopView", () => ({
  DesktopView: ({ onView }: { onView: (state: DesktopViewState) => void }) => {
    say = onView;
    return (
      <canvas
        width={4}
        height={3}
        ref={(el) => {
          if (el) el.toDataURL = () => "data:image/jpeg;base64,bGFzdA==";
        }}
      />
    );
  },
}));
const orgContext = await import("../src/components/org-context");
mock.module("../src/components/org-context", () => ({ ...orgContext, useOrg: () => ({ me: { user: { id: "me" } } }) }));
const { default: AgentScreen } = await import("../src/calls/AgentScreen");

let page: ReturnType<typeof pageSight>;
beforeEach(() => {
  page = pageSight();
});
afterEach(() => {
  cleanup();
  page.restore();
  window.__agentesRecorder = undefined;
  window.__agentesMeeting = undefined;
});

test("unseen after a while with the page hidden, seen at once; a quick look elsewhere says nothing", async () => {
  const said: boolean[] = [];
  const off = onUnseen(document.body, (unseen) => said.push(unseen));
  await page.hide(10);
  page.see();
  await page.hide(10);
  expect(said).toEqual([]);
  page.see();
  await page.hide();
  expect(said).toEqual([true]);
  page.see();
  expect(said).toEqual([true, false]);
  off();
  await page.hide();
  expect(said).toEqual([true, false]);
});

test("a window of its own and a page filmed for a recording or an outside meeting are always seen", async () => {
  const said: boolean[] = [];
  const cb = (unseen: boolean) => said.push(unseen);
  const popped = document.implementation.createHTMLDocument();
  const offs = [onUnseen(popped.body, cb)];
  window.__agentesRecorder = { token: "t" } as RecorderHandle;
  offs.push(onUnseen(document.body, cb));
  window.__agentesRecorder = undefined;
  window.__agentesMeeting = { token: "t" } as MeetingHandle;
  offs.push(onUnseen(document.body, cb));
  await page.hide();
  expect(said).toEqual([]);
  for (const off of offs) off();
});

test("an agent's screen lets its live view go while nobody sees it, over its last picture until it is live again", async () => {
  const views: DesktopViewState[] = [];
  const { container } = render(
    <AgentScreen agentId="ada" name="Ada" driving={false} by={null} onView={(v) => views.push(v)} onShape={() => {}} />,
  );
  const live = () => container.querySelector("canvas");
  const still = () => container.querySelector("img");
  await act(async () => say("live"));
  await act(() => page.hide());
  expect(live()).toBeNull();
  expect(still()?.getAttribute("src")).toBe("data:image/jpeg;base64,bGFzdA==");
  await act(async () => page.see());
  expect(live()).not.toBeNull();
  // Opening again: the tile keeps the screen, never back to the face for a moment.
  await act(async () => say("connecting"));
  expect(still()).not.toBeNull();
  expect(views).toEqual(["live"]);
  await act(async () => say("live"));
  expect(still()).toBeNull();
  expect(views).toEqual(["live", "live"]);
});

test("a hidden window never lets go of the screen its person controls; once handed back, it does", async () => {
  const at = (by: string | null) => (
    <AgentScreen agentId="ada" name="Ada" driving={by === "me"} by={by} onView={() => {}} onShape={() => {}} />
  );
  const { container, rerender } = render(at("me"));
  const live = () => container.querySelector("canvas");
  await act(async () => say("live"));
  const held = live();
  await act(() => page.hide());
  expect(live()).toBe(held);
  await act(async () => page.see());
  expect(live()).toBe(held);
  rerender(at(null));
  await act(() => page.hide());
  expect(live()).toBeNull();
});
