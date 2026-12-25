import { beforeEach, expect, mock, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { createFakeApi } from "../../web/test/fake-api";
import { styleOf } from "./native";
import { controls, on, seedState, settle, show } from "./render";

type Native = { [prop: string]: unknown; children?: ReactNode };
const native = await import("react-native");
/** What the system was asked to draw: each text's words, size, line and cap; each control's name and reach. */
let texts: Record<string, unknown> = {};
let reach: Record<string, unknown> = {};
const RNText = native.Text;
const Pressable = native.Pressable;
mock.module("react-native", () => ({
  ...native,
  Text: (props: Native) => {
    const { fontSize, lineHeight } = native.StyleSheet.flatten(props.style as object) as Record<string, unknown>;
    if (typeof props.children === "string") texts[props.children] = [fontSize, lineHeight, props.maxFontSizeMultiplier];
    return createElement(RNText, props);
  },
  Pressable: (props: Native) => {
    if (props.accessibilityLabel) reach[props.accessibilityLabel as string] = props.hitSlop;
    return createElement(Pressable, props as object);
  },
}));
const nothing = () => null;
let server: unknown;
mock.module("../src/lib/api", () => ({ createApi: () => server, refreshCookieOnRefusal: () => nothing }));
mock.module("../src/features/home-widgets/HomeWidgetWork", () => ({ HomeWidgetWork: nothing }));
const { AppProviders } = await import("../src/providers/AppProviders");
const { Button, HoldButton, LineIcon } = await import("../src/ui");
const { Text } = await import("../src/ui/Text");
const { TextScaleProvider } = await import("../src/ui/text-scale");

beforeEach(() => {
  texts = {};
  reach = {};
});

test("the person's text size grows a text and its line, never one that set its own size; a cap bounds it and the system's together", async () => {
  const lines = (
    <>
      <Text>words</Text>
      <Text style={{ fontSize: 30 }}>drawn mark</Text>
      <Text maxFontSizeMultiplier={1}>fixed</Text>
      <Text maxFontSizeMultiplier={1.4}>capped</Text>
      <Text maxFontSizeMultiplier={1.1}>capped below the step</Text>
    </>
  );
  await show(<TextScaleProvider size="xl">{lines}</TextScaleProvider>);
  expect(texts).toEqual({
    words: [21, 27, undefined],
    "drawn mark": [30, 22, undefined],
    fixed: [17, 22, 1],
    capped: [21, 27, 1.4 / (21 / 17)],
    "capped below the step": [19, 25, 1],
  });
  await show(<TextScaleProvider size="xs">{lines}</TextScaleProvider>);
  expect(texts).toMatchObject({ words: [13, 17, undefined], fixed: [17, 22, 1] });
});

test("the whole app is drawn in the text size the person chose", async () => {
  const state = seedState();
  if (state.me) for (const org of state.me.organizations) org.chatPrefs = { ...org.chatPrefs, textSize: "xl" };
  server = createFakeApi(state, { seed: true });
  await show(
    <AppProviders>
      <Text>words</Text>
    </AppProviders>,
    { state },
  );
  await settle(8);
  expect(texts).toEqual({ words: [21, 27, undefined] });
});

test("an icon before a conversation's words stays on their first line, whose size already carries the step", async () => {
  const heights = async (size: "xs" | "md" | "xl", text: { fontSize: number; lineHeight: number }) => {
    await show(
      <TextScaleProvider size={size}>
        <LineIcon variant="small" text={text} grown size={14}>
          <Text>mark</Text>
        </LineIcon>
      </TextScaleProvider>,
    );
    return styleOf(on().getByText("mark").parentElement as Element).height;
  };
  expect(await heights("md", { fontSize: 17, lineHeight: 26 })).toBe(26);
  expect(await heights("xl", { fontSize: 21, lineHeight: 32 })).toBe(32);
  expect(await heights("xs", { fontSize: 13, lineHeight: 20 })).toBe(20);
});

test("a small button's touch target is a finger's 44 points, held or pressed", async () => {
  await show(
    <>
      <Button label="Small" variant="primary" size="sm" onPress={() => {}} />
      <HoldButton label="Held" size="sm" onConfirm={() => {}} />
    </>,
  );
  expect(controls()).toEqual(["Small", "Held"]);
  expect(reach).toEqual({ Small: { top: 5, bottom: 5 }, Held: { top: 5, bottom: 5 } });
});
