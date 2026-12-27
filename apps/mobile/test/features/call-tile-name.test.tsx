import { expect, mock, spyOn, test } from "bun:test";
import type { CallView } from "@agenteschat/client";
import { NAME_WAIT_MS } from "@agenteschat/client/lib/call-card";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import { t } from "i18next";
import { act, type ReactNode } from "react";
import { given } from "../native";
import { on, show } from "../render";

// Its hand and its face move by the phone's own animations, which have no stand-in here.
mock.module("../../src/features/calls/hand", () => ({
  HandFace: ({ children }: { children: ReactNode }) => children,
  HandChip: () => null,
}));
type RoomMember = import("../../src/features/calls/logic").RoomMember;
const { tilesOf } = await import("../../src/features/calls/logic");
const { CallPerson, CallTile } = await import("../../src/features/calls/parts");

/** The tile of `identity`, whom the workspace's lists don't have, before and after the 8 s it waits for a name. */
async function unknownTile(call: CallView | undefined, room: RoomMember[], identity: string) {
  const tile = tilesOf(call, room, "u-walter").find((x) => x.identity === identity);
  if (!tile) throw new Error("no tile");
  const waits: (() => void)[] = [];
  const real = globalThis.setTimeout;
  const clock = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
    ms === NAME_WAIT_MS ? waits.push(run) : real(run, ms)) as never);
  try {
    await show(
      <CallTile
        t={t}
        tile={tile}
        width={160}
        face={undefined}
        viewer="u:u-walter"
        still
        onWhy={() => {}}
        onWatch={() => {}}
      />,
    );
    const before = document.body.innerHTML;
    await act(async () => {
      for (const run of waits) run();
    });
    return { waits: waits.length, before };
  } finally {
    clock.mockRestore();
  }
}

test("someone the workspace's lists don't have yet: no word for them until 8 s have gone by", async () => {
  const room = { identity: "u:u-new", speaking: false, mic: true, camera: false, attributes: {}, marks: NO_MARKS };
  const { waits, before } = await unknownTile(undefined, [room as never], "u:u-new");
  expect(waits).toBeGreaterThan(0);
  expect(before).not.toContain("Person");
  expect(on().getByText("Person")).toBeTruthy();
});

test("an agent being called, not in the lists yet: no made-up name, then Agent, never Person, and Ringing throughout", async () => {
  const call = { participants: [{ kind: "agent", id: "a-new", state: "joining", voice: "live" }] };
  const { before } = await unknownTile(call as never, [], "a:a-new");
  expect(before).not.toContain(">Agent<");
  expect(before).toContain("Ringing");
  expect(on().getByText("Agent")).toBeTruthy();
  expect(on().getByText("Ringing")).toBeTruthy();
});

test("who fills the page keeps their name where a notice leaves no room for it and the face", async () => {
  const room = { identity: "u:u-joao", speaking: false, mic: true, camera: false, attributes: {}, marks: NO_MARKS };
  const [tile] = tilesOf(undefined, [room as never], "u-walter").filter((x) => x.id === "u-joao");
  if (!tile) throw new Error("no tile");
  await show(
    <CallPerson
      tile={tile}
      face={undefined}
      viewer="u:u-walter"
      still
      drop={null}
      clock="0:42"
      size={100}
      room={0}
      filmed={false}
      onFace={() => {}}
      onWhy={() => {}}
      onWatch={() => {}}
    />,
  );
  const who = on().getByText("João").parentElement as HTMLElement;
  let scroll = who.parentElement;
  while (scroll && !given.get(scroll)?.onLayout) scroll = scroll.parentElement;
  const lay = (part: Element | null | undefined, height: number) =>
    act(async () =>
      given.get(part as Element)?.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } }),
    );
  const face = () => on().queryByText("J") !== null;
  await lay(who, 250);
  await lay(scroll, 300);
  expect(face()).toBe(true);
  await lay(scroll, 200);
  expect([face(), on().queryByText("João") !== null]).toEqual([false, true]);
  await lay(who, 102);
  expect(face()).toBe(false);
  await lay(scroll, 300);
  expect(face()).toBe(true);
});
