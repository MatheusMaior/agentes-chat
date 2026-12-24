import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Agent, CodeSessionDevice, PhoneDevice } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { ComputerScreenBody, PhoneScreenBody } from "@/components/code/CodeScreen";
import { PhoneLive, PhoneLiveCard } from "@/components/devices/PhoneLive";
import { createFakeApi, fakeDevicesOf } from "./fake-api";
import type { FakeSocket } from "./fake-socket";
import { acmeDevices, acmeState, IPHONE, LIA, PIXEL } from "./fixtures/devices";
import { renderPage, screen, settle, showIn } from "./render";

/*
 * A phone's live screen beside a code session (ADR 0215 §4, §18): in the session's section (`PhoneScreenBody`) it opens
 * as the session's (`session=`) and shows to whom the session lets watch it; its buttons go to the section's header;
 * on the phone's own page it stays a card of its own. The session's computer says so, with nothing streaming, while
 * its agent works on another computer.
 */

let drawn: typeof globalThis.createImageBitmap | undefined;
afterEach(() => {
  cleanup();
  if (drawn) globalThis.createImageBitmap = drawn;
  drawn = undefined;
});

/** Pictures decode as a phone-sized bitmap (the DOM the tests run on has no decoder). */
function decodePictures() {
  drawn = globalThis.createImageBitmap;
  globalThis.createImageBitmap = (async () => ({ width: 1080, height: 2400, close() {} })) as never;
}

const devices = acmeDevices();
const host = devices.devices.find((d) => d.phones.some((p) => p.id === PIXEL));
const pixel = host?.phones.find((p) => p.id === PIXEL) as PhoneDevice;
/** The Pixel, ready, nobody on it. */
const readyPixel: PhoneDevice = { ...pixel, status: { kind: "ready" } };

async function draw(node: ReactNode) {
  const api = createFakeApi(acmeState());
  fakeDevicesOf.get(api)?.set(acmeDevices());
  const page = await renderPage(node, { api, org: true });
  await showIn(page.services, "en");
  await settle(3);
  const screens = () => page.sockets.sockets.filter((s) => s.url.includes("/api/phone-screen"));
  return { ...page, screens };
}

/** Its first picture arrives on `socket`. */
async function picture(socket: FakeSocket | undefined) {
  if (!socket) throw new Error("no screen socket");
  await act(async () => socket.open());
  await act(async () => {
    socket.onmessage?.({ data: new ArrayBuffer(8) });
  });
  await settle(4);
}

/** PhoneLive with its buttons in a slot of its own, as a session's section header gives one. */
function InSlot(props: { phone: PhoneDevice; sessionId?: string; watch?: boolean }) {
  const [acts, setActs] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <div className="slot" data-testid="slot" ref={setActs} />
      <PhoneLive host="Sam's MacBook Pro" slots={{ actions: acts }} {...props} />
    </>
  );
}

describe("PhoneLive", () => {
  test("in a session it opens as the session's; on its own page it doesn't", async () => {
    const inSession = await draw(<InSlot phone={readyPixel} sessionId="cs-1" />);
    const url = new URL(inSession.screens().at(-1)?.url ?? "");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ phoneId: PIXEL, mode: "watch", session: "cs-1" });
    cleanup();
    const own = await draw(<InSlot phone={readyPixel} />);
    expect(new URL(own.screens().at(-1)?.url ?? "").searchParams.has("session")).toBe(false);
  });

  test("the session lets someone who may not use the phone watch it, never take it", async () => {
    decodePictures();
    const notMine: PhoneDevice = { ...readyPixel, mayUse: false, ownerUserId: "u-ana", mayManage: false };
    const page = await draw(<InSlot phone={notMine} sessionId="cs-1" watch />);
    const socket = page.screens().at(-1);
    expect(socket?.url).toContain("mode=watch");
    await picture(socket);
    expect(document.body.textContent).not.toContain("You can't see this screen");
    expect(screen().queryByRole("button", { name: "Take control" })).toBeNull();
  });

  test("not watched by the session, someone who may not use it sees why, and nothing opens", async () => {
    const notMine: PhoneDevice = { ...readyPixel, mayUse: false, ownerUserId: "u-ana", mayManage: false };
    const page = await draw(<InSlot phone={notMine} sessionId="cs-1" />);
    expect(page.screens()).toEqual([]);
    expect(document.body.textContent).toContain("You can't see this screen");
  });

  test("its buttons go into the slot: Take control and Full screen, once there is a picture", async () => {
    decodePictures();
    const page = await draw(<InSlot phone={readyPixel} sessionId="cs-1" />);
    const slot = screen().getByTestId("slot");
    // Nothing to fill a full screen with yet.
    expect(within(slot).queryByRole("button", { name: "Full screen" })).toBeNull();
    await picture(page.screens().at(-1));
    expect(within(slot).getByRole("button", { name: "Take control" })).toBeTruthy();
    const full = within(slot).getByRole("button", { name: "Full screen" });
    expect(full.querySelector("svg")).toBeTruthy();
    expect(document.querySelector(".dv-screen__acts")).toBeNull();
  });

  test("an accent, which an Android phone has no key for, says so and isn't sent; plain letters go", async () => {
    decodePictures();
    const page = await draw(<InSlot phone={readyPixel} />);
    await picture(page.screens().at(-1));
    fireEvent.click(screen().getByRole("button", { name: "Take control" }));
    await settle(3);
    const socket = page.screens().at(-1);
    await picture(socket);
    const typed = () =>
      ((socket?.sent ?? []) as { type: string; text?: string }[]).flatMap((f) => (f.type === "text" ? [f.text] : []));
    const stage = screen().getByRole("application");
    for (const key of ["o", "é"]) fireEvent.keyDown(stage, { key });
    fireEvent.paste(stage, { clipboardData: { getData: () => "olá" } });
    await settle(2);
    expect(typed()).toEqual(["o"]);
    expect(document.body.textContent).toContain("Type anything else on the phone itself.");
  });

  test("its page's card keeps the card, with a title id of its own per phone", async () => {
    const iphone = host?.phones.find((p) => p.id === IPHONE) as PhoneDevice;
    await draw(
      <>
        <PhoneLiveCard phone={readyPixel} host="Sam's MacBook Pro" />
        <PhoneLiveCard phone={{ ...iphone, status: { kind: "ready" } }} host="Sam's MacBook Pro" />
      </>,
    );
    const cards = screen().getAllByRole("region", { name: "Screen" });
    expect(cards).toHaveLength(2);
    const ids = cards.map((c) => c.getAttribute("aria-labelledby"));
    expect(new Set(ids).size).toBe(2);
    for (const card of cards) expect(card.querySelector(".dv-screen__acts")).toBeTruthy();
  });
});

