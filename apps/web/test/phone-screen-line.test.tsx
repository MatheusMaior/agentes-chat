import { afterEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ArtifactRef, codeKeys, type LiveRun, type LiveWork } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { ArtifactViewerProvider } from "@/components/artifacts/viewer-context";
import { ScreenPanelContext, type SessionPanel } from "@/components/browser/screen-panel";
import { PhoneMediaLine, RunPhoneLine, SavedPhoneLines } from "@/components/code/PhoneScreenLine";
import { ChannelPage } from "@/pages/ChannelPage";
import { createFakeApi, ENG_ID, fakeDevicesOf } from "./fake-api";
import { acmeDevices, acmeState, IPHONE, LIA, ORG_ID, PIXEL } from "./fixtures/devices";
import { renderApp, renderPage, screen, settle, showIn } from "./render";

/*
 * What a code session's conversation says of its phones (ADR 0215 §18): the agent's work on a phone as one line with
 * "See on Screen", which turns the session's panel to that phone once per run, a line for each phone a reply used, and
 * a line for each recording or screenshot it took, which opens it in a tab of the session. Outside a session's page
 * (no panel) none of them draws, and a capture stays a file card.
 */

afterEach(() => cleanup());

const SESSION_CHANNEL = "ch-code-1";
const AT = "2026-12-01T12:00:00.000Z";

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};

/** A session panel whose calls the test reads. */
function fakePanel() {
  return {
    show: mock(() => {}),
    showPhone: mock((_phoneId: string) => {}),
    openMedia: mock((_ref: unknown) => {}),
    front: mock(() => {}),
  };
}

type Call = Extract<LiveWork, { kind: "call" }>;
const call = (over: Partial<Call> = {}): Call => ({
  kind: "call",
  id: "t1",
  tool: "mcp__agentes__phone_install",
  connector: null,
  detail: "Pixel 8",
  code: null,
  output: [],
  running: true,
  ...over,
});
const liveRun = (runId: string, work: LiveWork[]) =>
  ({ runId, agentId: LIA, channelId: SESSION_CHANNEL, threadId: "m-root", status: "running", work }) as LiveRun;

/** The workspace's phones (`useDevices`) as the fixture has them: Pixel 8 and Sam's iPhone 16. */
function api() {
  const a = createFakeApi(acmeState());
  fakeDevicesOf.get(a)?.set(acmeDevices());
  return a;
}

/** Draws `node` inside a session's panel (or none), in English. */
async function draw(node: ReactNode, panel: SessionPanel | null) {
  const page = await renderPage(<ScreenPanelContext.Provider value={panel}>{node}</ScreenPanelContext.Provider>, {
    api: api(),
    org: true,
  });
  await showIn(page.services, "en");
  await settle(4);
  return page;
}

/** A live run's line whose run the test moves on (`set`), as its row redraws while the run works. */
function liveHarness(first: LiveRun | null) {
  const ref: { set: (run: LiveRun | null) => void } = { set: () => {} };
  function Harness() {
    const [run, setRun] = useState(first);
    ref.set = setRun;
    return run ? <RunPhoneLine run={run} /> : null;
  }
  return {
    node: <Harness />,
    set: async (run: LiveRun | null) => {
      await act(async () => ref.set(run));
      await settle(3);
    },
  };
}

const line = (name: string) => screen().getByRole("region", { name });

