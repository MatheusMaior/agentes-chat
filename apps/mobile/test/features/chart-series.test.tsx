import { expect, mock, test } from "bun:test";
import type { ChartSpec } from "@agenteschat/client/lib/chart";
import { type ReactNode, useEffect } from "react";
import { show, words } from "../render";

// biome-ignore lint/suspicious/noExplicitAny: whatever the app hands the native parts
type Any = any;

const native = { ...(await import("react-native")) };
const colorOf = (style: Any) => (native.StyleSheet.flatten(style) as Any)?.backgroundColor;
// A plot is told how wide it is, or it draws nothing.
mock.module("react-native", () => ({
  ...native,
  Pressable: (p: Any) => {
    useEffect(() => p.onLayout?.({ nativeEvent: { layout: { width: 300 } } }), [p.onLayout]);
    return <native.Pressable {...p} />;
  },
}));
const reanimated = { ...(await import("react-native-reanimated")) } as Any;
mock.module("react-native-reanimated", () => ({
  ...reanimated,
  default: { ...reanimated.default, View: (p: Any) => <div data-bar-tone={colorOf(p.style)}>{p.children}</div> },
}));
const skia = await import("@shopify/react-native-skia");
mock.module("@shopify/react-native-skia", () => ({
  ...skia,
  Canvas: ({ children }: { children: ReactNode }) => children,
  Path: ({ color }: { color: string }) => <div data-line-tone={color} />,
}));

const { ChartView } = await import("../../src/features/chat/ChartCard");

const names = ["Sales", "Costs", "Returns", "Visits", "Orders"];
const chart = (over: Partial<ChartSpec>) =>
  ({
    title: "The year",
    labels: ["Q1", "Q2"],
    series: names.map((name, i) => ({ name, values: [i + 1, i + 2] })),
    ...over,
  }) as ChartSpec;
/** The tones a mark was drawn in, one per series. */
const tones = (mark: "bar" | "line") => {
  const all = [...document.querySelectorAll(`[data-${mark}-tone]`)].map((el) => el.getAttribute(`data-${mark}-tone`));
  return { drawn: all.length, apart: new Set(all).size };
};

test("a chart of several series draws every one of them, named, no two in one tone", async () => {
  await show(<ChartView spec={chart({ type: "line" })} accent="sky" />);
  expect(tones("line")).toEqual({ drawn: 5, apart: 5 });
  for (const name of names) expect(words()).toContain(name);
  for (const how of [{}, { stacked: true }, { vertical: true }, { vertical: true, stacked: true }]) {
    await show(<ChartView spec={chart({ type: "bar", ...how })} accent="sky" />);
    expect({ how, ...tones("bar") }).toEqual({ how, drawn: 10, apart: 5 });
    for (const name of names) expect(words()).toContain(name);
  }
});
