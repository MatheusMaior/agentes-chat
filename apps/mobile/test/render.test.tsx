import { describe, expect, mock, test } from "bun:test";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { controls, field, on, press, pressable, Stacked, show, type, words } from "./render";

const { Pressable, Text, TextInput, View } = await import("react-native");
const { KeyboardController } = await import("react-native-keyboard-controller");
const { router, useLocalSearchParams, usePreventRemove } = await import("expo-router");
const { Locked } = await import("../src/ui/Locked");

const pay = mock();
const typed = mock();
const Form = ({ editable = true }: { editable?: boolean }) => (
  <>
    <Pressable accessibilityRole="button" accessibilityLabel="Pay" onPress={pay} />
    <TextInput accessibilityLabel="Amount" editable={editable} onChangeText={typed} />
    <Text>Due today</Text>
  </>
);

describe("a drawn screen gives a test what a finger gets", () => {
  test.each([
    [
      "locked while it saves",
      <Locked key="l" when>
        <Form />
      </Locked>,
      [],
    ],
    [
      "locked but read",
      <Locked key="r" when readable>
        <Form />
      </Locked>,
      ["Pay (off)"],
    ],
    [
      "under a view that takes no touch",
      <View key="v" style={[{ pointerEvents: "none" }]}>
        <Form />
      </View>,
      ["Pay (off)"],
    ],
    [
      "folded away",
      <View key="f" style={[{ display: "none" }]}>
        <Form />
      </View>,
      [],
    ],
  ])("%s, nothing is pressed or typed in", async (_, ui, shown) => {
    pay.mockClear();
    typed.mockClear();
    await show(ui);
    expect(controls()).toEqual(shown);
    expect(pressable("Pay")).toBeNull();
    await expect(press("Pay")).rejects.toThrow("nothing to press is named Pay");
    await expect(type("Amount", "10")).rejects.toThrow("named Amount");
    expect([pay.mock.calls, typed.mock.calls]).toEqual([[], []]);
  });

  test("what is folded away is not on screen", async () => {
    await show(
      <View style={{ display: "none" }}>
        <Form />
      </View>,
    );
    expect(words()).not.toContain("Due today");
    expect(on().queryByText("Due today")).toBeNull();
    expect(() => field("Amount")).toThrow("no field on screen is named Amount");
  });

  test("a field that can't be edited takes no typing, and what isn't locked works", async () => {
    await show(<Form editable={false} />);
    await expect(type("Amount", "10")).rejects.toThrow("the field named Amount is off");
    await show(
      <Locked when={false}>
        <Form />
      </Locked>,
    );
    await type("Amount", "10");
    await press("Pay");
    expect([pay.mock.calls.length, typed.mock.calls]).toEqual([1, [["10"]]]);
  });

  test("a button only said to be off fails by its name: a finger still presses it", async () => {
    const half = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Pay"
        accessibilityState={{ disabled: true }}
        onPress={pay}
      />
    );
    await expect(show(half)).rejects.toThrow('"Pay" is said to be off and can be pressed');
    await show(<Pressable accessibilityRole="button" accessibilityLabel="Pay" disabled onPress={pay} />);
    expect(controls()).toEqual(["Pay (off)"]);
  });
});

test("what the app takes from the phone and nothing stands in for can be imported, and fails by its name when used", async () => {
  const { FileMode } = await import("expo-file-system");
  const { launchImageLibraryAsync } = await import("expo-image-picker");
  for (const [name, use] of [
    ["FileMode", () => FileMode.ReadOnly],
    ["launchImageLibraryAsync", () => launchImageLibraryAsync()],
  ] as const)
    expect(use).toThrow(`"${name}" has no stand-in. Add one to apps/mobile/test/native.tsx`);
});

describe("the keyboard's own keys go where the phone takes them", () => {
  const Fields = () => (
    <>
      <TextInput accessibilityLabel="Name" />
      <TextInput accessibilityLabel="Plan" editable={false} />
      <TextInput accessibilityLabel="City" />
    </>
  );
  const typing = () => document.activeElement?.getAttribute("aria-label");

  test("on to the next field that takes typing, back to the one before, and to the one left", async () => {
    await show(<Fields />);
    field("Name").focus();
    const went = (["next", "next", "prev", "prev"] as const).map((way) => {
      KeyboardController.setFocusTo(way);
      return typing();
    });
    expect(went).toEqual(["City", "City", "Name", "Name"]);
    field("Name").blur();
    expect(typing()).toBeNull();
    KeyboardController.setFocusTo("current");
    expect(typing()).toBe("Name");
  });
});

