import { expect, test } from "bun:test";
import { useState } from "react";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { given, scrolled } from "./native";
import { press, show, toPress } from "./render";

const { GlassTabs } = await import("../src/ui/GlassTabs");

/** The words and how wide each is: together, more than the 390 the phone has. */
const WIDE = { All: 110, Unread: 170, Waiting: 180 };

test("a word that takes effect half out of the capsule is brought in whole, and one in sight moves nothing", async () => {
  function Words() {
    const [value, choose] = useState("All");
    return (
      <GlassTabs
        label="Which chats"
        items={Object.keys(WIDE).map((key) => ({ key, label: key }))}
        value={value}
        onChange={choose}
      />
    );
  }
  await show(<Words />);
  await act(async () => {
    let x = 0;
    for (const [word, width] of Object.entries(WIDE)) {
      let box: Element | null = toPress(word);
      while (box && !given.get(box)?.onLayout) box = box.parentElement;
      given.get(box as Element)?.onLayout({ nativeEvent: { layout: { x, y: 0, width, height: 34 } } });
      x += width;
    }
  });
  scrolled.length = 0;
  await press("Unread");
  expect(scrolled).toEqual([]);
  await press("Waiting");
  // The strip ends at 460: past its last 390 there is nothing more to show.
  expect(scrolled.at(-1)?.x).toBeGreaterThanOrEqual(460 - 390);
});
