import { beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { above } from "../chat";
import { animate, motion as preference, styleOf } from "../native";
import { ADA_ID, field, press, show } from "../render";

const { useAnimatedRef } = await import("react-native-reanimated");
const { TeamPeek } = await import("../../src/features/chats/TeamPeek");
const { BAR, barParts, barRoom } = await import("../../src/features/tabs/bar");
const { BottomBar } = await import("../../src/features/tabs/BottomBar");
const { createBarControl } = await import("../../src/features/tabs/control");
const { useBarMotion } = await import("../../src/features/tabs/use-bar-motion");
const { router } = await import("../../src/ui/navigation");
const { TabFoot } = await import("../../src/ui/tab-foot");
const { noteWorkspaceOnScreen } = await import("../../src/features/links/on-screen");
const { redirectSystemPath } = await import("../../app/+native-intent");

/** A list with plenty to read, from its top. */
const LONG = 3000;

beforeEach(() => {
  preference.less = false;
});

/** The bar over Conversas, as the tabs hold it, on a phone with this inset under it, and what a root keeps with it. */
async function overChats(root: ReactNode = null, inset = 34) {
  const parts = barParts("ios", inset);
  const control = createBarControl();
  control.arrive("chats");
  const held: { motion?: ReturnType<typeof useBarMotion> } = {};
  function Foot() {
    held.motion = useBarMotion(control, parts, false);
    return (
      <TabFoot.Provider value={{ node: null, height: barRoom("ios", inset, parts), bar: held.motion.foot }}>
        {root}
        <BottomBar
          control={control}
          motion={held.motion}
          parts={parts}
          glass={false}
          chats={0}
          waiting={0}
          onCall={false}
        />
      </TabFoot.Provider>
    );
  }
  await show(<Foot />);
  return { control, motion: held.motion as ReturnType<typeof useBarMotion> };
}

test("another workspace gives the four places back, wherever the list before it was read down to", async () => {
  const { control, motion } = await overChats();
  await act(async () => {
    for (const y of [40, 200]) {
      motion.foot.list.set({ y, end: LONG });
      animate();
    }
  });
  expect(motion.fold.get()).toBe(1);
  await act(async () => control.close());
  expect({ fold: motion.fold.get(), folded: control.get().folded }).toEqual({ fold: 0, folded: false });
});

test("a link to the place under the search shows that place; a screen opened from the search leaves it to come back to", async () => {
  const { control } = await overChats();
  await act(async () => control.open());
  await act(async () => router.push("/chat/geral"));
  expect(control.get().searching).toBe(true);
  await act(async () => router.navigate("/"));
  expect(control.get().searching).toBe(false);
});

test("so does a link from outside the app", async () => {
  const { control } = await overChats();
  noteWorkspaceOnScreen("org-1");
  const follow = async (path: string) => {
    await act(async () => control.open());
    await act(async () => {
      redirectSystemPath({ path, initial: false });
    });
    return control.get().searching;
  };
  try {
    expect(await follow("https://app.agentes.chat/org/org-1/home")).toBe(false);
    expect(await follow("agenteschat://activity")).toBe(false);
    expect(await follow("https://app.agentes.chat/org/org-1/c/geral")).toBe(true);
  } finally {
    noteWorkspaceOnScreen(null);
  }
});

test("two quick taps on a place take the one being left nowhere, and one drawn on the way is never in front", async () => {
  const { control } = await overChats();
  let tops = 0;
  control.onTop(() => {
    tops++;
  });
  await press("Drive");
  await press("Drive");
  expect(tops).toBe(0);
  await press("Agents");
  await act(async () => control.arrive("drive"));
  expect(control.get().tab).toBe("chats");
  await act(async () => control.arrive("agents"));
  expect(control.get().tab).toBe("agents");
  await press("Agents");
  expect(tops).toBe(1);
});

test("the team past the list's end comes up from the field's edge, over the places or on their line", async () => {
  /** The end of Conversas, pulled by nobody. */
  function End() {
    return <TeamPeek scroll={useAnimatedRef()} agents={ADA_ID} />;
  }
  const { motion } = await overChats(<End />, 0);
  /** How far over the screen's foot the bottom edge of what `el` is in stands, what moves it counted. */
  const over = (el: Element) => {
    let up = 0;
    for (const at of above(el)) {
      const { bottom = 0, transform = [] } = styleOf(at);
      up += bottom;
      for (const move of transform) up -= move.translateY ?? 0;
    }
    return up;
  };
  // Kept from a screen reader, and drawn before the bar: the first of what is.
  const team = document.querySelector("[data-unread]") as Element;
  const stand = () => ({ team: over(team), field: over(field("Search")) + BAR.field });
  const whole = stand();
  expect(whole.team).toBe(whole.field);
  await act(async () => {
    for (const y of [40, 200]) {
      motion.foot.list.set({ y, end: LONG });
      animate();
    }
  });
  const folded = stand();
  expect(folded.field).toBeLessThan(whole.field);
  expect(folded.team).toBe(folded.field);
});
