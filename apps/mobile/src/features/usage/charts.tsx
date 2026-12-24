import { useState } from "react";
import type { AccessibilityActionEvent } from "react-native";
import { useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import { stepReading } from "./logic";

/**
 * Tap a point to read it, tap it again to clear it, or slide across the plot. Starting vertically still scrolls
 * the page. The cursor lands on samples, so only a change of sample needs to render.
 */
export function useChartCursor(count: number, at: (x: number, y: number) => number | null) {
  const [picked, pick] = useState<number | null>(null);
  const index = picked !== null && picked < count ? picked : null;
  const pan = usePanGesture({
    runOnJS: true,
    activeOffsetX: [-8, 8],
    failOffsetY: [-6, 6],
    maxPointers: 1,
    onActivate: (e) => pick(at(e.x, e.y)),
    onUpdate: (e) => pick(at(e.x, e.y)),
  });
  const tap = useTapGesture({
    runOnJS: true,
    maxDistance: 10,
    onDeactivate: (e) => {
      if (e.canceled) return;
      const next = at(e.x, e.y);
      pick((old) => (old === next ? null : next));
    },
  });
  const gesture = useExclusiveGestures(pan, tap);
  const controls = {
    accessible: true,
    accessibilityRole: "adjustable" as const,
    accessibilityActions: [{ name: "increment" }, { name: "decrement" }],
    onAccessibilityAction: (e: AccessibilityActionEvent) => {
      const action = e.nativeEvent.actionName;
      if (action !== "increment" && action !== "decrement") return;
      const by = action === "increment" ? 1 : -1;
      pick((old) => stepReading(old, count, by));
    },
  };
  return { index, gesture, controls };
}