describe("the agent at work on a phone", () => {
  test("its line while the call runs, with See on Screen; the phone comes into view once per run", async () => {
    const panel = fakePanel();
    const live = liveHarness(liveRun("r1", [call()]));
    await draw(live.node, panel);
    // The phone it asked for by name, before its end names it.
    const now = line("Testing on Pixel 8");
    expect(now.textContent).toContain("See on Screen");
    expect(panel.showPhone.mock.calls).toEqual([[PIXEL]]);
    // The call ends on that phone: the line says so, and the same run brings nothing into view again.
    await live.set(liveRun("r1", [call({ running: false, phoneId: PIXEL })]));
    expect(screen().queryByRole("region", { name: "Testing on Pixel 8" })).toBeNull();
    const done = line("Tested on Pixel 8");
    expect(panel.showPhone.mock.calls).toEqual([[PIXEL]]);
    // Its row drawn again with the same panel (a reply moved it): still nothing new.
    await live.set(null);
    await live.set(liveRun("r1", [call({ running: false, phoneId: PIXEL })]));
    expect(panel.showPhone.mock.calls).toEqual([[PIXEL]]);
    // A click brings it into view, by its id.
    await click(within(line("Tested on Pixel 8")).getByRole("button"));
    expect(panel.showPhone.mock.calls).toEqual([[PIXEL], [PIXEL]]);
    expect(done).toBeTruthy();
    // The next run reaches it again: into view once more.
    await live.set(liveRun("r2", [call({ id: "t9", running: true, phoneId: undefined })]));
    expect(panel.showPhone.mock.calls).toEqual([[PIXEL], [PIXEL], [PIXEL]]);
  });

  test("a bridge-less tool name and the session's only phone: a call that names no phone is on that one", async () => {
    const panel = fakePanel();
    const live = liveHarness(null);
    const page = await draw(live.node, panel);
    // The session's page has read the list and the session: its one phone is the iPhone.
    page.services.queryClient.setQueryData(codeKeys.list(ORG_ID), [{ id: "cs-1", channelId: SESSION_CHANNEL }]);
    page.services.queryClient.setQueryData(codeKeys.one(ORG_ID, "cs-1"), {
      id: "cs-1",
      channelId: SESSION_CHANNEL,
      devices: [{ phoneId: IPHONE, addedBy: { type: "agent", id: LIA }, at: AT, watch: true }],
    });
    await live.set(liveRun("r1", [call({ tool: "phone_screenshot", detail: null })]));
    expect(line("Testing on Sam's iPhone 16")).toBeTruthy();
    expect(panel.showPhone.mock.calls).toEqual([[IPHONE]]);
  });

  test("a phone the workspace doesn't list goes by the name the agent called it; no phone, no line", async () => {
    const panel = fakePanel();
    const live = liveHarness(liveRun("r1", [call({ running: false, detail: "Test tablet", phoneId: "p-gone" })]));
    await draw(live.node, panel);
    expect(line("Tested on Test tablet")).toBeTruthy();
    expect(panel.showPhone.mock.calls).toEqual([["p-gone"]]);
    // Refused before reaching any phone, or a tool of another kind: no line, nothing into view.
    await live.set(liveRun("r2", [call({ running: false, detail: "Pixel 8" })]));
    expect(document.querySelector(".ac-tools--one")).toBeNull();
    await live.set(liveRun("r3", [call({ tool: "browser_open", detail: "example.com" })]));
    expect(document.querySelector(".ac-tools--one")).toBeNull();
    expect(panel.showPhone.mock.calls).toEqual([["p-gone"]]);
  });

  test("outside a session's page it draws nothing", async () => {
    const live = liveHarness(liveRun("r1", [call()]));
    await draw(live.node, null);
    expect(document.querySelector(".ac-tools--one")).toBeNull();
    expect(document.body.textContent).not.toContain("Testing on");
  });
});

describe("under a reply: the phones its run used", () => {
  const meta = {
    phone: {
      steps: [
        { tool: "phone_launch", detail: "Pixel 8", at: AT, phoneId: PIXEL },
        { tool: "phone_tap", detail: null, at: AT, phoneId: PIXEL },
        { tool: "phone_screenshot", detail: "Test tablet", at: AT, phoneId: "p-gone" },
        // A step that reached no phone, and a malformed one: no line.
        { tool: "phone_launch", detail: "Nowhere", at: AT },
        { tool: "phone_tap", detail: "Broken" },
      ],
    },
  };

  test("one line per phone, in the order it reached them, named by the workspace or by the agent", async () => {
    const panel = fakePanel();
    await draw(<SavedPhoneLines meta={meta} />, panel);
    const lines = [...document.querySelectorAll(".ac-tools--one")].map((l) => l.getAttribute("aria-label"));
    expect(lines).toEqual(["Tested on Pixel 8", "Tested on Test tablet"]);
    await click(within(line("Tested on Test tablet")).getByRole("button", { name: /See on Screen/ }));
    await click(within(line("Tested on Pixel 8")).getByRole("button", { name: /See on Screen/ }));
    expect(panel.showPhone.mock.calls).toEqual([["p-gone"], [PIXEL]]);
  });

  test("only inside a session", async () => {
    await draw(<SavedPhoneLines meta={meta} />, null);
    expect(document.querySelector(".ac-tools--one")).toBeNull();
  });
});

describe("a phone's recordings and screenshots", () => {
  const refs: ArtifactRef[] = [
    {
      id: "f-rec",
      name: "checkout.mp4",
      contentType: "video/mp4",
      capture: { kind: "video", phoneId: PIXEL, device: "Old name", seconds: 42 },
    },
    {
      id: "f-shot",
      name: "cart.png",
      contentType: "image/png",
      capture: { kind: "screenshot", phoneId: "p-gone", device: "Test tablet" },
    },
    // Deleted since, and a capture missing its phone: no line.
    { id: "f-del", deleted: true, capture: { kind: "video", phoneId: PIXEL, device: "Pixel 8" } },
    { id: "f-bad", name: "x.png", capture: { kind: "screenshot", phoneId: "", device: "Pixel 8" } },
  ];

  test("a line each that opens it in a tab of the session, named by the workspace, else as it was taken", async () => {
    const panel = fakePanel();
    await draw(<PhoneMediaLine refs={refs} />, panel);
    const lines = [...document.querySelectorAll(".ac-tools--one")].map((l) => l.getAttribute("aria-label"));
    expect(lines).toEqual(["Recorded Pixel 8's screen", "Took a screenshot of Test tablet"]);
    await click(within(line("Recorded Pixel 8's screen")).getByRole("button", { name: /Open/ }));
    expect(panel.openMedia.mock.calls).toEqual([
      [
        {
          id: "f-rec",
          name: "checkout.mp4",
          contentType: "video/mp4",
          capture: { kind: "video", phoneId: PIXEL, device: "Old name", seconds: 42 },
        },
      ],
    ]);
    // Nothing opens by itself.
    expect(panel.showPhone).not.toHaveBeenCalled();
  });

  test("only inside a session", async () => {
    await draw(<PhoneMediaLine refs={refs} />, null);
    expect(document.querySelector(".ac-tools--one")).toBeNull();
  });
});

