import { expect, test } from "bun:test";
import { useState } from "react";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { busy, holdsUnder } from "./native";
import { press, show, toPress } from "./render";

const { HoldButton } = await import("../src/ui/HoldButton");
const { holdTick } = await import("../src/ui/hold-clock");

/** Whether each of these frames, so many ms apart, finds a hold of 700 ms confirmed. */
function frames(...apart: number[]) {
  let at = 0;
  return apart.map((passed) => {
    const tick = holdTick(at, passed, 700);
    at = tick.at;
    return tick.done;
  });
}

test("a hold is confirmed once its time went by, and not while the phone stood still under the finger", () => {
  const smooth = frames(...Array.from({ length: 60 }, () => 16)).indexOf(true) * 16;
  expect(smooth).toBeGreaterThan(700);
  expect(smooth).toBeLessThan(750);
  expect(frames(16, 5000, 5000, 16)).not.toContain(true);
});

test("what goes away during the hold, decided by someone else, is not asked", async () => {
  let asked = 0;
  let decide = () => {};
  const Card = () => {
    const [decided, setDecided] = useState(false);
    decide = () => setDecided(true);
    return <HoldButton label="Hold to approve" disabled={decided} onConfirm={() => asked++} />;
  };
  await show(<Card />);
  const [finger] = holdsUnder(toPress("Hold to approve"));
  await act(async () => finger?.onBegin?.({}));
  await act(() => new Promise((r) => setTimeout(r, 200)));
  await act(async () => decide());
  await act(() => new Promise((r) => setTimeout(r, 900)));
  expect(asked).toBe(0);
});

test("a second hold, before a busy app hears of the first, asks once", async () => {
  let asked = 0;
  await show(<HoldButton label="Hold to approve" onConfirm={() => asked++} />);
  const free = busy();
  await press("Hold to approve", { hold: 900 });
  await press("Hold to approve", { hold: 900 });
  expect(asked).toBe(0);
  await act(async () => free());
  expect(asked).toBe(1);
});
