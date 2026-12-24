import { expect, mock, test } from "bun:test";
import { type ComponentProps, type ReactNode, useImperativeHandle } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { phone, press, pressable, settle, show } from "../render";

/** The system's search field at the foot of the screen: what it reports to the app, and what the app asks of it. */
let field: Record<string, ((event: unknown) => void) | undefined> = {};
const asked: string[] = [];
const commands = {
  focus: () => {},
  blur: () => {},
  setText: (text: string) => void asked.push(`text "${text}"`),
  cancelSearch: () => void asked.push("cancel"),
};
const router = await import("expo-router");
const Shown = ({ children }: { children?: ReactNode }) => children;
mock.module("expo-router", () => ({
  ...router,
  Stack: Object.assign(Shown, {
    Screen: router.Stack.Screen,
    SearchBar: ({ ref, ...events }: { ref: never }) => {
      useImperativeHandle(ref, () => commands as never, []);
      field = events;
      return null;
    },
    Toolbar: Object.assign(Shown, {
      Menu: Shown,
      SearchBarSlot: () => null,
      MenuAction: (action: { children: string; onPress: () => void }) => (
        <button type="button" onClick={action.onPress}>
          {action.children}
        </button>
      ),
    }),
  }),
}));
mock.module("../../src/features/dock/here", () => ({ DOCK_HERE: true, useDocked: () => true }));

const reanimated = await import("react-native-reanimated");
type List = ComponentProps<typeof reanimated.default.ScrollView>;
const lists: List[] = [];
const { ScrollView } = reanimated.default;
mock.module("react-native-reanimated", () => ({
  ...reanimated,
  default: {
    ...reanimated.default,
    ScrollView: (props: List) => {
      lists.push(props);
      return <ScrollView {...props} />;
    },
  },
}));

const { SectionRoot } = await import("../../src/features/dock/SectionBar");
const { LargeTitleScreen } = await import("../../src/ui/LargeTitleScreen");

/** What the field reports, all of it before the app draws again. */
const reports = async (...events: [name: string, text?: string][]) => {
  await act(async () => {
    for (const [name, text] of events) field[name]?.({ nativeEvent: { text } });
  });
  await settle();
};
const CHIP = "Remove has: Link";
/** Chats with its search on, a filter and a word typed in it. */
async function searching({ drawnTitle = true } = {}) {
  lists.length = 0;
  asked.length = 0;
  await show(
    <SectionRoot section="chats">
      <LargeTitleScreen title="Chats" drawnTitle={drawnTitle} />
    </SectionRoot>,
  );
  await reports(["onFocus"]);
  await reports(["onChangeText", "has:link "]);
  await reports(["onChangeText", "deploy"]);
  expect(pressable(CHIP)).not.toBeNull();
  // The filter taken out of the field, and never what I type written back into it.
  expect(asked.splice(0)).toEqual(['text ""']);
}

test.each([true, false])(
  "a drag of the results puts the keyboard away and the search stays (title drawn: %p)",
  async (drawnTitle) => {
    await searching({ drawnTitle });
    expect(lists[0]?.keyboardDismissMode).toBe("on-drag");
    await reports(["onBlur"], ["onEndEditing"]);
    expect(pressable(CHIP)).not.toBeNull();
  },
);

test("the system's own close ends the search: the X, whose cleared words come with it, or the field put away", async () => {
  await searching();
  await reports(["onCancelButtonPress"], ["onChangeText", ""]);
  expect(pressable(CHIP)).toBeNull();
  expect(pressable("Close")).toBeNull();
  await searching();
  await reports(["onClose"]);
  expect(pressable(CHIP)).toBeNull();
});

test("the app ending the search closes the system's field too: the bar's close, a section opened from the menu", async () => {
  await searching();
  await press("Close");
  expect(asked).toContain("cancel");
  expect(pressable(CHIP)).toBeNull();
  await searching();
  await press("Drive");
  expect(asked).toContain("cancel");
  expect(pressable(CHIP)).toBeNull();
  expect(phone.opened).toEqual(["/(sheet)/section/drive"]);
});