describe("in the conversation", () => {
  /**
   * #eng with the fixture's phones; with `reply`, an agent's reply that used the Pixel and recorded it, with a file of
   * its own beside the recording.
   */
  function withReply(reply = true) {
    const state = acmeState();
    if (reply)
      state.messages.push({
        id: "m-reply",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: LIA },
        body: "The checkout works on the phone now.",
        mentionedAgentIds: [],
        agentRunId: "r-done",
        meta: {
          phone: { steps: [{ tool: "phone_launch", detail: "Pixel 8", at: AT, phoneId: PIXEL }] },
          artifacts: [
            {
              id: "f-rec",
              version: 1,
              name: "checkout.mp4",
              contentType: "video/mp4",
              size: 1000,
              capture: { kind: "video", phoneId: PIXEL, device: "Pixel 8", seconds: 42 },
            },
            {
              id: "f-notes",
              version: 1,
              name: "notes.png",
              contentType: "image/png",
              size: 1000,
              width: 10,
              height: 10,
            },
          ],
        },
        createdAt: new Date(Date.now() - 60_000).toISOString(),
      });
    const a = createFakeApi(state);
    fakeDevicesOf.get(a)?.set(acmeDevices());
    return a;
  }

  test("in a session: the phone's line and the recording's line, and only the other file as a card", async () => {
    const panel = fakePanel();
    const page = await renderPage(
      // The workspace's pages sit inside its file viewer, a session's too.
      <ArtifactViewerProvider>
        <ScreenPanelContext.Provider value={panel}>
          <ChannelPage channelId={ENG_ID} />
        </ScreenPanelContext.Provider>
      </ArtifactViewerProvider>,
      { api: withReply(), org: true },
    );
    await settle(8);
    await showIn(page.services, "en");
    await settle(4);
    const row = document.querySelector('[data-message-id="m-reply"]') as HTMLElement;
    expect(within(row).getByRole("region", { name: "Tested on Pixel 8" })).toBeTruthy();
    await click(within(within(row).getByRole("region", { name: "Recorded Pixel 8's screen" })).getByRole("button"));
    expect(panel.openMedia).toHaveBeenCalledTimes(1);
    expect(row.querySelectorAll(".artifact-cards > *").length).toBe(1);
  });

  test("outside a session nothing changes: both files are cards, and no phone line", async () => {
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: withReply() });
    await settle(8);
    await showIn(app.services, "en");
    await settle(4);
    const row = document.querySelector('[data-message-id="m-reply"]') as HTMLElement;
    expect(row.textContent).not.toContain("Tested on");
    expect(row.textContent).not.toContain("Recorded");
    expect(row.querySelectorAll(".artifact-cards > *").length).toBe(2);
  });

  test("a run at work only on a phone draws its row in a session, with its line, and brings the phone into view", async () => {
    const panel = fakePanel();
    const page = await renderPage(
      <ArtifactViewerProvider>
        <ScreenPanelContext.Provider value={panel}>
          <ChannelPage channelId={ENG_ID} />
        </ScreenPanelContext.Provider>
      </ArtifactViewerProvider>,
      { api: withReply(false), org: true },
    );
    await settle(8);
    await showIn(page.services, "en");
    const socket = page.sockets.last();
    await act(async () => socket.open());
    const ev = async (event: Record<string, unknown>) => {
      await act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
      await settle(3);
    };
    const run = { threadId: null, runId: "r-phone", agentId: LIA };
    await ev({ type: "agent.run", ...run, status: "running" });
    await ev({ type: "agent.tool", ...run, tool: "mcp__agentes__phone_launch", detail: "Pixel 8", toolUseId: "t1" });
    expect(screen().getByRole("region", { name: "Testing on Pixel 8" })).toBeTruthy();
    await ev({ type: "agent.tool", ...run, tool: null, toolUseId: "t1", phoneId: PIXEL });
    expect(screen().getByRole("region", { name: "Tested on Pixel 8" })).toBeTruthy();
    expect(panel.showPhone.mock.calls).toEqual([[PIXEL]]);
  });
});
