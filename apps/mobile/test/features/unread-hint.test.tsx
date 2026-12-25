import { expect, test } from "bun:test";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { animate, places } from "../native";
import { controls, settle, show } from "../render";

const { Text, View } = await import("react-native");
const { default: Animated, useAnimatedRef, useSharedValue } = await import("react-native-reanimated");
const { DEFAULT_LAYOUT, movePart } = await import("../../src/features/chats/home-layout");
const { LandRow } = await import("../../src/features/chats/HomeSection");
const { UnreadHint, UnreadRows } = await import("../../src/features/chats/UnreadHint");
const { setHomeLayout, useHomeLayout } = await import("../../src/features/chats/useHomeLayout");

const NEXT = "Go to the next unread conversation";

/** Conversas in four parts 300 tall, on a phone that shows two of them: the unread conversation is in the third. */
function Home() {
  const parts = useHomeLayout();
  const scroll = useAnimatedRef<InstanceType<typeof Animated.ScrollView>>();
  const sight = {
    y: useSharedValue(0),
    screen: useSharedValue(800),
    content: useSharedValue(1200),
    top: 100,
    bottom: 100,
    lead: 0,
  };
  return (
    <UnreadRows>
      <Animated.ScrollView ref={scroll}>
        {parts.order.map((part, at) => (
          <LandRow key={part} unread={part === "pinned" ? "ana" : null}>
            <View
              ref={(view) => {
                const row = (view as unknown as HTMLElement | null)?.parentElement;
                if (row) places.set(row, () => [at * 300, 76]);
              }}
            >
              <Text>{part}</Text>
            </View>
          </LandRow>
        ))}
      </Animated.ScrollView>
      <UnreadHint scroll={scroll} sight={sight} parts={parts} />
    </UnreadRows>
  );
}

test("the way to an unread conversation goes once its part is put where it shows, and comes back with it", async () => {
  /** What the hint offers over the list in this order, a frame after it is drawn. */
  const offered = async (from: number, to: number) => {
    await act(async () => setHomeLayout(movePart(DEFAULT_LAYOUT, from, to)));
    await settle();
    await act(async () => animate());
    return controls();
  };
  await show(<Home />);
  expect(await offered(0, 0)).toEqual([NEXT]);
  expect(await offered(2, 0)).toEqual([]);
  expect(await offered(0, 0)).toEqual([NEXT]);
});
