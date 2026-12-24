import { expect, mock, test } from "bun:test";
import type { ReactElement } from "react";
import { connect, drag, layOut, pansOf, push, sayHeld, sockets, touchMic } from "./chat";
import { on, show } from "./render";

const { Pressable, Text, TextInput, View } = await import("react-native");
const gestures = await import("react-native-gesture-handler");
const { GestureDetector, useCompetingGestures, useExclusiveGestures, useLongPressGesture } = gestures;
const { Gesture, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } = gestures;

/** The field, and a control with this name in what `held` puts around it. */
const Part = ({ name, held }: { name: string; held: (control: ReactElement) => ReactElement }) => (
  <>
    <TextInput accessibilityLabel="Message" multiline />
    {held(<Pressable accessibilityRole="button" accessibilityLabel={name} />)}
  </>
);
const button = (name: string) => on().getByRole("button", { name });
const took = mock();

test("with no socket open, nothing can be told to the app", async () => {
  sockets.length = 0;
  await expect(push({ type: "ready" })).rejects.toThrow("the app opened no socket");
  await expect(connect("c-1")).rejects.toThrow("the app opened no socket");
});

test("a part that never asks for its size is not laid out", async () => {
  await show(<Text>Due today</Text>);
  expect(() => layOut(on().getByText("Due today"), { width: 10 })).toThrow('nothing asks for the size of "Due today"');
  await show(<View accessibilityLabel="Card" onLayout={took} />);
  took.mockClear();
  layOut(on().getByLabelText("Card"), { width: 10 });
  expect(took).toHaveBeenCalledTimes(1);
});

test.each([true, false])("a hold that is on (%p) is held, one that is off is not", async (enabled) => {
  const Send = () => {
    const hold = useLongPressGesture({ enabled, onActivate: took });
    return <Part name="Send" held={(control) => <GestureDetector gesture={hold}>{control}</GestureDetector>} />;
  };
  const Mic = () => {
    const touch = usePanGesture({ enabled, onBegin: took });
    return (
      <Part name="Hold to record" held={(control) => <GestureDetector gesture={touch}>{control}</GestureDetector>} />
    );
  };
  for (const [ui, hold, off] of [
    [<Send key="s" />, () => sayHeld("Hi"), "holding Send does nothing here"],
    [<Mic key="m" />, touchMic, "holding the microphone does nothing here"],
  ] as const) {
    took.mockClear();
    await show(ui);
    if (enabled) await hold();
    else await expect(hold()).rejects.toThrow(off);
    expect(took).toHaveBeenCalledTimes(enabled ? 1 : 0);
  }
});

test("a drag reaches its pan however the part shares its gestures", async () => {
  const Shared = () => {
    const pan = usePanGesture({ activeOffsetX: [-10, 10], onActivate: took });
    const tap = useTapGesture({});
    const hold = useLongPressGesture({});
    const moves = useSimultaneousGestures(usePinchGesture({}), pan);
    const all = useCompetingGestures(hold, useExclusiveGestures(tap, moves));
    return <Part name="Picture" held={(control) => <GestureDetector gesture={all}>{control}</GestureDetector>} />;
  };
  await show(<Shared />);
  took.mockClear();
  expect(pansOf(button("Picture"))).toHaveLength(1);
  expect(await drag(button("Picture"), 5)).toBeNull();
  expect(await drag(button("Picture"), 20)).not.toBeNull();
  expect(took).toHaveBeenCalledTimes(1);
});

test("a drag on a gesture nothing stands in for fails by its name, instead of finding no one to take it", async () => {
  const pan = Gesture.Pan();
  await show(<Part name="Row" held={(control) => <GestureDetector gesture={pan}>{control}</GestureDetector>} />);
  await expect(drag(button("Row"), 20)).rejects.toThrow('"Gesture.enabled" has no stand-in');
});
