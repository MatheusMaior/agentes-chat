import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { type ReactNode, useState } from "react";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { motion } from "./native";
import { show, until } from "./render";

/** A picture as the colours it was drawn with. */
type Inks = (string | undefined)[];
/** Whether the last canvas drawn holds a picture the clock changes (a shared value), or one still frame. */
let living = false;
/** The last picture put on a canvas: a face's body, over its sky. */
let last: Inks | { value: Inks } = [];
const skia = await import("@shopify/react-native-skia");
mock.module("@shopify/react-native-skia", () => ({
  ...skia,
  Canvas: ({ children }: { children: ReactNode }) => children,
  Picture: ({ picture }: { picture: typeof last }) => {
    living = "value" in picture;
    last = picture;
    return null;
  },
  createPicture: (draw: (inks: Inks) => void) => {
    const inks: Inks = [];
    draw(inks);
    return inks;
  },
}));
mock.module("../src/agent/skia-ctx", () => ({
  replay: (inks: Inks, ops: { color?: string }[]) => {
    for (const { color } of ops) inks.push(color);
  },
}));

const { bodyTones } = await import("@agenteschat/ui/agent/engine");
const { AgentAvatar } = await import("../src/agent/AgentAvatar");
const { frameClock } = await import("../src/agent/clock");
const { LivePause } = await import("../src/agent/live");
const { InkOrbit, PixelStop } = await import("../src/agent/PixelMarks");
const { PixelOrbit } = await import("../src/agent/PixelOrbit");
const { StickerCanvas } = await import("../src/agent/StickerCanvas");
const { noteLaunched } = await import("../src/lib/after-launch");

const joins = spyOn(frameClock, "subscribe");
afterEach(() => joins.mockClear());

const look = { color: "sky", eyes: "happy" } as const;
/** Drawn on a screen that shows, or one that doesn't (`paused`), for someone who wants less motion (`less`) or not. */
const draw = async (ui: ReactNode, { paused = false, less = false } = {}) => {
  joins.mockClear();
  motion.less = less;
  await show(<LivePause paused={paused}>{ui}</LivePause>);
};
/** How the marks on screen loop: "running", or "paused" where they are; none when they stand still. */
const loops = () => [
  ...new Set([...document.querySelectorAll("[data-loops]")].map((el) => el.getAttribute("data-loops"))),
];

test("the marks of work loop on a screen that shows, wait on one that doesn't, and never move with less motion", async () => {
  for (const mark of [
    <PixelOrbit key="agent" color="sky" />,
    <InkOrbit key="ink" />,
    <PixelStop key="stop" color="#111" />,
  ]) {
    await draw(mark);
    expect(loops()).toEqual(["running"]);
    await draw(mark, { paused: true });
    expect(loops()).toEqual(["paused"]);
    await draw(mark, { less: true });
    expect(loops()).toEqual([]);
  }
  await draw(<PixelOrbit color="sky" still />);
  expect(loops()).toEqual([]);
  await draw(<PixelStop color="#111" moving={false} />);
  expect(loops()).toEqual([]);
});

test("a face lives once the launch is over, where it shows and motion is wanted, the one at work apart from the idle", async () => {
  const face = (over = {}) => <AgentAvatar agent={{ ...look, id: "ada" }} size={40} live {...over} />;
  await draw(face());
  expect(joins).not.toHaveBeenCalled();
  noteLaunched();
  await until(() => expect(joins).toHaveBeenCalled());
  expect(joins.mock.calls.at(-1)?.[1]).toBe(false);
  expect(living).toBe(true);
  await draw(face({ mode: "run" }));
  expect(joins.mock.calls.at(-1)?.[1]).toBe(true);
  for (const [over, how] of [
    [{}, { paused: true }],
    [{}, { less: true }],
    [{ live: false }, {}],
  ] as const) {
    await draw(face(over), how);
    expect(joins).not.toHaveBeenCalled();
  }
  const sticker = <StickerCanvas look={look} mood="wave" size={80} seed="ada" live />;
  await draw(sticker);
  expect(joins).toHaveBeenCalled();
  expect(living).toBe(true);
  for (const how of [{ paused: true }, { less: true }]) {
    await draw(sticker, how);
    expect(joins).not.toHaveBeenCalled();
    expect(living).toBe(false);
  }
});

test("a face whose agent becomes known while a screen slides is that agent's at once, its body with its sky", async () => {
  noteLaunched();
  let become = (_: "teal" | "rose") => {};
  function Row() {
    const [color, setColor] = useState<"teal" | "rose">("teal");
    become = setColor;
    return <AgentAvatar agent={{ ...look, color, id: "ada" }} size={40} live />;
  }
  await draw(<Row />);
  await until(() => expect(living).toBe(true));
  const wears = (color: "teal" | "rose") => {
    const inks = "value" in last ? last.value : last;
    return bodyTones(color).some((tone) => inks.includes(tone));
  };
  expect(wears("teal")).toBe(true);
  const slideEnds = frameClock.hold();
  await act(async () => become("rose"));
  expect({ rose: wears("rose"), teal: wears("teal") }).toEqual({ rose: true, teal: false });
  slideEnds();
});
