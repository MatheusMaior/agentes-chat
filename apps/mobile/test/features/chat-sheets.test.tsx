import { describe, expect, test } from "bun:test";
import { useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { openChat, pass } from "../chat";
import { now } from "../native";
import { ADA_ID, asked, ENG_ID, GENERAL_ID, ORG_ID, on, phone, press, settle, show, words } from "../render";

const { router } = await import("expo-router");
const { SheetHostProvider, useSheet } = await import("../../src/features/shared/SheetHost");
const { Sheet } = await import("../../src/ui");

const sheets = () =>
  on()
    .queryAllByRole("dialog")
    .map((el) => el.textContent);

test("another conversation picked: once the sheet is gone, with nothing of the one before in its address", async () => {
  const sheetsThen: number[] = [];
  await openChat({ params: { channelId: ENG_ID, thread: "t-1", handoff: "h-1", m: "m-1" } });
  const { setParams } = router;
  router.setParams = (params) => {
    sheetsThen.push(sheets().length);
    setParams(params);
  };
  await press(/See who is here/, { hold: 500 });
  await press("general");
  await pass();
  router.setParams = setParams;
  expect(phone.params).toEqual({ channelId: GENERAL_ID, thread: "", handoff: "", m: "" });
  expect(sheetsThen).toEqual([0]);
});

test('in a mission\'s conversation, the "+" shows where it stands on a sheet and sends nothing', async () => {
  const { state } = await openChat({
    threadId: "m-1",
    server: (api) => {
      const mission = api.missions.create(ORG_ID, {
        agentId: ADA_ID,
        channelId: ENG_ID,
        threadId: "m-1",
        goal: "Login",
      });
      api.missions.ofThread = () => mission;
    },
  });
  await press("Attach and more");
  await pass();
  await press(/^Sum up/);
  await pass();
  expect(sheets().at(-1)).toContain("0 of 0 items done");
  expect(sheets().at(-1)).toContain("1 session running on the computer");
  expect(asked(state, "chat.post")).toEqual([]);
  expect(words()).not.toContain("what happened while I was away");
});

describe("a screen's sheets", () => {
  let host: ReturnType<typeof useSheet>;
  function Screen() {
    host = useSheet();
    return null;
  }
  const open = () =>
    show(
      <SheetHostProvider>
        <Screen />
      </SheetHostProvider>,
    );
  /** What a person does, one thing right after another, then what is left on screen. */
  async function after(...steps: (() => void)[]) {
    for (const step of steps) act(step);
    await settle();
    return sheets();
  }

  test("opened while the last one still slides away, the next comes up once that is gone", async () => {
    await open();
    expect(await after(() => host.open("first"))).toEqual(["first"]);
    expect(
      await after(
        () => host.close(),
        () => host.open("second"),
      ),
    ).toEqual(["second"]);
    expect(await after(() => host.push("over it"))).toEqual(["second", "over it"]);
    expect(await after(() => host.back())).toEqual(["second"]);
    expect(await after(() => host.close())).toEqual([]);
  });

  test("closed before it came up, a sheet goes as it lands", async () => {
    await open();
    await after(() => host.open("first"));
    await after(
      () => host.close(),
      () => host.open("second"),
      () => host.close(),
    );
    expect(sheets()).toEqual([]);
  });

  test("the keyboard leaves for a sheet, after the screen under it had its look at it", async () => {
    await open();
    const up: boolean[] = [];
    host.subscribe((opens) => opens && up.push(now.keyboard));
    now.keyboard = true;
    await after(() => host.open("first"));
    expect([up, now.keyboard]).toEqual([[true], false]);
  });

  test("one the phone couldn't show counts as closed: its owner hears it, and it opens the next time", async () => {
    let turn = (_open: boolean) => {};
    const heard: string[] = [];
    function Owner() {
      const [shown, setShown] = useState(false);
      turn = setShown;
      return (
        <Sheet
          open={shown}
          onClose={() => {
            heard.push("closed");
            setShown(false);
          }}
          onGone={() => heard.push("gone")}
        >
          the choices
        </Sheet>
      );
    }
    await show(<Owner />);
    phone.noSheets = true;
    expect(await after(() => turn(true))).toEqual([]);
    expect(heard).toEqual(["closed", "gone"]);
    phone.noSheets = false;
    expect(await after(() => turn(true))).toEqual(["the choices"]);
  });
});