describe("a phone's section in the session", () => {
  const device = (watch: boolean): CodeSessionDevice => ({
    phoneId: PIXEL,
    addedBy: { type: "agent", id: LIA },
    at: "2026-12-01T12:00:00.000Z",
    watch,
  });

  test("a phone this person's list has: its live screen, watched with the session's leave", async () => {
    const page = await draw(
      <PhoneScreenBody
        device={device(true)}
        found={{ phone: { ...readyPixel, mayUse: false }, host: "Sam's MacBook Pro" }}
        loading={false}
        failed={null}
        sessionId="cs-1"
        root={null}
        acts={null}
        altId="alt-1"
      />,
    );
    expect(page.screens().at(-1)?.url).toContain("session=cs-1");
    expect(document.getElementById("alt-1")?.textContent).toContain("Pixel 8");
  });

  test("one it doesn't have: why, under no name; still reading; the list not read", async () => {
    const body = (over: { loading?: boolean; failed?: Error | null }) => (
      <PhoneScreenBody
        device={device(false)}
        found={null}
        loading={over.loading ?? false}
        failed={over.failed ?? null}
        sessionId="cs-1"
        root={null}
        acts={null}
        altId="alt-1"
      />
    );
    const forbidden = await draw(body({}));
    const cover = () => document.querySelector(".dv-screen__cover") as HTMLElement;
    expect(cover().querySelector("strong")?.textContent).toBe("You can't see this screen");
    expect(cover().textContent).toContain("Its owner chooses who can use this phone.");
    expect(forbidden.screens()).toEqual([]);
    cleanup();
    await draw(body({ loading: true }));
    expect(cover().querySelector("strong")?.textContent).toBe("Opening the screen…");
    cleanup();
    await draw(body({ failed: new Error("boom") }));
    expect(cover().textContent).not.toContain("Its owner chooses");
  });
});

describe("the session's computer", () => {
  const agent = () => acmeState().agents.find((a) => a.id === LIA) as Agent;

  test("while its agent works on another computer: the cover says where the session is", async () => {
    const page = await draw(
      <ComputerScreenBody
        agent={agent()}
        root={null}
        sub={null}
        acts={null}
        altId="alt-c"
        elsewhere
        computer="Sam's MacBook Pro"
      />,
    );
    const cover = document.querySelector(".brw-dim__box") as HTMLElement;
    expect(cover.textContent).toContain("The session is on Sam's MacBook Pro");
    expect(cover.textContent).toContain(
      "Lia is on another computer now. The screen comes back here once Lia is on Sam's MacBook Pro again.",
    );
    // Only the cover on its stage: no screen of the computer under it, and nothing streams.
    expect(document.querySelectorAll(".code-sstage")).toHaveLength(1);
    expect(document.querySelector(".code-sstage .brw-dim")).toBeTruthy();
    expect(page.sockets.sockets.filter((x) => !x.url.includes("/api/ws"))).toEqual([]);
  });
});