describe("screens stack as the phone's", () => {
  const Reads = ({ name }: { name: string }) => <Text>{`${name} ${JSON.stringify(useLocalSearchParams())} `}</Text>;
  const asked = mock();
  const Form = () => {
    usePreventRemove(true, ({ repeat }) => asked(repeat));
    return <Text>Form</Text>;
  };
  const screens = {
    "/people/new": () => <Reads name="New" />,
    "/people/[id]/edit": () => <Reads name="Edit" />,
    "/people/[id]": () => <Reads name="Person" />,
    "/form": Form,
  };
  const go = async (...links: Parameters<typeof router.push>[0][]) => {
    await show(<Stacked first={<Reads name="Home" />} screens={screens} />, { params: { team: "blue" } });
    for (const link of links) await act(async () => router.push(link));
  };

  test("a pushed screen reads its own link, whichever way it is written, and never the one under it", async () => {
    await go("/people/a%20b/edit?from=home&note=1%2B1");
    expect(words()).toBe('Edit {"from":"home","note":"1+1","id":"a b"} ');
    await go({ pathname: "/people/[id]", params: { id: "a b", tab: 2, none: undefined } });
    expect(words()).toBe('Person {"tab":"2","id":"a b"} ');
    await go("/people/new");
    expect(words()).toBe("New {} ");
  });

  test("a screen changes its own address, not the one under it", async () => {
    await go("/people/ada?tab=1");
    await act(async () => router.setParams({ tab: "2" }));
    expect(words()).toBe('Person {"tab":"2","id":"ada"} ');
    await act(async () => router.back());
    expect(words()).toBe('Home {"team":"blue"} ');
    await act(async () => router.setParams({ team: "red" }));
    expect(words()).toBe('Home {"team":"red"} ');
  });

  test("closing them all leaves the first, and going down to one leaves that one, with the link's own address", async () => {
    await go("/people/ada", "/people/new");
    await act(async () => router.dismissAll());
    expect(words()).toBe('Home {"team":"blue"} ');
    await go("/people/ada", "/people/new", "/people/ada/edit");
    await act(async () => router.dismissTo("/people/ada?tab=3"));
    expect(words()).toBe('Person {"tab":"3","id":"ada"} ');
    await act(async () => router.back());
    expect(words()).toBe('Home {"team":"blue"} ');
  });

  test("going down to one the stack doesn't hold puts it in the top one's place, and what is under stays, held or not", async () => {
    asked.mockClear();
    await go("/form", "/people/new");
    await act(async () => router.dismissTo("/people/ada/edit"));
    expect(words()).toBe('Edit {"id":"ada"} ');
    await act(async () => router.back());
    expect([words(), asked.mock.calls]).toEqual(["Form", []]);
  });

  test("going down finds the screen by its route, and hands it the link's own address", async () => {
    asked.mockClear();
    await go("/people/new", "/people/ada", "/form");
    await act(async () => router.dismissTo("/people/bia"));
    await act(async () => asked.mock.calls[0]?.[0]());
    expect(words()).toBe('Person {"id":"bia"} ');
    await act(async () => router.back());
    expect(words()).toBe("New {} ");
  });

  test.each([
    ["back", () => router.back(), "New", "on top"],
    ["closing them all", () => router.dismissAll(), "Home", "on top or covered"],
    ["going down to one under it", () => router.dismissTo("/people/new"), "New", "on top or covered"],
    ["going down to a tab's root", () => router.dismissTo("/drive"), "Home", "on top or covered"],
    ["another in its place", () => router.replace("/people/ada"), "Person", "on top"],
    ["going down to one that isn't under it", () => router.dismissTo("/people/ada/edit"), "Edit", "on top"],
  ])("%s asks the screen that holds something not saved", async (_, leave, lands, where) => {
    for (const covered of where === "on top" ? [false] : [false, true]) {
      asked.mockClear();
      await go("/people/new", "/form", ...(covered ? ["/people/ada" as const] : []));
      const was = words();
      await act(async () => leave());
      expect(words()).toBe(was);
      expect(asked).toHaveBeenCalledTimes(1);
      await act(async () => asked.mock.calls[0]?.[0]());
      expect(words()).toStartWith(lands);
    }
  });

  test("a held screen lets what covers it go", async () => {
    asked.mockClear();
    await go("/form", "/people/new");
    await act(async () => router.back());
    expect([words(), asked.mock.calls]).toEqual(["Form", []]);
  });
});
