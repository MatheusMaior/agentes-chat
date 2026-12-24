import { beforeEach, expect, mock, test } from "bun:test";
import type { BrowserHandoff } from "@agenteschat/client";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { fakeBrowserOf, fakeMachinesOf } from "../../../web/test/fake-api";
import { ADA_ID, asked, press, pressable, seedState, show, type, words } from "../render";

/** What went to the agent's page over the app's socket. */
const sent: { type: string; [key: string]: unknown }[] = [];
const listen = () => () => {};
/** The cards listening to the app's socket. */
const heard = new Set<(message: unknown) => void>();
const connection = {
  isOpen: true,
  sendBrowserFrame: (frame: (typeof sent)[number]) => sent.push(frame),
  onBrowserFrame: (hear: (message: unknown) => void) => {
    heard.add(hear);
    return () => heard.delete(hear);
  },
  onStatus: listen,
};
mock.module("../../src/providers/realtime", () => ({ useRealtime: () => ({ connection, status: "open" }) }));
beforeEach(() => void sent.splice(0));

const { BrowserCard } = await import("../../src/features/browser/BrowserCard");
const { SheetHostProvider } = await import("../../src/features/shared/SheetHost");

/** Ada asked me to sign in on her page, and I'm in control of it: in the conversation, or on her computer full screen. */
async function inControl(surface: boolean) {
  const state = seedState();
  const ask: BrowserHandoff = {
    id: "ask-1",
    agentId: ADA_ID,
    runId: null,
    machineId: "machine-1",
    kind: "ask",
    instructions: "Sign in to the bank",
    status: "active",
    requestedForUserId: null,
    controllerUserId: state.me?.user.id ?? null,
    note: null,
    expiresAt: null,
    createdAt: "2026-01-05T12:00:00.000Z",
    resolvedAt: null,
  };
  await show(
    <SheetHostProvider>
      <BrowserCard agentId={ADA_ID} handoff={ask} surface={surface} />
    </SheetHostProvider>,
    { state, server: (api) => void fakeBrowserOf.get(api)?.handoffs.set(ask.id, ask) },
  );
  return state;
}
const handedBack = (state: Parameters<typeof asked>[0]) => asked(state, "browser.done").map(([, ...said]) => said);
const typedInPage = () => sent.filter((frame) => JSON.stringify(frame).includes("482913"));

test.each([true, false])(
  "in control (full screen %p): codes go in the page, said there, and Done hands back at once",
  async (surface) => {
    const state = await inControl(surface);
    expect(words()).toContain("Codes and passwords go right into the page's field.");
    await press("Done");
    expect(handedBack(state)).toEqual([["ask-1"]]);
  },
);

test("a note shaped like a code never goes on the first press: the page's field is offered, and only insisting sends it", async () => {
  const state = await inControl(false);
  const note = async (text: string) => {
    await press("Leave a note");
    await type("Anything to add?", text);
    await press("Done");
  };
  await note("482913");
  expect(handedBack(state)).toEqual([]);
  expect(typedInPage()).toEqual([]);
  await press("Type it in the page");
  expect(typedInPage()).toHaveLength(1);
  expect(handedBack(state)).toEqual([]);

  // Another one typed over it is asked about too.
  await note("482913");
  await type("Anything to add?", "771204");
  await press("Done");
  expect(handedBack(state)).toEqual([]);
  await type("Anything to add?", "482913");
  await press("Done");
  await press("Send anyway");
  expect(handedBack(state)).toEqual([["ask-1", "482913"]]);
});

test("a note in words goes at once", async () => {
  const state = await inControl(false);
  await press("Leave a note");
  await type("Anything to add?", "Use the test account");
  await press("Done");
  expect(handedBack(state)).toEqual([["ask-1", "Use the test account"]]);
  expect(pressable("Send anyway")).toBeNull();
});

test("a computer without Google Chrome says so at once, with its name, through the retries", async () => {
  await show(
    <SheetHostProvider>
      <BrowserCard agentId={ADA_ID} surface opens />
    </SheetHostProvider>,
    {
      state: seedState(),
      server: (api) => {
        const machines = fakeMachinesOf.get(api);
        machines?.pair({ id: "m-home", name: "Laptop", agents: [{ id: ADA_ID, name: "Ada", handle: "ada" }] });
        machines?.pair({ id: "m-asked", name: "Server box" });
      },
    },
  );
  const push = (message: Record<string, unknown>) =>
    act(async () => {
      for (const hear of heard) hear({ agentId: ADA_ID, ...message });
      await Bun.sleep(20);
    });
  await push({
    type: "browser.unavailable",
    reason: "unavailable",
    code: "browser.chrome_missing",
    machineId: "m-asked",
  });
  const missing = "Server box has no Google Chrome, which the browser runs on. Install it there, then try again.";
  expect(words()).toContain(missing);
  // A retry's status comes before the computer refuses again.
  const status = { type: "browser.status", mode: "watch", controllerUserId: null, handoff: null };
  await push(status);
  expect(words()).toContain(missing);
  // Someone else holds the page there now: it opened, and no frame comes to this viewer.
  await push({ ...status, hidden: true });
  expect(words()).not.toContain(missing);
});
